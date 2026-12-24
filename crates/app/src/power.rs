//! The power controller: one thread for the life of the process (it outlives
//! the monitor, which restarts on every config save). It polls upsd, feeds
//! the state machine, runs its actions, keeps the power log and publishes a
//! `PowerStatus` through the hub.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Result};
use rackscreen_core::power::machine::{
    Action, Input, Machine, Manual, PowerView, Progress, RunKind, State,
};
use rackscreen_core::power::plan::{plan, NodeInfo};
use rackscreen_core::power::{
    final_wait_warning, full_runtime, recommend, warnings, Discharge, Measured, Mode, Recs,
    UpsReading, Warning,
};
use rackscreen_sources::k8s_power::{
    self, make_power_client, Cluster, KubeCluster, StepProgress, CHECKS,
};
use rackscreen_sources::nut::NutClient;
use serde::Serialize;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::config::{PowerCfg, PowerHostCfg};
use crate::hub::Hub;
use crate::power_files::{
    append_log, measured, nut_setup_done, read_log, unix_now, upsc_target, Host, HostsFile,
    LogEntry, NutSecrets, NutStamp, NUT_USER, RESTORE_FILE, TOKEN_FILE,
};

const NUT_POLL: Duration = Duration::from_secs(2);
const TICK: Duration = Duration::from_secs(1);
const CLUSTER_POLL: Duration = Duration::from_secs(60);
/// One upsd exchange (it is local); a hung upsd must not stall the loop.
const NUT_TIMEOUT: Duration = Duration::from_secs(5);
/// One cluster read of the refresh task.
const CLUSTER_TIMEOUT: Duration = Duration::from_secs(20);
const FSD_TRIES: u32 = 3;
const LOG_MEMORY: usize = 2000;

#[derive(Clone, Debug, PartialEq)]
pub struct PowerInit {
    pub power: PowerCfg,
    pub kubeconfig: PathBuf,
}

pub enum Command {
    Manual(Manual, oneshot::Sender<Result<(), String>>),
    /// The token or `nut.json` changed on disk.
    Reload,
}

pub struct PowerHandle {
    pub cmd: mpsc::UnboundedSender<Command>,
    pub status: watch::Receiver<PowerStatus>,
    pub cfg: watch::Sender<PowerInit>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct HostStatus {
    pub name: String,
    pub ip: String,
    pub connected: bool,
    /// A k3s node (else an `extra_hosts` entry).
    pub node: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct SetupStatus {
    /// `rackscreen nut-setup` ran to the end: `nut.json` is there and NUT
    /// restarted with its settings (the stamp).
    pub nut_setup: bool,
    /// What the last good nut-setup applied.
    pub nut_applied: Option<NutStamp>,
    /// Config values that differ from what nut-setup applied, as
    /// "what: applied → config"; run nut-setup again.
    pub nut_drift: Vec<String>,
    /// Checklist item 4: upsmon's SHUTDOWNCMD runs `power-final`.
    pub shutdowncmd: bool,
    pub token: bool,
    /// `"verb group/resource"` → allowed; `None` before the first check.
    pub service_account: Option<Vec<(String, bool)>>,
    pub k8s_error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct PowerStatus {
    pub running: bool,
    pub mode: Mode,
    pub nut_ok: bool,
    pub nut_error: Option<String>,
    pub ups: Option<UpsReading>,
    pub state: State,
    /// The last FSD failed and is sent again while on battery.
    pub fsd_error: Option<String>,
    pub view: Option<PowerView>,
    pub hosts: Vec<HostStatus>,
    pub recs: Option<Recs>,
    pub warnings: Vec<Warning>,
    pub measured: Measured,
    /// first / middle / last as `ns/Kind/name`.
    pub plan: Option<[Vec<String>; 3]>,
    pub restore_pending: bool,
    pub setup: SetupStatus,
    /// Bumped on every publish; the render loop applies a view only when it changed.
    pub version: u64,
}

pub fn start(hub: Arc<Hub>, init: PowerInit, dir: PathBuf) -> Result<()> {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (status_tx, status_rx) = watch::channel(PowerStatus::default());
    let (cfg_tx, cfg_rx) = watch::channel(init);
    // Built here, so a failure reaches the caller instead of a dead thread.
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    std::thread::Builder::new()
        .name("power".into())
        .spawn(move || rt.block_on(run(dir, cfg_rx, cmd_rx, status_tx)))?;
    hub.set_power(PowerHandle {
        cmd: cmd_tx,
        status: status_rx,
        cfg: cfg_tx,
    });
    Ok(())
}

fn log_kind(text: &str) -> &'static str {
    if text == "on battery" {
        "outage_start"
    } else if text == "mains back" {
        "outage_end"
    } else if text.starts_with("shutdown started") {
        "trigger"
    } else if text == "sending FSD" {
        "fsd"
    } else if text == "restore done" {
        "restore"
    } else {
        "note"
    }
}

/// The NUT settings in `power` that differ from what nut-setup applied.
fn nut_drift(stamp: &NutStamp, power: &PowerCfg) -> Vec<String> {
    let mut out = Vec::new();
    let mut check = |what: &str, applied: String, now: String| {
        if applied != now {
            out.push(format!("{what}: {applied} → {now}"));
        }
    };
    check("UPS name", stamp.ups.clone(), power.nut.ups.clone());
    check(
        "failsafe charge",
        format!("{} %", stamp.failsafe_charge_pct),
        format!("{} %", power.failsafe.charge_pct),
    );
    check(
        "failsafe runtime",
        format!("{} s", stamp.failsafe_runtime_secs),
        format!("{} s", power.failsafe.runtime_secs),
    );
    check(
        "UPS off-delay",
        format!("{} s", stamp.offdelay_secs),
        format!("{} s", power.ups_offdelay_secs),
    );
    out
}

fn host_statuses(
    nodes: &[NodeInfo],
    extra: &[PowerHostCfg],
    clients: &[String],
) -> Vec<HostStatus> {
    let mut out: Vec<HostStatus> = nodes
        .iter()
        .map(|n| HostStatus {
            name: n.name.clone(),
            ip: n.ip.clone(),
            connected: clients.contains(&n.ip),
            node: true,
        })
        .collect();
    out.extend(extra.iter().map(|h| HostStatus {
        name: h.name.clone(),
        ip: h.ip.clone(),
        connected: clients.contains(&h.ip),
        node: false,
    }));
    out
}

/// Charge lost per minute over an outage, when it says anything.
fn discharge(start_pct: f32, end_pct: f32, secs: f64, avg_load_w: f32) -> Option<Discharge> {
    let drop = start_pct - end_pct;
    (secs >= 120.0 && drop > 0.0).then_some(Discharge {
        load_w: avg_load_w,
        pct_per_min: drop / (secs / 60.0) as f32,
    })
}

struct Outage {
    t0: f64,
    start_pct: f32,
    load_sum: f32,
    samples: u32,
}

/// The one running step (stop apps, wait volumes, restore). It lives outside
/// `Ctl` so `select!` can wait on it while a branch body borrows `Ctl`.
/// `Action::AbortStep` and every new step abort and drop the handle, so a
/// result of an aborted step can never reach the machine.
type Step = Option<JoinHandle<Result<(), String>>>;

/// What one cluster refresh read, tagged with the client it was read with.
struct Refreshed {
    generation: u64,
    cluster: Result<(Vec<NodeInfo>, [Vec<String>; 3]), String>,
    checks: Result<Vec<(String, bool)>, String>,
}

struct Ctl {
    dir: PathBuf,
    init: PowerInit,
    machine: Machine,
    nut: Option<NutClient>,
    nut_error: Option<String>,
    clients_tx: watch::Sender<Vec<String>>,
    cluster: Option<Arc<KubeCluster>>,
    /// Bumped whenever `cluster` is thrown away: a refresh read with an
    /// older client is ignored.
    generation: u64,
    /// The generation the running refresh reads with.
    refresh_generation: u64,
    k8s_error: Option<String>,
    service_account: Option<Vec<(String, bool)>>,
    nodes: Vec<NodeInfo>,
    /// `nodes` came from the cluster since this process started.
    nodes_known: bool,
    /// `extra_hosts` replaced since the nodes were last known: their entries
    /// in the hosts file are extras, not nodes.
    old_extras: Vec<PowerHostCfg>,
    /// The last failed write of the hosts file, to warn once.
    hosts_error: Option<String>,
    plan: Option<[Vec<String>; 3]>,
    progress_tx: watch::Sender<StepProgress>,
    log: Vec<LogEntry>,
    outage: Option<Outage>,
    /// When the current StopApps started, for `app_stop` (not after a
    /// timeout or a failed stop).
    stop_started: Option<f64>,
    timed_out: bool,
    restore_pressed: bool,
    token: Option<String>,
    secrets: Option<NutSecrets>,
    stamp: Option<NutStamp>,
    /// `nut_setup_done` as of the last reload.
    nut_setup: bool,
    version: u64,
}

impl Ctl {
    fn new(dir: PathBuf, init: PowerInit) -> Ctl {
        let (clients_tx, _) = watch::channel(Vec::new());
        let (progress_tx, _) = watch::channel(StepProgress::default());
        let log = read_log(&dir, LOG_MEMORY).unwrap_or_else(|e| {
            tracing::warn!("power log: {e:#}");
            Vec::new()
        });
        let mut c = Ctl {
            log,
            machine: Machine::new(init.power.settings()),
            dir,
            init,
            nut: None,
            nut_error: None,
            clients_tx,
            cluster: None,
            generation: 0,
            refresh_generation: 0,
            k8s_error: None,
            service_account: None,
            nodes: Vec::new(),
            nodes_known: false,
            old_extras: Vec::new(),
            hosts_error: None,
            plan: None,
            progress_tx,
            outage: None,
            stop_started: None,
            timed_out: false,
            restore_pressed: false,
            token: None,
            secrets: None,
            stamp: None,
            nut_setup: false,
            version: 0,
        };
        c.reload();
        c
    }

    fn drop_cluster(&mut self) {
        self.cluster = None;
        self.generation += 1;
    }

    /// Reads the token and `nut.json` again.
    fn reload(&mut self) {
        let path = self.dir.join(TOKEN_FILE);
        self.token = match std::fs::read_to_string(&path) {
            Ok(t) => Some(t.trim().to_string()).filter(|t| !t.is_empty()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => {
                tracing::warn!("power: read {}: {e}", path.display());
                None
            }
        };
        self.secrets = match NutSecrets::load(&self.dir) {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!("power: {e:#}");
                None
            }
        };
        self.stamp = match NutStamp::load(&self.dir) {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!("power: {e:#}");
                None
            }
        };
        self.nut_setup = nut_setup_done(&self.dir);
        self.drop_cluster();
        self.service_account = None;
        if self.token.is_none() {
            // what the cluster told us is no longer ours to show; the hosts
            // file stays as it is until the nodes are known again
            self.k8s_error = None;
            self.nodes.clear();
            self.nodes_known = false;
            self.plan = None;
        }
    }

    fn set_init(&mut self, now: f64, init: PowerInit) -> Vec<Action> {
        if init.kubeconfig != self.init.kubeconfig {
            self.drop_cluster();
        }
        if init.power.nut != self.init.power.nut {
            self.nut = None;
        }
        if init.power.extra_hosts != self.init.power.extra_hosts {
            self.old_extras
                .extend(self.init.power.extra_hosts.iter().cloned());
        }
        let actions = self.machine.set_settings(now, init.power.settings());
        if actions.contains(&Action::Restore) {
            // leaving armed is a choice made on the web UI, like Cancel
            self.restore_pressed = true;
        }
        self.init = init;
        actions
    }

    fn note(&mut self, kind: &str, text: String, secs: Option<u32>, d: Option<Discharge>) {
        tracing::info!("power: {text}");
        let e = LogEntry {
            unix: unix_now(),
            kind: kind.into(),
            text,
            secs,
            discharge: d,
        };
        if let Err(err) = append_log(&self.dir, &e) {
            tracing::warn!("power log: {err:#}");
        }
        self.log.push(e);
        if self.log.len() > LOG_MEMORY {
            self.log.remove(0);
        }
    }

    fn set_k8s_error(&mut self, e: Option<String>) {
        if let Some(msg) = &e {
            if self.k8s_error.as_ref() != Some(msg) {
                tracing::warn!("power: cluster: {msg}");
            }
        }
        self.k8s_error = e;
    }

    /// The cluster client, built on first use, or why there is none.
    /// Building one does no I/O beyond reading the kubeconfig.
    async fn cluster(&mut self) -> Result<Arc<KubeCluster>, String> {
        if let Some(c) = &self.cluster {
            return Ok(c.clone());
        }
        let Some(token) = self.token.clone() else {
            return Err(
                "no cluster access: paste the ServiceAccount token on the Power page".to_string(),
            );
        };
        match make_power_client(&self.init.kubeconfig, &token).await {
            Ok(c) => {
                let c = Arc::new(KubeCluster::new(c));
                self.cluster = Some(c.clone());
                Ok(c)
            }
            Err(e) => {
                let msg = format!("{e:#}");
                self.set_k8s_error(Some(msg.clone()));
                Err(format!("no cluster access: {msg}"))
            }
        }
    }

    fn hosts(&self) -> Vec<HostStatus> {
        host_statuses(
            &self.nodes,
            &self.init.power.extra_hosts,
            &self.clients_tx.borrow(),
        )
    }

    /// `power-final` (root, at the very end of a shutdown) waits for these.
    fn write_hosts_file(&mut self) {
        let on_disk = HostsFile::load(&self.dir).ok().flatten();
        let hosts: Vec<Host> = if self.nodes_known {
            self.hosts()
                .into_iter()
                .map(|h| Host {
                    name: h.name,
                    ip: h.ip,
                })
                .collect()
        } else {
            // Without a node list (no token, just started, API not answering)
            // a file without the nodes would let power-final cut the power
            // without waiting for them; with no file it waits the full time.
            // So keep the nodes of a file from an earlier run, else write none.
            let Some(f) = &on_disk else { return };
            let extras = &self.init.power.extra_hosts;
            let is_extra = |h: &Host| {
                extras
                    .iter()
                    .chain(&self.old_extras)
                    .any(|e| e.name == h.name && e.ip == h.ip)
            };
            let nodes: Vec<Host> = f.hosts.iter().filter(|h| !is_extra(h)).cloned().collect();
            if nodes.is_empty() {
                return;
            }
            nodes
                .into_iter()
                .chain(extras.iter().map(|e| Host {
                    name: e.name.clone(),
                    ip: e.ip.clone(),
                }))
                .collect()
        };
        // power-final pings these as root: only real IP addresses go in
        let (hosts, bad): (Vec<Host>, Vec<Host>) = hosts
            .into_iter()
            .partition(|h| h.ip.parse::<std::net::IpAddr>().is_ok());
        for h in &bad {
            tracing::warn!(
                "power hosts file: skipping {} ({:?} is not an IP address)",
                h.name,
                h.ip
            );
        }
        let n = &self.init.power.nut;
        let f = HostsFile {
            hosts,
            final_wait_secs: self.init.power.final_wait_secs,
            upsc: upsc_target(&n.ups, &n.host, n.port),
            offdelay_secs: self.init.power.ups_offdelay_secs,
        };
        if on_disk.as_ref() == Some(&f) {
            self.hosts_error = None;
            return;
        }
        let r = f.save(&self.dir).map_err(|e| format!("{e:#}")).err();
        if let Some(msg) = &r {
            // once per error, not every minute
            if self.hosts_error.as_ref() != Some(msg) {
                tracing::warn!("power hosts file: {msg}");
            }
        }
        self.hosts_error = r;
    }

    /// Starts the 60 s cluster read as a task: a slow API server must not
    /// hold up the UPS polls and the machine's ticks.
    async fn start_refresh(&mut self, task: &mut Option<JoinHandle<Refreshed>>) {
        if let Some(old) = task.take() {
            if self.refresh_generation == self.generation {
                // still reading with the current client; its timeouts bound it
                *task = Some(old);
                return;
            }
            // read with a client since thrown away: its result would be dropped
            old.abort();
        }
        let Ok(c) = self.cluster().await else {
            self.write_hosts_file();
            return;
        };
        let rules = self.init.power.rules();
        let generation = self.generation;
        self.refresh_generation = generation;
        *task = Some(tokio::spawn(async move {
            let cluster = match tokio::time::timeout(CLUSTER_TIMEOUT, c.snapshot()).await {
                Ok(Ok(snap)) => Ok((snap.nodes.clone(), plan(&snap, &rules).preview())),
                Ok(Err(e)) => Err(format!("{e:#}")),
                Err(_) => Err("reading the cluster timed out".to_string()),
            };
            let checks = match tokio::time::timeout(CLUSTER_TIMEOUT, c.can_i(CHECKS)).await {
                Ok(Ok(checks)) => Ok(checks
                    .into_iter()
                    .map(|(c, ok)| {
                        let g = if c.group.is_empty() { "core" } else { c.group };
                        (format!("{} {g}/{}", c.verb, c.resource), ok)
                    })
                    .collect()),
                Ok(Err(e)) => Err(format!("permission check: {e:#}")),
                Err(_) => Err("permission check timed out".to_string()),
            };
            Refreshed {
                generation,
                cluster,
                checks,
            }
        }));
    }

    fn refreshed(&mut self, r: Refreshed) {
        if r.generation != self.generation {
            return;
        }
        let mut error = None;
        match r.cluster {
            Ok((nodes, plan)) => {
                self.nodes = nodes;
                self.nodes_known = true;
                self.old_extras.clear();
                self.plan = Some(plan);
            }
            Err(e) => error = Some(e),
        }
        match r.checks {
            Ok(c) => self.service_account = Some(c),
            Err(e) => error = error.or(Some(e)),
        }
        self.set_k8s_error(error);
        self.write_hosts_file();
    }

    async fn read_ups(&mut self) -> Result<(UpsReading, Vec<String>)> {
        let n = self.init.power.nut.clone();
        let mut nut = match self.nut.take() {
            Some(c) => c,
            None => NutClient::connect(&n.host, n.port).await?,
        };
        let vars = nut.vars(&n.ups).await?;
        let clients = nut.clients(&n.ups).await?;
        // kept only after a clean exchange: a client is thrown away on any error
        self.nut = Some(nut);
        Ok((UpsReading::from_vars(&vars), clients))
    }

    async fn poll_nut(&mut self, now: f64) -> Vec<Action> {
        let r = match tokio::time::timeout(NUT_TIMEOUT, self.read_ups()).await {
            Ok(r) => r,
            Err(_) => {
                self.nut = None;
                Err(anyhow!("no answer within {} s", NUT_TIMEOUT.as_secs()))
            }
        };
        match r {
            Ok((r, clients)) => {
                self.nut_error = None;
                self.clients_tx.send_replace(clients);
                self.track_outage(now, &r);
                self.machine.step(now, Input::Ups(r))
            }
            Err(e) => {
                let msg = format!("{e:#}");
                if self.nut_error.as_deref() != Some(msg.as_str()) {
                    tracing::warn!("power: upsd: {msg}");
                }
                self.nut_error = Some(msg);
                Vec::new()
            }
        }
    }

    fn track_outage(&mut self, now: f64, r: &UpsReading) {
        match (&mut self.outage, r.on_battery) {
            (None, true) => {
                self.outage = Some(Outage {
                    t0: now,
                    start_pct: r.charge_pct.unwrap_or(0.0),
                    load_sum: r.load_w(),
                    samples: 1,
                })
            }
            (Some(o), true) => {
                o.load_sum += r.load_w();
                o.samples += 1;
            }
            (Some(_), false) => self.close_outage(now, r.charge_pct),
            (None, false) => {}
        }
    }

    fn close_outage(&mut self, now: f64, end_pct: Option<f32>) {
        let Some(o) = self.outage.take() else { return };
        let (Some(end), true) = (end_pct, o.start_pct > 0.0) else {
            return;
        };
        let avg = o.load_sum / o.samples.max(1) as f32;
        if let Some(d) = discharge(o.start_pct, end, now - o.t0, avg) {
            self.note(
                "discharge",
                format!("{:.1} %/min at {avg:.0} W", d.pct_per_min),
                None,
                Some(d),
            );
        }
    }

    fn tick(&mut self, now: f64) -> Vec<Action> {
        self.machine
            .set_restore_pending(self.dir.join(RESTORE_FILE).exists());
        self.machine.step(now, Input::Tick)
    }

    fn command(&mut self, now: f64, c: Command) -> Vec<Action> {
        match c {
            Command::Reload => {
                self.reload();
                Vec::new()
            }
            Command::Manual(m, reply) => match self.machine.allowed(m) {
                Err(e) => {
                    let _ = reply.send(Err(e.to_string()));
                    Vec::new()
                }
                Ok(()) => {
                    let _ = reply.send(Ok(()));
                    if matches!(m, Manual::Restore | Manual::Cancel | Manual::AppStopTest) {
                        self.restore_pressed = true;
                    }
                    self.machine.step(now, Input::Manual(m))
                }
            },
        }
    }

    fn step_finished(&mut self, now: f64, r: Result<(), String>) -> Vec<Action> {
        match self.machine.state() {
            // a stop that failed measures nothing
            State::StoppingApps { .. } if r.is_err() => self.stop_started = None,
            State::WaitingVolumes {
                kind: RunKind::Real | RunKind::AppStopTest,
                ..
            } if r.is_ok() && !self.timed_out => {
                if let Some(t) = self.stop_started.take() {
                    let secs = (now - t).round() as u32;
                    self.note(
                        "app_stop",
                        format!("apps stopped in {secs} s"),
                        Some(secs),
                        None,
                    );
                }
            }
            _ => {}
        }
        self.machine.step(
            now,
            Input::StepDone {
                ok: r.is_ok(),
                error: r.err(),
            },
        )
    }

    fn spawn_step<F>(&self, step: &mut Step, f: F)
    where
        F: std::future::Future<Output = Result<(), String>> + Send + 'static,
    {
        if let Some(old) = step.take() {
            old.abort();
        }
        *step = Some(tokio::spawn(f));
    }

    fn step_log(&self) -> impl Fn(String) + Send + Sync + 'static {
        let dir = self.dir.clone();
        move |text: String| {
            tracing::info!("power: {text}");
            let e = LogEntry {
                unix: unix_now(),
                kind: "step".into(),
                text,
                secs: None,
                discharge: None,
            };
            if let Err(err) = append_log(&dir, &e) {
                tracing::warn!("power log: {err:#}");
            }
        }
    }

    /// Runs one action; returns what the machine answered to its outcome
    /// (only a failed FSD has one).
    async fn execute(&mut self, now: f64, a: Action, step: &mut Step) -> Vec<Action> {
        match a {
            Action::Log(text) => {
                let kind = log_kind(&text);
                self.note(kind, text, None, None);
            }
            Action::AbortStep => {
                if let Some(h) = step.take() {
                    h.abort();
                }
                self.timed_out = true;
            }
            Action::StopApps { dry } => {
                self.stop_started = Some(now);
                self.timed_out = false;
                // Only the App stop test's own press carries over to its
                // restore; one left from a run an outage took over does not.
                if !matches!(
                    self.machine.state(),
                    State::StoppingApps {
                        kind: RunKind::AppStopTest,
                        ..
                    }
                ) {
                    self.restore_pressed = false;
                }
                let cluster = self.cluster().await;
                let rules = self.init.power.rules();
                let path = self.dir.join(RESTORE_FILE);
                let tx = self.progress_tx.clone();
                let log = self.step_log();
                self.spawn_step(step, async move {
                    let c = cluster?;
                    k8s_power::stop_apps(&*c, &rules, &path, dry, &tx, &log)
                        .await
                        .map_err(|e| format!("{e:#}"))
                });
            }
            Action::WaitVolumes { dry } => {
                let cluster = self.cluster().await;
                let keep = self.init.power.keep_namespaces.clone();
                let tx = self.progress_tx.clone();
                let log = self.step_log();
                self.spawn_step(step, async move {
                    let c = cluster?;
                    k8s_power::wait_volumes(&*c, &keep, dry, &tx, &log)
                        .await
                        .map_err(|e| format!("{e:#}"))
                });
            }
            Action::Restore => {
                let pressed = std::mem::take(&mut self.restore_pressed);
                if !self.init.power.restore.auto && !pressed {
                    self.spawn_step(step, async {
                        Err(
                            "waiting for Restore on the Power page (restore.auto is off)"
                                .to_string(),
                        )
                    });
                    return Vec::new();
                }
                let cluster = self.cluster().await;
                let path = self.dir.join(RESTORE_FILE);
                let timeout = Duration::from_secs(self.init.power.restore.timeout_secs as u64);
                let extra: Vec<String> = self
                    .init
                    .power
                    .extra_hosts
                    .iter()
                    .map(|h| h.ip.clone())
                    .collect();
                let clients = self.clients_tx.subscribe();
                let tx = self.progress_tx.clone();
                let log = self.step_log();
                self.spawn_step(step, async move {
                    let c = cluster?;
                    let ready = move || {
                        let now = clients.borrow();
                        extra.iter().all(|ip| now.contains(ip))
                    };
                    k8s_power::restore(&*c, &path, timeout, &ready, &tx, &log)
                        .await
                        .map_err(|e| format!("{e:#}"))
                });
            }
            Action::Fsd { dry: true } => {}
            Action::Fsd { dry: false } => {
                self.write_hosts_file();
                let charge = self.machine.ups().and_then(|u| u.charge_pct);
                self.close_outage(now, charge);
                if let Err(error) = self.send_fsd().await {
                    return self.machine.step(now, Input::FsdFailed { error });
                }
            }
        }
        Vec::new()
    }

    /// The point of no return, so the loop waits for it (bounded: 3 tries of
    /// at most `NUT_TIMEOUT`).
    async fn send_fsd(&mut self) -> Result<(), String> {
        let Some(s) = self.secrets.clone() else {
            let msg = "cannot send FSD: run nut-setup from the Power page (NUT's low-battery failsafe still works)";
            self.note("note", msg.into(), None, None);
            return Err(msg.into());
        };
        let n = self.init.power.nut.clone();
        let mut last = String::new();
        for attempt in 1..=FSD_TRIES {
            // a fresh connection every time: a client is not reused after an error
            let r = tokio::time::timeout(NUT_TIMEOUT, async {
                let mut c = NutClient::connect(&n.host, n.port).await?;
                c.fsd(&n.ups, NUT_USER, &s.rackscreen_password).await
            })
            .await
            .unwrap_or_else(|_| Err(anyhow!("no answer within {} s", NUT_TIMEOUT.as_secs())));
            match r {
                Ok(()) => {
                    self.note("note", "FSD set on upsd".into(), None, None);
                    return Ok(());
                }
                Err(e) => {
                    last = format!("attempt {attempt}: {e:#}");
                    tracing::warn!("power: FSD {last}");
                }
            }
            if attempt < FSD_TRIES {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }
        self.note(
            "note",
            format!("FSD failed ({last}); NUT's low-battery failsafe still works"),
            None,
            None,
        );
        Err(last)
    }

    fn status(&mut self, now: f64) -> PowerStatus {
        self.version += 1;
        let m = measured(&self.log);
        let ups = self.machine.ups().cloned();
        let failsafe = self.init.power.failsafe.runtime_secs;
        let recs = ups
            .as_ref()
            .map(|u| recommend(&m, u, &self.init.power.rec_cfg()));
        let hosts = self.hosts();
        let missing: Vec<String> = hosts
            .iter()
            .filter(|h| !h.connected)
            .map(|h| h.name.clone())
            .collect();
        let mut warns = match (&recs, &ups) {
            (Some(r), Some(u)) => warnings(r, u, failsafe, &missing),
            _ => Vec::new(),
        };
        // FailsafeShort already covers the final wait when there are recommendations
        if !warns
            .iter()
            .any(|w| matches!(w, Warning::FailsafeShort { .. }))
        {
            warns.extend(final_wait_warning(
                self.init.power.final_wait_secs,
                self.init.power.ups_offdelay_secs,
                failsafe,
            ));
        }
        let p = *self.progress_tx.borrow();
        let progress = Progress {
            apps_stopped: p.apps_stopped,
            apps_total: p.apps_total,
            volumes_left: p.volumes_left,
            hosts_up: hosts.iter().filter(|h| h.connected).count() as u32,
            hosts_expected: hosts.len() as u32,
        };
        let full = ups.as_ref().and_then(|u| full_runtime(&m, u));
        PowerStatus {
            running: true,
            mode: self.init.power.mode,
            nut_ok: self.nut.is_some(),
            nut_error: self.nut_error.clone(),
            view: self.machine.view(now, progress, full),
            ups,
            state: self.machine.state().clone(),
            fsd_error: self.machine.fsd_error().map(String::from),
            hosts,
            recs,
            warnings: warns,
            measured: m,
            plan: self.plan.clone(),
            restore_pending: self.dir.join(RESTORE_FILE).exists(),
            setup: SetupStatus {
                nut_setup: self.nut_setup,
                nut_applied: self.stamp.clone(),
                nut_drift: self
                    .stamp
                    .as_ref()
                    .map(|st| nut_drift(st, &self.init.power))
                    .unwrap_or_default(),
                shutdowncmd: self.stamp.as_ref().is_some_and(|st| st.runs_power_final()),
                token: self.token.is_some(),
                service_account: self.service_account.clone(),
                k8s_error: self.k8s_error.clone(),
            },
            version: self.version,
        }
    }
}

/// The result of the task in `task`; pends forever without one. Dropping
/// this future (another `select!` branch won) leaves the handle and its
/// result in place.
async fn wait_task<T>(task: &mut Option<JoinHandle<T>>) -> Result<T, tokio::task::JoinError> {
    match task {
        Some(h) => h.await,
        None => std::future::pending().await,
    }
}

/// Runs `actions` in order, and the machine's answers to them right after.
async fn run_actions(
    ctl: &mut Ctl,
    now: &(dyn Fn() -> f64 + Sync),
    actions: Vec<Action>,
    step: &mut Step,
) {
    let mut queue: std::collections::VecDeque<Action> = actions.into();
    while let Some(a) = queue.pop_front() {
        let more = ctl.execute(now(), a, step).await;
        // the answers come before what was still queued
        for a in more.into_iter().rev() {
            queue.push_front(a);
        }
    }
}

async fn run(
    dir: PathBuf,
    mut cfg_rx: watch::Receiver<PowerInit>,
    mut cmd_rx: mpsc::UnboundedReceiver<Command>,
    status_tx: watch::Sender<PowerStatus>,
) {
    let t0 = Instant::now();
    let now = || t0.elapsed().as_secs_f64();
    let mut ctl = Ctl::new(dir.clone(), cfg_rx.borrow_and_update().clone());
    let mut step: Step = None;
    let mut refresh: Option<JoinHandle<Refreshed>> = None;
    let mut first = Vec::new();
    if dir.join(RESTORE_FILE).exists() {
        first = ctl.machine.step(now(), Input::PendingRestore);
    }
    run_actions(&mut ctl, &now, first, &mut step).await;
    let mut nut_poll = tokio::time::interval(NUT_POLL);
    let mut tick = tokio::time::interval(TICK);
    let mut cluster_poll = tokio::time::interval(CLUSTER_POLL);
    for i in [&mut nut_poll, &mut tick, &mut cluster_poll] {
        i.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    }
    loop {
        let actions = tokio::select! {
            _ = nut_poll.tick() => ctl.poll_nut(now()).await,
            _ = tick.tick() => ctl.tick(now()),
            _ = cluster_poll.tick() => {
                ctl.start_refresh(&mut refresh).await;
                Vec::new()
            }
            Some(c) = cmd_rx.recv() => {
                if matches!(c, Command::Reload) {
                    // a new token: check it now, not in a minute
                    cluster_poll.reset_immediately();
                }
                ctl.command(now(), c)
            }
            Ok(()) = cfg_rx.changed() => {
                let i = cfg_rx.borrow_and_update().clone();
                // hosts, plan rules or the final wait may have changed
                cluster_poll.reset_immediately();
                ctl.set_init(now(), i)
            }
            r = wait_task(&mut step) => {
                step = None;
                let r = r.unwrap_or_else(|e| Err(format!("step stopped: {e}")));
                ctl.step_finished(now(), r)
            }
            r = wait_task(&mut refresh) => {
                refresh = None;
                match r {
                    Ok(r) => ctl.refreshed(r),
                    Err(e) => tracing::warn!("power: cluster refresh stopped: {e}"),
                }
                Vec::new()
            }
        };
        run_actions(&mut ctl, &now, actions, &mut step).await;
        status_tx.send_replace(ctl.status(now()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::power_files::NUT_FILE;
    use rackscreen_core::power::plan::NodeInfo;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    #[test]
    fn log_kinds() {
        assert_eq!(log_kind("on battery"), "outage_start");
        assert_eq!(log_kind("mains back"), "outage_end");
        assert_eq!(log_kind("shutdown started: RuntimeLeft (Real)"), "trigger");
        assert_eq!(log_kind("sending FSD"), "fsd");
        assert_eq!(log_kind("restore done"), "restore");
        assert_eq!(log_kind("anything"), "note");
    }

    #[test]
    fn hosts_from_nodes_extra_and_clients() {
        let nodes = vec![
            NodeInfo {
                name: "a".into(),
                ip: "192.168.0.9".into(),
                ready: true,
                unschedulable: false,
            },
            NodeInfo {
                name: "b".into(),
                ip: "192.168.0.98".into(),
                ready: true,
                unschedulable: false,
            },
        ];
        let extra = vec![PowerHostCfg {
            name: "nas".into(),
            ip: "100.113.227.66".into(),
        }];
        let clients = vec![
            "127.0.0.1".to_string(),
            "192.168.0.9".into(),
            "100.113.227.66".into(),
        ];
        let h = host_statuses(&nodes, &extra, &clients);
        assert_eq!(
            h.iter()
                .map(|h| (h.name.as_str(), h.connected, h.node))
                .collect::<Vec<_>>(),
            vec![("a", true, true), ("b", false, true), ("nas", true, false)]
        );
    }

    #[test]
    fn discharge_needs_two_minutes_and_a_drop() {
        assert_eq!(
            discharge(80.0, 60.0, 300.0, 63.0),
            Some(Discharge {
                load_w: 63.0,
                pct_per_min: 4.0
            })
        );
        assert_eq!(discharge(80.0, 79.0, 60.0, 63.0), None);
        assert_eq!(discharge(80.0, 80.0, 600.0, 63.0), None);
    }

    /// A upsd that serves `status` for `LIST VAR`, no clients, accepts any
    /// login and records `FSD`.
    async fn fake_upsd(
        status: &'static str,
        runtime: &'static str,
    ) -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (s, _) = listener.accept().await.unwrap();
                let seen = seen2.clone();
                tokio::spawn(async move {
                    let (r, mut w) = s.into_split();
                    let mut lines = BufReader::new(r).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let reply = match line.as_str() {
                            "LIST VAR apc" => format!(
                                "BEGIN LIST VAR apc\nVAR apc ups.status \"{status}\"\nVAR apc battery.charge \"40\"\nVAR apc battery.runtime \"{runtime}\"\nVAR apc ups.load \"7\"\nVAR apc ups.realpower.nominal \"900\"\nEND LIST VAR apc\n"
                            ),
                            "LIST CLIENT apc" => "BEGIN LIST CLIENT apc\nEND LIST CLIENT apc\n".into(),
                            l if l.starts_with("USERNAME") || l.starts_with("PASSWORD") => "OK\n".into(),
                            "FSD apc" => {
                                seen.lock().unwrap().push(line.clone());
                                "OK FSD-SET\n".into()
                            }
                            _ => "ERR UNKNOWN-COMMAND\n".into(),
                        };
                        w.write_all(reply.as_bytes()).await.unwrap();
                    }
                });
            }
        });
        (port, seen)
    }

    fn init(port: u16, mode: rackscreen_core::power::Mode) -> PowerInit {
        let mut power = PowerCfg {
            mode,
            ..Default::default()
        };
        power.nut.port = port;
        PowerInit {
            power,
            kubeconfig: "/nonexistent".into(),
        }
    }

    #[tokio::test]
    async fn armed_outage_without_cluster_access_still_sends_fsd() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(NUT_FILE),
            r#"{"rackscreen_password":"pw","secondary_password":"x"}"#,
        )
        .unwrap();
        // on battery with 100 s left: the runtime rule (360 s) fires at once
        let (port, seen) = fake_upsd("OB DISCHRG", "100").await;
        let (cfg_tx, cfg_rx) = watch::channel(init(port, rackscreen_core::power::Mode::Armed));
        let (_cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (status_tx, status_rx) = watch::channel(PowerStatus::default());
        let d = dir.path().to_path_buf();
        let task = tokio::spawn(run(d, cfg_rx, cmd_rx, status_tx));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        while seen.lock().unwrap().is_empty() {
            assert!(tokio::time::Instant::now() < deadline, "no FSD within 20 s");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        // the status is published after the FSD action finished
        while !matches!(status_rx.borrow().state, State::Fsd { .. }) {
            assert!(
                tokio::time::Instant::now() < deadline,
                "state never reached Fsd"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let log = read_log(dir.path(), 100).unwrap();
        assert!(log.iter().any(|e| e.kind == "trigger"), "{log:?}");
        assert!(log.iter().any(|e| e.kind == "fsd"), "{log:?}");
        task.abort();
        drop(cfg_tx);
    }

    #[tokio::test]
    async fn dry_mode_never_sends_fsd() {
        let dir = tempfile::tempdir().unwrap();
        let (port, seen) = fake_upsd("OB DISCHRG", "100").await;
        let (_cfg_tx, cfg_rx) = watch::channel(init(port, rackscreen_core::power::Mode::Dry));
        let (_cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (status_tx, status_rx) = watch::channel(PowerStatus::default());
        let task = tokio::spawn(run(dir.path().to_path_buf(), cfg_rx, cmd_rx, status_tx));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        loop {
            if matches!(
                status_rx.borrow().state,
                State::Fsd {
                    kind: RunKind::Dry,
                    ..
                }
            ) {
                break;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "dry run did not finish"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(seen.lock().unwrap().is_empty());
        let view = status_rx.borrow().view.clone().unwrap();
        assert!(view.dry && view.takeover);
        task.abort();
    }

    #[tokio::test]
    async fn manual_command_is_answered() {
        let dir = tempfile::tempdir().unwrap();
        let (port, _seen) = fake_upsd("OL CHRG", "1500").await;
        let (_cfg_tx, cfg_rx) = watch::channel(init(port, rackscreen_core::power::Mode::Dry));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (status_tx, _status_rx) = watch::channel(PowerStatus::default());
        let task = tokio::spawn(run(dir.path().to_path_buf(), cfg_rx, cmd_rx, status_tx));
        let (tx, rx) = tokio::sync::oneshot::channel();
        cmd_tx
            .send(Command::Manual(Manual::ShutdownNow, tx))
            .unwrap();
        assert_eq!(
            rx.await.unwrap(),
            Err("arm the shutdown first (power.mode: armed)".to_string())
        );
        task.abort();
    }

    fn ctl(dir: &std::path::Path) -> Ctl {
        Ctl::new(
            dir.to_path_buf(),
            init(1, rackscreen_core::power::Mode::Armed),
        )
    }

    async fn stays_pending(step: &mut Step) -> bool {
        tokio::time::timeout(Duration::from_millis(100), wait_task(step))
            .await
            .is_err()
    }

    #[tokio::test]
    async fn a_finished_step_that_is_aborted_never_reports() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        // the step is done and its result sits in the handle
        let mut step: Step = Some(tokio::spawn(async { Ok(()) }));
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(step.as_ref().unwrap().is_finished());
        c.execute(0.0, Action::AbortStep, &mut step).await;
        assert!(step.is_none());
        assert!(stays_pending(&mut step).await);
    }

    #[tokio::test]
    async fn a_new_step_replaces_a_finished_one_without_reporting_it() {
        let dir = tempfile::tempdir().unwrap();
        let c = ctl(dir.path());
        let mut step: Step = Some(tokio::spawn(async { Err("old".to_string()) }));
        tokio::time::sleep(Duration::from_millis(20)).await;
        c.spawn_step(&mut step, std::future::pending());
        // only the new (still running) step can report
        assert!(stays_pending(&mut step).await);
    }

    #[tokio::test]
    async fn cancelled_run_feeds_the_machine_no_late_step_result() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        let mut step: Step = None;
        // an App stop test: without a token its stop step fails at once
        let (tx, _rx) = oneshot::channel();
        for a in c.command(0.0, Command::Manual(Manual::AppStopTest, tx)) {
            c.execute(0.0, a, &mut step).await;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(step.as_ref().unwrap().is_finished());
        // Cancel wins the race: the stop result is dropped, only the
        // restore step (it also fails: no cluster) reports
        let (tx, _rx) = oneshot::channel();
        for a in c.command(1.0, Command::Manual(Manual::Cancel, tx)) {
            c.execute(1.0, a, &mut step).await;
        }
        assert!(matches!(c.machine.state(), State::Restoring { .. }));
        let r = wait_task(&mut step).await.unwrap();
        step = None;
        assert!(
            r.as_ref().unwrap_err().contains("no cluster access"),
            "{r:?}"
        );
        c.step_finished(2.0, r);
        assert!(matches!(c.machine.state(), State::RestoreFailed { .. }));
        assert!(stays_pending(&mut step).await);
    }

    #[tokio::test]
    async fn restore_waits_for_the_button_when_auto_is_off() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        c.init.power.restore.auto = false;
        let mut step: Step = None;
        c.execute(0.0, Action::Restore, &mut step).await;
        let r = wait_task(&mut step).await.unwrap();
        assert!(r
            .unwrap_err()
            .starts_with("waiting for Restore on the Power page"));
        // the button counts as a press, once
        let (tx, _rx) = oneshot::channel();
        for a in c.command(1.0, Command::Manual(Manual::Restore, tx)) {
            c.execute(1.0, a, &mut step).await;
        }
        let r = wait_task(&mut step).await.unwrap();
        assert!(r.unwrap_err().contains("no cluster access"));
        assert!(!c.restore_pressed);
    }

    #[test]
    fn app_stop_is_measured_only_for_a_clean_stop() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        let run = |c: &mut Ctl, stop: Result<(), String>| {
            c.machine = Machine::new(c.init.power.settings());
            c.machine.step(0.0, Input::Manual(Manual::ShutdownNow));
            c.stop_started = Some(0.0);
            c.timed_out = false;
            c.step_finished(30.0, stop);
            c.step_finished(42.0, Ok(()));
            measured(&c.log).app_stop_secs
        };
        assert_eq!(run(&mut c, Err("scale failed".into())), None);
        assert_eq!(run(&mut c, Ok(())), Some(42));
    }

    #[test]
    fn hosts_file_is_kept_until_the_nodes_are_known() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        let old = HostsFile {
            hosts: vec![Host {
                name: "a".into(),
                ip: "192.168.0.9".into(),
            }],
            final_wait_secs: 180,
            upsc: "apc@127.0.0.1:1".into(),
            offdelay_secs: 20,
        };
        old.save(dir.path()).unwrap();
        let mut c = ctl(dir.path());
        assert!(c.token.is_some());
        c.write_hosts_file();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(old));
        c.refreshed(Refreshed {
            generation: c.generation,
            cluster: Ok((
                vec![NodeInfo {
                    name: "b".into(),
                    ip: "192.168.0.98".into(),
                    ready: true,
                    unschedulable: false,
                }],
                Default::default(),
            )),
            checks: Ok(vec![("list core/nodes".into(), true)]),
        });
        let now = HostsFile::load(dir.path()).unwrap().unwrap();
        assert_eq!(
            now.hosts,
            vec![Host {
                name: "b".into(),
                ip: "192.168.0.98".into()
            }]
        );
        // a read made with a client that was since thrown away is ignored
        c.reload();
        c.refreshed(Refreshed {
            generation: c.generation - 1,
            cluster: Ok((Vec::new(), Default::default())),
            checks: Ok(Vec::new()),
        });
        assert_eq!(c.nodes.len(), 1);
        assert_eq!(c.service_account, None);
    }

    fn three_hosts() -> HostsFile {
        HostsFile {
            hosts: ["a", "b", "c"]
                .iter()
                .enumerate()
                .map(|(i, n)| Host {
                    name: (*n).into(),
                    ip: format!("192.168.0.{}", i + 1),
                })
                .collect(),
            final_wait_secs: 180,
            upsc: "apc@127.0.0.1:1".into(),
            offdelay_secs: 20,
        }
    }

    #[test]
    fn hosts_file_is_kept_without_a_token_until_the_nodes_are_known() {
        let dir = tempfile::tempdir().unwrap();
        let old = three_hosts();
        old.save(dir.path()).unwrap();
        let mut c = ctl(dir.path());
        assert!(c.token.is_none());
        c.write_hosts_file();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(old));
    }

    async fn wait_volumes_error(c: &mut Ctl) -> String {
        let mut step: Step = None;
        c.execute(0.0, Action::WaitVolumes { dry: true }, &mut step)
            .await;
        wait_task(&mut step).await.unwrap().unwrap_err()
    }

    #[tokio::test]
    async fn no_cluster_error_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        let e = wait_volumes_error(&mut c).await;
        assert_eq!(
            e,
            "no cluster access: paste the ServiceAccount token on the Power page"
        );
        // a token, but the kubeconfig (/nonexistent) cannot be read
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        c.reload();
        let e = wait_volumes_error(&mut c).await;
        assert!(e.starts_with("no cluster access: read /nonexistent"), "{e}");
        assert!(!e.contains("paste"), "{e}");
    }

    #[test]
    fn removing_the_token_clears_the_preview_but_keeps_the_hosts_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        let mut c = ctl(dir.path());
        c.refreshed(Refreshed {
            generation: c.generation,
            cluster: Ok((
                vec![NodeInfo {
                    name: "b".into(),
                    ip: "192.168.0.98".into(),
                    ready: true,
                    unschedulable: false,
                }],
                [vec!["ns/Deployment/x".into()], Vec::new(), Vec::new()],
            )),
            checks: Ok(Vec::new()),
        });
        let written = HostsFile::load(dir.path()).unwrap().unwrap();
        assert_eq!(written.hosts.len(), 1);
        assert!(c.status(0.0).plan.is_some());
        std::fs::remove_file(dir.path().join(TOKEN_FILE)).unwrap();
        c.command(1.0, Command::Reload);
        let s = c.status(1.0);
        assert_eq!(s.plan, None);
        assert!(s.hosts.iter().all(|h| !h.node), "{:?}", s.hosts);
        c.write_hosts_file();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(written));
    }

    fn host(name: &str, ip: &str) -> Host {
        Host {
            name: name.into(),
            ip: ip.into(),
        }
    }

    fn extra(name: &str, ip: &str) -> PowerHostCfg {
        PowerHostCfg {
            name: name.into(),
            ip: ip.into(),
        }
    }

    fn ctl_with_extras(dir: &std::path::Path, extras: Vec<PowerHostCfg>) -> Ctl {
        let mut i = init(1, rackscreen_core::power::Mode::Armed);
        i.power.extra_hosts = extras;
        Ctl::new(dir.to_path_buf(), i)
    }

    fn one_node() -> Refreshed {
        Refreshed {
            generation: 0,
            cluster: Ok((
                vec![NodeInfo {
                    name: "b".into(),
                    ip: "192.168.0.98".into(),
                    ready: true,
                    unschedulable: false,
                }],
                Default::default(),
            )),
            checks: Ok(Vec::new()),
        }
    }

    #[tokio::test]
    async fn no_hosts_file_is_made_while_the_nodes_are_unknown() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl_with_extras(dir.path(), vec![extra("nas", "100.0.0.1")]);
        // no token
        c.write_hosts_file();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), None);
        // a token, but the first read failed
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        c.reload();
        c.refreshed(Refreshed {
            generation: c.generation,
            cluster: Err("connection refused".into()),
            checks: Err("permission check: connection refused".into()),
        });
        assert_eq!(HostsFile::load(dir.path()).unwrap(), None);
        // no cluster at all (the kubeconfig cannot be read)
        let mut task = None;
        c.start_refresh(&mut task).await;
        assert!(task.is_none());
        assert_eq!(HostsFile::load(dir.path()).unwrap(), None);
        // and at FSD
        let mut step: Step = None;
        c.execute(0.0, Action::Fsd { dry: false }, &mut step).await;
        assert_eq!(HostsFile::load(dir.path()).unwrap(), None);
    }

    #[test]
    fn unknown_nodes_keep_the_disk_nodes_and_take_the_new_extras_and_wait() {
        let dir = tempfile::tempdir().unwrap();
        HostsFile {
            hosts: vec![
                host("a", "192.168.0.1"),
                host("b", "192.168.0.2"),
                host("nas", "100.0.0.1"),
            ],
            final_wait_secs: 180,
            upsc: "apc@127.0.0.1:1".into(),
            offdelay_secs: 20,
        }
        .save(dir.path())
        .unwrap();
        let mut c = ctl_with_extras(dir.path(), vec![extra("nas", "100.0.0.1")]);
        assert!(!c.nodes_known);
        let mut i = c.init.clone();
        i.power.extra_hosts = vec![extra("nas", "100.0.0.2"), extra("pve", "100.0.0.3")];
        i.power.final_wait_secs = 300;
        c.set_init(0.0, i);
        c.write_hosts_file();
        let want = HostsFile {
            hosts: vec![
                host("a", "192.168.0.1"),
                host("b", "192.168.0.2"),
                host("nas", "100.0.0.2"),
                host("pve", "100.0.0.3"),
            ],
            final_wait_secs: 300,
            upsc: "apc@127.0.0.1:1".into(),
            offdelay_secs: 20,
        };
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(want.clone()));
        // a second change drops the extras of the first one, never a node
        let mut i = c.init.clone();
        i.power.extra_hosts = Vec::new();
        c.set_init(0.0, i);
        c.write_hosts_file();
        assert_eq!(
            HostsFile::load(dir.path()).unwrap().unwrap().hosts,
            vec![host("a", "192.168.0.1"), host("b", "192.168.0.2")]
        );
    }

    #[test]
    fn a_file_without_known_nodes_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let only_extras = HostsFile {
            hosts: vec![host("nas", "100.0.0.1")],
            final_wait_secs: 180,
            upsc: "apc@127.0.0.1:1".into(),
            offdelay_secs: 20,
        };
        only_extras.save(dir.path()).unwrap();
        let mut c = ctl_with_extras(dir.path(), vec![extra("nas", "100.0.0.1")]);
        c.init.power.final_wait_secs = 300;
        c.write_hosts_file();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(only_extras));
    }

    /// A server that accepts connections and never answers.
    async fn silent_listener() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((s, _)) = listener.accept().await {
                held.push(s);
            }
        });
        port
    }

    #[tokio::test]
    async fn a_new_client_restarts_a_running_refresh() {
        let dir = tempfile::tempdir().unwrap();
        let port = silent_listener().await;
        let kubeconfig = dir.path().join("kubeconfig");
        std::fs::write(
            &kubeconfig,
            format!(
                "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: http://127.0.0.1:{port}\ncontexts:\n- name: c\n  context:\n    cluster: c\n    user: u\ncurrent-context: c\nusers:\n- name: u\n  user: {{}}\n"
            ),
        )
        .unwrap();
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        let mut i = init(1, rackscreen_core::power::Mode::Armed);
        i.kubeconfig = kubeconfig;
        let mut c = Ctl::new(dir.path().to_path_buf(), i);
        let mut task = None;
        c.start_refresh(&mut task).await;
        let first = task.as_ref().expect("a refresh runs").abort_handle();
        // same client: the running read is kept
        c.start_refresh(&mut task).await;
        tokio::task::yield_now().await;
        assert!(!first.is_finished());
        // a new token: the running read is stale, a new one starts now
        c.command(1.0, Command::Reload);
        c.start_refresh(&mut task).await;
        let second = task.as_ref().expect("a new refresh runs").abort_handle();
        tokio::time::timeout(Duration::from_secs(2), async {
            while !first.is_finished() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the stale refresh is aborted");
        assert!(!second.is_finished());
        second.abort();
    }

    #[tokio::test]
    async fn no_app_stop_is_logged_after_an_aborted_step() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        c.machine.step(0.0, Input::Manual(Manual::ShutdownNow));
        c.stop_started = Some(0.0);
        c.timed_out = false;
        let mut step: Step = None;
        c.execute(180.0, Action::AbortStep, &mut step).await;
        c.step_finished(200.0, Ok(()));
        c.step_finished(210.0, Ok(()));
        assert!(!c.log.iter().any(|e| e.kind == "app_stop"), "{:?}", c.log);
        assert_eq!(measured(&c.log).app_stop_secs, None);
    }

    fn reading(on_battery: bool, charge: f32) -> UpsReading {
        UpsReading {
            on_battery,
            charge_pct: Some(charge),
            runtime_secs: Some(1500),
            load_pct: 10.0,
            nominal_w: 900.0,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn a_real_fsd_writes_the_hosts_file_and_logs_the_discharge() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        let mut c = ctl_with_extras(dir.path(), vec![extra("nas", "100.0.0.1")]);
        c.refreshed(Refreshed {
            generation: c.generation,
            ..one_node()
        });
        std::fs::remove_file(dir.path().join(crate::power_files::HOSTS_FILE)).unwrap();
        c.track_outage(0.0, &reading(true, 80.0));
        c.machine.step(0.0, Input::Ups(reading(true, 80.0)));
        c.track_outage(300.0, &reading(true, 60.0));
        c.machine.step(300.0, Input::Ups(reading(true, 60.0)));
        let mut step: Step = None;
        c.execute(300.0, Action::Fsd { dry: false }, &mut step)
            .await;
        assert_eq!(
            HostsFile::load(dir.path()).unwrap().unwrap().hosts,
            vec![host("b", "192.168.0.98"), host("nas", "100.0.0.1")]
        );
        let d = c
            .log
            .iter()
            .find(|e| e.kind == "discharge")
            .and_then(|e| e.discharge)
            .expect("a discharge entry");
        assert_eq!(d.pct_per_min, 4.0);
        assert_eq!(d.load_w, 90.0);
    }

    #[tokio::test(start_paused = true)]
    async fn fsd_to_a_silent_upsd_gives_up_within_the_bound() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(NUT_FILE),
            r#"{"rackscreen_password":"pw","secondary_password":"x"}"#,
        )
        .unwrap();
        let port = silent_listener().await;
        let mut c = Ctl::new(
            dir.path().to_path_buf(),
            init(port, rackscreen_core::power::Mode::Armed),
        );
        let real = Instant::now();
        let t0 = tokio::time::Instant::now();
        let r = c.send_fsd().await;
        assert!(r.unwrap_err().starts_with("attempt 3:"));
        let bound = NUT_TIMEOUT * FSD_TRIES + Duration::from_secs((FSD_TRIES - 1) as u64);
        assert!(
            t0.elapsed() <= bound + Duration::from_millis(100),
            "{:?}",
            t0.elapsed()
        );
        assert!(
            real.elapsed() < Duration::from_secs(5),
            "{:?}",
            real.elapsed()
        );
        let last = c.log.last().unwrap();
        assert!(
            last.text.starts_with("FSD failed (attempt 3:"),
            "{}",
            last.text
        );
    }

    /// Drives the machine to a real FSD on battery and runs that action.
    async fn fsd_on_battery(c: &mut Ctl) -> Vec<Action> {
        let low = UpsReading {
            runtime_secs: Some(100),
            ..reading(true, 80.0)
        };
        c.machine.step(0.0, Input::Ups(low.clone()));
        c.machine.step(5.0, Input::Tick);
        c.machine.step(
            10.0,
            Input::StepDone {
                ok: true,
                error: None,
            },
        );
        let a = c.machine.step(
            20.0,
            Input::StepDone {
                ok: true,
                error: None,
            },
        );
        assert!(a.contains(&Action::Fsd { dry: false }), "{a:?}");
        let mut step: Step = None;
        c.execute(20.0, Action::Fsd { dry: false }, &mut step).await
    }

    #[tokio::test]
    async fn a_failed_fsd_reaches_the_machine_and_mains_back_allows_restore() {
        let dir = tempfile::tempdir().unwrap();
        // no nut.json: the FSD cannot be sent
        let mut c = ctl(dir.path());
        let answer = fsd_on_battery(&mut c).await;
        assert_eq!(
            c.machine.allowed(Manual::Cancel),
            Err("FSD failed; it is sent again while on battery")
        );
        assert!(
            answer
                .iter()
                .any(|a| matches!(a, Action::Log(t) if t.contains("sending it again"))),
            "{answer:?}"
        );
        // it is sent again after FSD_RETRY_SECS
        let a = c.machine.step(51.0, Input::Tick);
        assert!(a.contains(&Action::Fsd { dry: false }), "{a:?}");
        let mut step: Step = None;
        c.execute(51.0, Action::Fsd { dry: false }, &mut step).await;
        // mains back: nothing powered off, the apps can come back
        c.machine.step(60.0, Input::Ups(reading(false, 80.0)));
        assert!(
            matches!(c.machine.state(), State::RestoreFailed { error } if error.starts_with("FSD failed: cannot send FSD")),
            "{:?}",
            c.machine.state()
        );
        assert_eq!(c.machine.allowed(Manual::Restore), Ok(()));
    }

    #[tokio::test]
    async fn a_failed_restore_is_tried_again_while_the_restore_file_is_there() {
        use rackscreen_core::power::machine::RESTORE_RETRY_SECS;
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        let mut step: Step = None;
        for a in c.machine.step(0.0, Input::PendingRestore) {
            c.execute(0.0, a, &mut step).await;
        }
        let r = wait_task(&mut step).await.unwrap();
        step = None;
        c.step_finished(1.0, r);
        assert!(matches!(c.machine.state(), State::RestoreFailed { .. }));
        // no restore file: nothing to try again
        assert!(!c.tick(1.0 + RESTORE_RETRY_SECS).contains(&Action::Restore));
        std::fs::write(dir.path().join(RESTORE_FILE), "{}").unwrap();
        let a = c.tick(2.0 + RESTORE_RETRY_SECS);
        assert!(a.contains(&Action::Restore), "{a:?}");
        assert!(step.is_none());
    }

    #[tokio::test]
    async fn disarming_before_fsd_puts_the_apps_back_even_with_auto_restore_off() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        c.init.power.restore.auto = false;
        c.machine.step(0.0, Input::Ups(reading(true, 80.0)));
        c.machine.step(
            0.0,
            Input::Ups(UpsReading {
                runtime_secs: Some(100),
                ..reading(true, 80.0)
            }),
        );
        c.machine.step(5.0, Input::Tick);
        assert!(matches!(c.machine.state(), State::StoppingApps { .. }));
        let mut i = c.init.clone();
        i.power.mode = rackscreen_core::power::Mode::Dry;
        let actions = c.set_init(6.0, i);
        assert!(actions.contains(&Action::Restore), "{actions:?}");
        let mut step: Step = None;
        for a in actions {
            c.execute(6.0, a, &mut step).await;
        }
        assert!(matches!(c.machine.state(), State::Restoring { .. }));
        // the restore really runs (and fails here: no cluster), it does not
        // wait for the button
        let r = wait_task(&mut step).await.unwrap();
        assert!(r.unwrap_err().contains("no cluster access"));
    }

    #[test]
    fn the_hosts_file_carries_only_ip_addresses_and_the_ups() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(TOKEN_FILE), "tok\n").unwrap();
        let mut c = ctl(dir.path());
        c.init.power.ups_offdelay_secs = 45;
        let node = |name: &str, ip: &str| NodeInfo {
            name: name.into(),
            ip: ip.into(),
            ready: true,
            unschedulable: false,
        };
        c.refreshed(Refreshed {
            generation: c.generation,
            cluster: Ok((
                vec![
                    node("a", "192.168.0.9"),
                    node("b", "-f"),
                    node("c", ""),
                    node("d", "fd7a::1"),
                ],
                Default::default(),
            )),
            checks: Ok(Vec::new()),
        });
        let f = HostsFile::load(dir.path()).unwrap().unwrap();
        assert_eq!(
            f.hosts,
            vec![host("a", "192.168.0.9"), host("d", "fd7a::1")]
        );
        assert_eq!(f.upsc, "apc@127.0.0.1:1");
        assert_eq!(f.offdelay_secs, 45);
    }

    #[test]
    fn the_final_wait_warning_is_quiet_on_the_defaults_and_shown_once() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = ctl(dir.path());
        assert!(c.status(0.0).warnings.is_empty());
        // a short failsafe: warned, without a UPS reading
        c.init.power.failsafe.runtime_secs = 180;
        assert_eq!(
            c.status(0.0).warnings,
            vec![Warning::FinalWaitLong {
                wait_secs: 250,
                failsafe_secs: 180
            }]
        );
        // with a reading the failsafe warning says it, and only once
        c.machine.step(0.0, Input::Ups(reading(false, 100.0)));
        let w = c.status(0.0).warnings;
        assert_eq!(
            w,
            vec![Warning::FailsafeShort {
                failsafe_secs: 180,
                needs_secs: 250
            }]
        );
        // the recommendation, applied, is quiet again
        let rec = c.status(0.0).recs.unwrap().failsafe_runtime_secs;
        c.init.power.failsafe.runtime_secs = rec;
        assert!(c.status(0.0).warnings.is_empty());
    }

    #[test]
    fn the_checklist_reads_the_nut_setup_stamp() {
        let dir = tempfile::tempdir().unwrap();
        // no files: not run, by the same rule as GET /api/power/setup
        let s = ctl(dir.path()).status(0.0).setup;
        assert!(!s.nut_setup && !nut_setup_done(dir.path()));
        std::fs::write(
            dir.path().join(NUT_FILE),
            r#"{"rackscreen_password":"pw","secondary_password":"x"}"#,
        )
        .unwrap();
        let mut c = ctl(dir.path());
        // nut.json alone: the run did not finish (no restart, no stamp)
        let s = c.status(0.0).setup;
        assert!(!s.nut_setup && !s.shutdowncmd && s.nut_applied.is_none());
        assert_eq!(s.nut_setup, nut_setup_done(dir.path()));
        let stamp = NutStamp {
            unix: 1,
            ups: "apc".into(),
            failsafe_charge_pct: 10,
            failsafe_runtime_secs: 300,
            offdelay_secs: 20,
            shutdowncmd: "/usr/local/bin/rackscreen power-final || /sbin/shutdown -h +0".into(),
        };
        std::fs::write(
            dir.path().join(crate::power_files::NUT_STAMP_FILE),
            serde_json::to_vec(&stamp).unwrap(),
        )
        .unwrap();
        c.command(0.0, Command::Reload);
        let s = c.status(0.0).setup;
        assert!(s.nut_setup && s.shutdowncmd, "{s:?}");
        assert_eq!(s.nut_setup, nut_setup_done(dir.path()));
        assert!(s.nut_drift.is_empty(), "{:?}", s.nut_drift);
        // the config moved on since
        c.init.power.failsafe.runtime_secs = 360;
        c.init.power.ups_offdelay_secs = 30;
        assert_eq!(
            c.status(0.0).setup.nut_drift,
            vec![
                "failsafe runtime: 300 s → 360 s".to_string(),
                "UPS off-delay: 20 s → 30 s".to_string()
            ]
        );
        // an upsmon that does not run power-final
        let other = NutStamp {
            shutdowncmd: "/sbin/shutdown -h +0".into(),
            ..stamp
        };
        std::fs::write(
            dir.path().join(crate::power_files::NUT_STAMP_FILE),
            serde_json::to_vec(&other).unwrap(),
        )
        .unwrap();
        c.command(0.0, Command::Reload);
        assert!(!c.status(0.0).setup.shutdowncmd);
    }

    #[test]
    fn bad_files_do_not_panic() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(NUT_FILE), "not json").unwrap();
        std::fs::write(
            dir.path().join(crate::power_files::LOG_FILE),
            "garbage\n{}\n",
        )
        .unwrap();
        std::fs::create_dir(dir.path().join(TOKEN_FILE)).unwrap();
        let mut c = ctl(dir.path());
        assert!(c.secrets.is_none() && c.token.is_none() && c.log.is_empty());
        let s = c.status(0.0);
        assert!(!s.setup.nut_setup && !s.setup.token);
    }
}
