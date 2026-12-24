//! Start and stop the monitor: sources on tokio, displays on threads, the render loop.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use rackscreen_core::hold::HoldRefused;
use rackscreen_core::theme::Role;
use rackscreen_sources::SourceCtx;
use tokio_util::sync::CancellationToken;

use crate::config::{expand_home, Config};
use crate::hub::{Apply, Control, ControlHandle, HoldRequest, Hub};
use crate::live::{needs_monitor_restart, LiveConfig};
use crate::panels::{open_panels, Panels};
use crate::runloop::{RenderLoop, ScreenSlot};
use crate::sources::{self, Launcher, SourceSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SourceKind {
    Fake,
    K8s,
}

#[derive(Clone, Debug)]
pub struct RunOptions {
    pub sim: bool,
    pub sim_grid: bool,
    pub source: Option<SourceKind>,
    pub fps: Option<u32>,
    pub seed: u64,
}

impl Default for RunOptions {
    fn default() -> Self {
        Self {
            sim: false,
            sim_grid: false,
            source: None,
            fps: None,
            seed: 1,
        }
    }
}

pub struct Monitor {
    stop: Arc<AtomicBool>,
    shutdown: CancellationToken,
    runtime: tokio::runtime::Runtime,
    render_thread: Option<JoinHandle<()>>,
    panels: Option<Panels>,
    sources: SourceSet,
    /// The config the monitor runs with.
    cfg: Config,
    fake: bool,
    control: mpsc::Sender<Control>,
    /// Widgets shown outside the loops, and until when their sources stay.
    held: Vec<(Role, Instant)>,
    /// The hub whose control handle points at this monitor's render loop.
    hub: Option<Arc<Hub>>,
}

impl Monitor {
    pub fn start(cfg: &Config, opts: RunOptions) -> Result<Monitor> {
        Monitor::start_with_hub(cfg, opts, None)
    }

    /// Start, and when `hub` is given, publish status and frames into it and
    /// take controls from it.
    pub fn start_with_hub(
        cfg: &Config,
        opts: RunOptions,
        hub: Option<Arc<Hub>>,
    ) -> Result<Monitor> {
        let source = opts.source.unwrap_or(if opts.sim {
            SourceKind::Fake
        } else {
            SourceKind::K8s
        });
        let fps = opts.fps.unwrap_or(cfg.display.fps);
        // a config that cannot be used fails here, before anything runs
        let fake = source == SourceKind::Fake;
        let live = LiveConfig::from_config(cfg, fake)?;
        send_power_config(hub.as_deref(), cfg);
        let (tx, rx) = mpsc::channel();
        let (control_tx, control_rx) = mpsc::channel();
        let shutdown = CancellationToken::new();
        let ctx = SourceCtx {
            tx: tx.clone(),
            shutdown: shutdown.clone(),
        };
        // Sources only wait on the network; blocking work (DNS, GIF and
        // cover decodes) is short and serialised, so few threads do.
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(4)
            .enable_all()
            .build()?;
        // Freed response and decode buffers go back to the OS now and then.
        runtime.spawn(async {
            let mut tick = tokio::time::interval(std::time::Duration::from_secs(120));
            loop {
                tick.tick().await;
                rackscreen_sources::mem::trim();
            }
        });

        // sources
        let key_tx = match source {
            SourceKind::Fake => {
                let (cmd_tx, cmd_rx) = mpsc::channel();
                runtime.spawn(rackscreen_sources::fake::run_fake(
                    ctx.clone(),
                    cmd_rx,
                    opts.seed,
                ));
                let (key_tx, key_rx) = mpsc::channel::<char>();
                std::thread::spawn(move || {
                    for ch in key_rx {
                        if let Some(cmd) = rackscreen_sources::fake::FakeCmd::from_key(ch) {
                            if cmd_tx.send(cmd).is_err() {
                                break;
                            }
                        }
                    }
                });
                Some(key_tx)
            }
            SourceKind::K8s => None,
        };
        // The fake source stands in for the rest, but GIFs are pasted links
        // and SEN is a stream: they run in every mode.
        let (sen_demand, sen_wanted) = tokio::sync::watch::channel(false);
        let mut sources = SourceSet::new(
            runtime.handle().clone(),
            tx.clone(),
            shutdown.clone(),
            Launcher::new(fake, sen_wanted).into_launch(),
        );
        prepare_sources(cfg, fake);
        sources.start_missing(&sources::wanted(cfg, fake, &[]));
        warm_globe(cfg, &[]);

        // displays
        let panels = open_panels(cfg, opts.sim, opts.sim_grid, key_tx)?;
        let stop = panels.stop.clone();
        let slots: Vec<ScreenSlot> = panels
            .handles
            .iter()
            .enumerate()
            .map(|(i, h)| ScreenSlot::new(i, h.first_role(), h.orient, h.mailbox.clone()))
            .collect();
        let render = RenderLoop {
            rx,
            screens: slots,
            live,
            fps,
            stop: stop.clone(),
            play_path: crate::play::state_dir().map(|d| crate::play::request_path(&d)),
            control_rx,
            hub: hub.clone(),
            sen_demand,
        };
        if let Some(h) = &hub {
            // a restart with fewer screens drops the frames of the rest
            h.frames.set_active(cfg.screens.len());
            h.set_control(Some(ControlHandle {
                events: tx.clone(),
                control: control_tx.clone(),
            }));
        }
        let render_thread = std::thread::Builder::new()
            .name("render".into())
            .spawn(move || {
                if let Err(e) = render.run() {
                    tracing::error!("render loop: {e:#}");
                }
            })?;
        tracing::info!(
            "running ({} screens, {} fps, source {:?})",
            cfg.screens.len(),
            fps,
            source
        );
        Ok(Monitor {
            stop,
            shutdown,
            runtime,
            render_thread: Some(render_thread),
            panels: Some(panels),
            sources,
            cfg: cfg.clone(),
            fake,
            control: control_tx.clone(),
            held: Vec::new(),
            hub,
        })
    }

    /// `cfg` cannot be applied: the displays have to be opened again.
    pub fn needs_restart(&self, cfg: &Config) -> bool {
        needs_monitor_restart(&self.cfg, cfg)
    }

    /// Change the running monitor over to `cfg`: the panels keep their
    /// picture and sources whose settings did not change keep running. An
    /// error leaves it half changed; restart it then.
    pub fn apply(&mut self, cfg: &Config) -> Result<()> {
        if *cfg == self.cfg {
            return Ok(());
        }
        anyhow::ensure!(
            !self.needs_restart(cfg),
            "the displays have to be opened again"
        );
        let live = LiveConfig::from_config(cfg, self.fake)?;
        send_power_config(self.hub.as_deref(), cfg);
        prepare_sources(cfg, self.fake);
        let old = std::mem::replace(&mut self.cfg, cfg.clone());
        // a held GIF or entity may have another number now, or be gone
        let roles = cfg.pickable_roles();
        self.held.retain_mut(|(role, _)| {
            let name = old.role_name(*role);
            let now = match *role {
                // the panels know a GIF by its link, so it may be renamed
                Role::Gif(i) => {
                    let url = old.gifs.get(i as usize).map(|g| &g.url);
                    roles.iter().find(|r| match r {
                        Role::Gif(i) => cfg.gifs.get(*i as usize).map(|g| &g.url) == url,
                        _ => false,
                    })
                }
                _ => roles.iter().find(|r| cfg.role_name(**r) == name),
            };
            now.inspect(|r| *role = **r).is_some()
        });
        self.change(Some(live), None).map(|_| ())
    }

    /// Hold a widget over the loops (`Model::hold`). Its source runs for as
    /// long, in a loop or not.
    pub fn hold(&mut self, screen: Option<usize>, name: &str, secs: u32) -> Result<()> {
        let roles = self.cfg.pickable_roles();
        let Some(role) = roles.into_iter().find(|r| self.cfg.role_name(*r) == name) else {
            tracing::warn!("show now: {name} is not in the config the panels run with");
            return Ok(());
        };
        let until = Instant::now() + Duration::from_secs(secs as u64) + HOLD_SLACK;
        self.held.push((role, until));
        let refused = self.change(None, Some(HoldRequest { screen, role, secs }))?;
        if refused.is_some() {
            self.held.pop();
            self.change(None, None)?;
        }
        Ok(())
    }

    /// End every held widget and the running show.
    pub fn end_all(&mut self) -> Result<()> {
        let soon = Instant::now() + HOLD_SLACK;
        for (_, until) in &mut self.held {
            *until = (*until).min(soon);
        }
        self.control
            .send(Control::Stop)
            .ok()
            .context("the render loop is gone")
    }

    /// When the first held widget's source can stop.
    pub fn next_due(&self) -> Option<Instant> {
        self.held.iter().map(|(_, until)| *until).min()
    }

    /// Stop the sources of held widgets whose time is over.
    pub fn end_due_holds(&mut self) -> Result<()> {
        let now = Instant::now();
        self.held.retain(|(_, until)| *until > now);
        self.change(None, None).map(|_| ())
    }

    /// Stop what is no longer wanted, change the render loop over, start
    /// what is new; in that order, so no event meets the wrong settings.
    fn change(
        &mut self,
        live: Option<LiveConfig>,
        hold: Option<HoldRequest>,
    ) -> Result<Option<HoldRefused>> {
        let held: Vec<Role> = self.held.iter().map(|(r, _)| *r).collect();
        let wanted = sources::wanted(&self.cfg, self.fake, &held);
        let forget = self.sources.stop_unwanted(&wanted);
        let (done, taken) = mpsc::channel();
        self.control
            .send(Control::Apply(Box::new(Apply {
                live,
                forget,
                hold,
                done,
            })))
            .ok()
            .context("the render loop is gone")?;
        let refused = taken
            .recv_timeout(TAKE_OVER_WAIT)
            .context("the render loop did not take the change over")?;
        self.sources.start_missing(&wanted);
        warm_globe(&self.cfg, &held);
        Ok(refused)
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }

    pub fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    /// The flag the render loop raises when it stops on its own.
    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }

    /// Block until SIGINT, SIGTERM or the stop flag, then shut down.
    pub fn run_blocking(self) -> Result<()> {
        let stop = self.stop.clone();
        self.runtime
            .block_on(async move { wait_for_shutdown(&stop).await });
        self.shutdown();
        Ok(())
    }

    /// Stop everything and wait for the threads. Equivalent to dropping the monitor.
    pub fn shutdown(self) {
        drop(self);
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        if let Some(h) = self.hub.take() {
            h.set_control(None);
        }
        self.stop.store(true, Ordering::Relaxed);
        self.shutdown.cancel();
        if let Some(t) = self.render_thread.take() {
            let _ = t.join();
        }
        if let Some(p) = self.panels.take() {
            p.shutdown();
        }
    }
}

/// How long the render loop gets to change over; it does so between two
/// frames, at night within half a second.
const TAKE_OVER_WAIT: Duration = Duration::from_secs(5);

/// A held widget's source runs this much longer than asked: the screens
/// start and end one after the other.
const HOLD_SLACK: Duration = Duration::from_secs(30);

/// The power controller outlives monitors: every one hands it its config.
fn send_power_config(hub: Option<&Hub>, cfg: &Config) {
    if let Some(h) = hub {
        h.power_config(crate::power::PowerInit {
            power: cfg.power.clone(),
            kubeconfig: expand_home(&cfg.k8s.kubeconfig),
        });
    }
}

fn prepare_sources(cfg: &Config, fake: bool) {
    if !fake {
        for what in sources::incomplete(cfg) {
            tracing::warn!("{what}");
        }
    }
    rackscreen_sources::sen::set_fps(cfg.sen.fps);
}

/// The globe's map is decoded on first use; do it now, off the render
/// threads, when a screen will draw the globe (sen falls back to it).
fn warm_globe(cfg: &Config, held: &[Role]) {
    let draws = |r| cfg.uses_role(r) || held.contains(&r);
    if !draws(Role::Iss) && !draws(Role::Sen) {
        return;
    }
    let warm = std::thread::Builder::new()
        .name("globe-warm".into())
        .spawn(rackscreen_render::globe::warm);
    if let Err(e) = warm {
        tracing::debug!("globe warm-up thread: {e}");
    }
}

/// Resolves on SIGINT, SIGTERM (systemd stop/restart) or when the render loop
/// has already stopped on its own (renderer error, panic, or window closed).
pub async fn wait_for_shutdown(stop: &AtomicBool) {
    let render_stopped = async {
        while !stop.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => tracing::info!("SIGINT, stopping"),
        _ = sigterm() => tracing::info!("SIGTERM, stopping"),
        _ = render_stopped => tracing::info!("stop flag set, shutting down"),
    }
}

pub async fn sigterm() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut term) => {
                term.recv().await;
                return;
            }
            Err(e) => tracing::warn!("cannot install SIGTERM handler: {e}"),
        }
    }
    std::future::pending::<()>().await
}
