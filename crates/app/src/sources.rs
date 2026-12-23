//! The data sources of a running monitor: which ones a config asks for, and
//! starting and stopping only those that changed when it is edited.

use std::collections::HashSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use rackscreen_core::event::{Event, LinkTarget};
use rackscreen_core::links::{Fault, Reason};
use rackscreen_core::source_id::SourceId;
use rackscreen_core::theme::Role;
use rackscreen_sources::{
    ai_models, argocd, arr, astro, bambu, buienradar, electricity, gif, github, homeassistant, iss,
    jellyfin, k8s, open_meteo, portwatch, prometheus, qbittorrent, sen, spotify, EventTx,
    SourceCtx,
};
use tokio::sync::{watch, OnceCell, Semaphore};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::config::{expand_home, ArrCfg, BambuMode, Config};

/// How long a stopped source gets to end by itself before it is aborted.
const STOP_WAIT: Duration = Duration::from_secs(2);

/// One source and the settings it runs with. The cluster's sources carry the
/// kubeconfig's path.
#[derive(Clone, Debug, PartialEq)]
pub enum Spec {
    Pods(PathBuf),
    Nodes(PathBuf),
    Prometheus(PathBuf, prometheus::PromConfig),
    ArgoCd(PathBuf, argocd::ArgoConfig),
    QBittorrent(PathBuf, qbittorrent::QbitConfig),
    Arr(PathBuf, arr::ArrConfig),
    Electricity(electricity::ElectricityConfig),
    PortWatch(portwatch::PortWatchConfig),
    AiModels(ai_models::AiModelsConfig),
    Jellyfin(jellyfin::JellyfinConfig),
    Bambu(bambu::BambuConfig),
    HomeAssistant(homeassistant::HaConfig),
    Spotify(spotify::SpotifyConfig),
    Astro { lat: f64, lon: f64 },
    Weather(open_meteo::WeatherConfig),
    Rain(buienradar::RainConfig),
    Iss(iss::IssConfig),
    Github(github::GithubConfig),
    Sen,
    Gif(gif::GifSpec),
}

impl Spec {
    pub fn id(&self) -> SourceId {
        match self {
            Spec::Pods(_) => SourceId::Pods,
            Spec::Nodes(_) => SourceId::Nodes,
            Spec::Prometheus(..) => SourceId::Prometheus,
            Spec::ArgoCd(..) => SourceId::ArgoCd,
            Spec::QBittorrent(..) => SourceId::QBittorrent,
            Spec::Arr(..) => SourceId::Arr,
            Spec::Electricity(_) => SourceId::Electricity,
            Spec::PortWatch(_) => SourceId::PortWatch,
            Spec::AiModels(_) => SourceId::AiModels,
            Spec::Jellyfin(_) => SourceId::Jellyfin,
            Spec::Bambu(_) => SourceId::Bambu,
            Spec::HomeAssistant(_) => SourceId::HomeAssistant,
            Spec::Spotify(_) => SourceId::Spotify,
            Spec::Astro { .. } => SourceId::Astro,
            Spec::Weather(_) => SourceId::Weather,
            Spec::Rain(_) => SourceId::Rain,
            Spec::Iss(_) => SourceId::Iss,
            Spec::Github(_) => SourceId::Github,
            Spec::Sen => SourceId::Sen,
            Spec::Gif(g) => SourceId::Gif(g.index),
        }
    }

    /// A source running with `self` does what `new` asks for.
    fn covers(&self, new: &Spec) -> bool {
        match (self, new) {
            // the name is only for the log
            (Spec::Gif(a), Spec::Gif(b)) => a.index == b.index && a.url == b.url,
            _ => self == new,
        }
    }

    /// What `self` sent still holds under `new`. Home Assistant's entities
    /// are moved one by one (`Model::renumber`), so only another server or
    /// login voids them.
    fn keeps_data(&self, new: &Spec) -> bool {
        matches!((self, new), (Spec::HomeAssistant(a), Spec::HomeAssistant(b))
            if a.url == b.url && a.token == b.token)
    }
}

/// The sources `cfg` asks for, in start order. `held` are widgets shown for
/// a while outside the loops. With `fake` the simulated source stands in for
/// everything but GIFs and the SEN stream.
pub fn wanted(cfg: &Config, fake: bool, held: &[Role]) -> Vec<Spec> {
    let mut roles: HashSet<Role> = cfg
        .screens
        .iter()
        .filter_map(|s| cfg.screen_roles(s).ok())
        .flatten()
        .collect();
    roles.extend(held);
    let mut out = Vec::new();
    if !fake {
        cluster_specs(cfg, &mut out);
        public_specs(cfg, &roles, &mut out);
        located_specs(cfg, &mut out);
    }
    for (i, g) in cfg.gifs.iter().enumerate() {
        let index = i as u16;
        if roles.contains(&Role::Gif(index)) {
            out.push(Spec::Gif(gif::GifSpec {
                index,
                name: g.name.clone(),
                url: g.url.clone(),
            }));
        }
    }
    if roles.contains(&Role::Sen) {
        out.push(Spec::Sen);
    }
    out
}

fn cluster_specs(cfg: &Config, out: &mut Vec<Spec>) {
    let at = expand_home(&cfg.k8s.kubeconfig);
    out.push(Spec::Pods(at.clone()));
    out.push(Spec::Nodes(at.clone()));
    let p = &cfg.prometheus;
    out.push(Spec::Prometheus(
        at.clone(),
        prometheus::PromConfig {
            namespace: p.namespace.clone(),
            service: p.service.clone(),
            port: p.port,
            poll_secs: p.poll_secs,
            ignore_alerts: p.ignore_alerts.clone(),
        },
    ));
    if cfg.argocd.enabled {
        out.push(Spec::ArgoCd(
            at.clone(),
            argocd::ArgoConfig {
                namespace: cfg.argocd.namespace.clone(),
            },
        ));
    }
    if cfg.qbittorrent.enabled {
        let q = &cfg.qbittorrent;
        out.push(Spec::QBittorrent(
            at.clone(),
            qbittorrent::QbitConfig {
                namespace: q.namespace.clone(),
                service: q.service.clone(),
                port: q.port,
                user: q.user.clone(),
                pass: q.pass.clone(),
                poll_secs: q.poll_secs,
            },
        ));
    }
    if cfg.media.keyed() {
        let app = |kind, a: &ArrCfg| arr::ArrApp {
            kind,
            service: a.service.clone(),
            port: a.port,
            api_key: a.api_key.trim().to_string(),
        };
        let apps = [
            app(arr::ArrKind::Radarr, &cfg.media.radarr),
            app(arr::ArrKind::Sonarr, &cfg.media.sonarr),
            app(arr::ArrKind::Lidarr, &cfg.media.lidarr),
        ];
        out.push(Spec::Arr(
            at,
            arr::ArrConfig {
                namespace: cfg.media.namespace.clone(),
                apps: apps.into_iter().filter(|a| !a.api_key.is_empty()).collect(),
                poll_secs: 10,
            },
        ));
    }
}

/// Sources that need neither the cluster nor the rack's location.
fn public_specs(cfg: &Config, roles: &HashSet<Role>, out: &mut Vec<Spec>) {
    if cfg.electricity.enabled && !cfg.electricity.token.is_empty() {
        out.push(Spec::Electricity(electricity::ElectricityConfig {
            zone: cfg.electricity.zone.clone(),
            token: cfg.electricity.token.clone(),
            poll_secs: cfg.electricity.poll_secs,
        }));
    }
    if roles.contains(&Role::PortWatch) {
        out.push(Spec::PortWatch(portwatch::PortWatchConfig {
            poll_secs: cfg.portwatch.effective_poll_secs(),
        }));
    }
    if cfg.ai_models.ready() {
        out.push(Spec::AiModels(ai_models::AiModelsConfig {
            api_key: cfg.ai_models.api_key.trim().to_string(),
            poll_secs: cfg.ai_models.effective_poll_secs(),
        }));
    }
    if cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty() {
        out.push(Spec::Jellyfin(jellyfin::JellyfinConfig {
            url: cfg.jellyfin.url.trim().to_string(),
            api_key: cfg.jellyfin.api_key.clone(),
            poll_secs: cfg.jellyfin.poll_secs,
        }));
    }
    out.extend(bambu_spec(cfg));
    let entities: Vec<homeassistant::HaQuery> = cfg
        .homeassistant
        .entities
        .iter()
        .enumerate()
        .map(|(i, e)| (i as u16, e))
        .filter(|(i, _)| roles.contains(&Role::Ha(*i)))
        .map(|(index, e)| homeassistant::HaQuery {
            index,
            entity: e.entity.trim().to_string(),
            attribute: Some(e.attribute.trim().to_string()).filter(|a| !a.is_empty()),
            unit: Some(e.unit.trim().to_string()).filter(|u| !u.is_empty()),
        })
        .collect();
    if cfg.homeassistant.ready() && !entities.is_empty() {
        out.push(Spec::HomeAssistant(homeassistant::HaConfig {
            url: cfg.homeassistant.url.trim().to_string(),
            token: cfg.homeassistant.token.trim().to_string(),
            poll_secs: cfg.homeassistant.poll_secs,
            entities,
        }));
    }
    // starts even before a login exists and picks one up once the web UI
    // writes it
    if cfg.spotify.enabled && !cfg.spotify.client_id.trim().is_empty() {
        out.extend(crate::spotify::token_path().map(|token_path| {
            Spec::Spotify(spotify::SpotifyConfig {
                client_id: cfg.spotify.client_id.trim().to_string(),
                token_path,
            })
        }));
    }
    if cfg.github.enabled && !cfg.github.token.is_empty() {
        out.push(Spec::Github(github::GithubConfig {
            token: cfg.github.token.clone(),
            poll_secs: cfg.github.poll_secs,
            ci_repos: cfg.github.ci_repos.clone(),
        }));
    }
}

/// Cloud mode starts before a login exists and picks one up once the web UI
/// writes it.
fn bambu_spec(cfg: &Config) -> Option<Spec> {
    let b = &cfg.bambu;
    if !b.ready() {
        return None;
    }
    Some(Spec::Bambu(match b.mode {
        BambuMode::Lan => {
            bambu::BambuConfig::lan(&b.host, &b.serial, &b.access_code, crate::bambu::pin_path())
        }
        BambuMode::Cloud => bambu::BambuConfig::cloud(&b.serial, crate::bambu::token_path()?),
    }))
}

fn located_specs(cfg: &Config, out: &mut Vec<Spec>) {
    let Some((lat, lon)) = cfg.location() else {
        return;
    };
    // sun and moon cost nothing and every sky role wants them
    out.push(Spec::Astro { lat, lon });
    if cfg.weather.enabled {
        out.push(Spec::Weather(open_meteo::WeatherConfig {
            lat,
            lon,
            poll_secs: cfg.weather.poll_secs,
        }));
    }
    if cfg.rain.enabled {
        out.push(Spec::Rain(buienradar::RainConfig {
            lat,
            lon,
            poll_secs: cfg.rain.poll_secs,
        }));
    }
    if cfg.iss.enabled {
        out.push(Spec::Iss(iss::IssConfig {
            lat,
            lon,
            min_elevation: cfg.iss.min_elevation,
            cache: crate::play::state_dir().map(|d| iss::tle_cache_path_in(&d)),
        }));
    }
}

/// What is switched on but cannot run yet, for the log.
pub fn incomplete(cfg: &Config) -> Vec<&'static str> {
    let mut out = Vec::new();
    let mut say = |when: bool, what| {
        if when {
            out.push(what);
        }
    };
    say(
        cfg.electricity.enabled && cfg.electricity.token.is_empty(),
        "electricity enabled but no token set; electricity screens stay on no-data",
    );
    say(
        cfg.ai_models.enabled && !cfg.ai_models.ready(),
        "ai_models enabled but no api_key set; ai-models screen stays on set-token",
    );
    say(
        cfg.jellyfin.enabled && cfg.jellyfin.url.trim().is_empty(),
        "jellyfin enabled but no url set; the role says Check config",
    );
    say(
        cfg.bambu.enabled && bambu_spec(cfg).is_none(),
        "bambu enabled but not set up; the role says Check config",
    );
    say(
        cfg.homeassistant.enabled && !cfg.homeassistant.ready(),
        "homeassistant enabled but url or token missing; its roles say Check config",
    );
    say(
        cfg.spotify.enabled && cfg.spotify.client_id.trim().is_empty(),
        "spotify enabled but no client id set; add one in the web UI",
    );
    say(
        cfg.github.enabled && cfg.github.token.is_empty(),
        "github enabled but no token set; gh-activity stays on the key icon",
    );
    say(
        cfg.media.enabled && !cfg.media.keyed(),
        "media enabled but no arr api key set; the media card shows the qBittorrent torrent",
    );
    say(
        (cfg.weather.enabled || cfg.rain.enabled || cfg.iss.enabled) && cfg.location().is_none(),
        "weather/rain/iss enabled but no location set; sky screens show a pin",
    );
    out
}

pub type Task = Pin<Box<dyn Future<Output = ()> + Send>>;

/// Turns a `Spec` into the task that runs it. Tests use their own.
pub type Launch = Box<dyn FnMut(&Spec, SourceCtx) -> Task + Send>;

struct Running {
    spec: Spec,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

/// The running sources. Every one has its own token, a child of the
/// monitor's, so it can be stopped alone.
pub struct SourceSet {
    runtime: tokio::runtime::Handle,
    tx: EventTx,
    shutdown: CancellationToken,
    launch: Launch,
    running: Vec<Running>,
}

impl SourceSet {
    pub fn new(
        runtime: tokio::runtime::Handle,
        tx: EventTx,
        shutdown: CancellationToken,
        launch: Launch,
    ) -> SourceSet {
        SourceSet {
            runtime,
            tx,
            shutdown,
            launch,
            running: Vec::new(),
        }
    }

    /// Stop every source `wanted` does not have, or has with other settings,
    /// and wait until they sent their last event. Returns those whose data
    /// no longer holds. Call `start_missing` once the model has let go of it.
    ///
    /// Blocks; not for a thread that runs a tokio runtime.
    pub fn stop_unwanted(&mut self, wanted: &[Spec]) -> Vec<SourceId> {
        let (keep, gone): (Vec<_>, Vec<_>) = std::mem::take(&mut self.running)
            .into_iter()
            .partition(|r| {
                // one that ended by itself (no cluster to talk to) is tried
                // again; a GIF is done once it is decoded
                let ended = r.task.is_finished() && !matches!(r.spec, Spec::Gif(_));
                !ended && wanted.iter().any(|w| r.spec.covers(w))
            });
        self.running = keep;
        for r in &gone {
            r.stop.cancel();
        }
        let mut forget = Vec::new();
        self.runtime.block_on(async {
            let deadline = tokio::time::Instant::now() + STOP_WAIT;
            for mut r in gone {
                let id = r.spec.id();
                if tokio::time::timeout_at(deadline, &mut r.task)
                    .await
                    .is_err()
                {
                    tracing::debug!("{id:?} did not stop in time; aborted");
                    r.task.abort();
                    let _ = r.task.await;
                }
                if !wanted.iter().any(|w| w.id() == id && r.spec.keeps_data(w)) {
                    forget.push(id);
                }
            }
        });
        forget
    }

    /// Start the sources of `wanted` that do not run yet.
    pub fn start_missing(&mut self, wanted: &[Spec]) {
        for spec in wanted {
            if self.running.iter().any(|r| r.spec.covers(spec)) {
                continue;
            }
            let stop = self.shutdown.child_token();
            let ctx = SourceCtx {
                tx: self.tx.clone(),
                shutdown: stop.clone(),
            };
            tracing::debug!("source {:?} starts", spec.id());
            let task = self.runtime.spawn((self.launch)(spec, ctx));
            self.running.push(Running {
                spec: spec.clone(),
                stop,
                task,
            });
        }
    }

    pub fn ids(&self) -> Vec<SourceId> {
        self.running.iter().map(|r| r.spec.id()).collect()
    }
}

/// The real sources.
pub struct Launcher {
    fake: bool,
    sen_demand: watch::Receiver<bool>,
    /// One GIF is loaded and decoded at a time.
    gif_lock: Arc<Semaphore>,
    /// The client all cluster sources share, made by the first; `None` in
    /// the cell when that failed.
    cluster: Option<(PathBuf, Arc<OnceCell<Option<k8s::KubeClient>>>)>,
}

impl Launcher {
    pub fn new(fake: bool, sen_demand: watch::Receiver<bool>) -> Launcher {
        Launcher {
            fake,
            sen_demand,
            gif_lock: Arc::new(Semaphore::new(1)),
            cluster: None,
        }
    }

    pub fn into_launch(mut self) -> Launch {
        Box::new(move |spec, ctx| self.task(spec, ctx))
    }

    fn task(&mut self, spec: &Spec, ctx: SourceCtx) -> Task {
        match spec.clone() {
            Spec::Pods(at) => self.on_cluster(at, ctx, k8s::run_pod_watch),
            Spec::Nodes(at) => self.on_cluster(at, ctx, k8s::run_node_watch),
            Spec::Prometheus(at, c) => self.on_cluster(at, ctx, move |client, ctx| {
                prometheus::run_prometheus(client, c, ctx)
            }),
            Spec::ArgoCd(at, c) => self.on_cluster(at, ctx, move |client, ctx| {
                argocd::run_argocd(client, c, ctx)
            }),
            Spec::QBittorrent(at, c) => self.on_cluster(at, ctx, move |client, ctx| {
                qbittorrent::run_qbittorrent(client, c, ctx)
            }),
            Spec::Arr(at, c) => {
                self.on_cluster(at, ctx, move |client, ctx| arr::run_arr(client, c, ctx))
            }
            Spec::Electricity(c) => Box::pin(electricity::run_electricity(c, ctx)),
            Spec::PortWatch(c) => Box::pin(portwatch::run_portwatch(c, ctx)),
            Spec::AiModels(c) => Box::pin(ai_models::run_ai_models(c, ctx)),
            Spec::Jellyfin(c) => Box::pin(jellyfin::run_jellyfin(c, ctx)),
            Spec::Bambu(c) => Box::pin(bambu::run_bambu(c, ctx)),
            Spec::HomeAssistant(c) => Box::pin(homeassistant::run_homeassistant(c, ctx)),
            Spec::Spotify(c) => Box::pin(spotify::run_spotify(c, ctx)),
            Spec::Astro { lat, lon } => Box::pin(astro::run_astro(lat, lon, ctx)),
            Spec::Weather(c) => Box::pin(open_meteo::run_weather(c, ctx)),
            Spec::Rain(c) => Box::pin(buienradar::run_rain(c, ctx)),
            Spec::Iss(c) => Box::pin(iss::run_iss(c, ctx)),
            Spec::Github(c) => Box::pin(github::run_github(c, ctx)),
            Spec::Sen => {
                // the simulator plays a recorded segment in place of the stream
                let feed = if self.fake {
                    sen::Feed::Loop(rackscreen_sources::fake::SEN_DEMO_SEGMENT)
                } else {
                    sen::Feed::Live
                };
                Box::pin(sen::run_sen(feed, ctx, self.sen_demand.clone()))
            }
            Spec::Gif(g) => Box::pin(gif::run_gif(g, gif_cache(), self.gif_lock.clone(), ctx)),
        }
    }

    fn client_cell(&mut self, kubeconfig: &Path) -> Arc<OnceCell<Option<k8s::KubeClient>>> {
        match &self.cluster {
            // the same file, and it did not fail
            Some((at, cell)) if at == kubeconfig && !matches!(cell.get(), Some(None)) => {
                cell.clone()
            }
            _ => {
                let cell = Arc::new(OnceCell::new());
                self.cluster = Some((kubeconfig.to_path_buf(), cell.clone()));
                cell
            }
        }
    }

    fn on_cluster<F, Fut>(&mut self, kubeconfig: PathBuf, ctx: SourceCtx, run: F) -> Task
    where
        F: FnOnce(k8s::KubeClient, SourceCtx) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        let cell = self.client_cell(&kubeconfig);
        Box::pin(async move {
            let make = || async {
                k8s::make_client(&kubeconfig)
                    .await
                    .inspect_err(|e| {
                        tracing::error!("kubernetes client: {e:#}");
                        ctx.emit(Event::link_down(LinkTarget::K8sApi, no_client(&kubeconfig)));
                    })
                    .ok()
            };
            let client = tokio::select! {
                _ = ctx.shutdown.cancelled() => return,
                c = cell.get_or_init(make) => c.clone(),
            };
            if let Some(client) = client {
                run(client, ctx).await;
            }
        })
    }
}

/// Why there is no client. Not the error itself: it can quote the kubeconfig,
/// and that has the login in it.
fn no_client(kubeconfig: &Path) -> Reason {
    let at = kubeconfig.display();
    if kubeconfig.exists() {
        Reason::new(
            Fault::Other,
            format!("The kubeconfig at {at} cannot be used."),
        )
    } else {
        Reason::new(Fault::NotFound, format!("There is no kubeconfig at {at}."))
    }
}

fn gif_cache() -> gif::GifCache {
    let dir = crate::config::gif_cache_dir().unwrap_or_else(|| {
        let d = std::env::temp_dir().join("rackscreen-gifs");
        tracing::warn!("no home directory; caching GIFs in {}", d.display());
        d
    });
    // under sudo the cache is the invoking user's, so the files are theirs
    let owner = crate::config::sudo_user().map(|u| (u.uid.as_raw(), u.gid.as_raw()));
    gif::GifCache { dir, owner }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{GifCfg, HaEntityCfg};
    use std::sync::{mpsc, Mutex};

    fn ids(specs: &[Spec]) -> Vec<SourceId> {
        specs.iter().map(Spec::id).collect()
    }

    fn with_gifs() -> Config {
        let mut c = Config::default();
        for name in ["cat", "dog"] {
            c.gifs.push(GifCfg {
                name: name.into(),
                url: format!("https://i.giphy.com/{name}.gif"),
            });
        }
        c.screens[0].roles = vec!["cpu".into(), "gif:cat".into()];
        c
    }

    #[test]
    fn a_config_asks_for_its_sources() {
        use SourceId::*;
        let mut c = Config::default();
        c.argocd.enabled = false;
        c.qbittorrent.enabled = false;
        c.media.enabled = false;
        assert_eq!(ids(&wanted(&c, false, &[])), [Pods, Nodes, Prometheus]);
        c.weather.enabled = true;
        c.github.enabled = true;
        assert_eq!(
            ids(&wanted(&c, false, &[])),
            [Pods, Nodes, Prometheus],
            "no location, no token"
        );
        assert_eq!(incomplete(&c).len(), 2, "{:?}", incomplete(&c));
        c.location.lat = Some(52.0);
        c.location.lon = Some(5.0);
        c.github.token = "t".into();
        assert_eq!(
            ids(&wanted(&c, false, &[])),
            [Pods, Nodes, Prometheus, Github, Astro, Weather]
        );
        assert!(incomplete(&c).is_empty());
    }

    #[test]
    fn a_held_widget_asks_for_its_source() {
        let mut c = with_gifs();
        assert_eq!(ids(&wanted(&c, true, &[])), [SourceId::Gif(0)]);
        assert_eq!(
            ids(&wanted(&c, true, &[Role::Gif(1), Role::Sen, Role::Cpu])),
            [SourceId::Gif(0), SourceId::Gif(1), SourceId::Sen]
        );
        c.homeassistant.enabled = true;
        c.homeassistant.url = "http://ha".into();
        c.homeassistant.token = "t".into();
        c.homeassistant.entities.push(HaEntityCfg {
            name: "desk".into(),
            entity: "sensor.desk".into(),
            ..Default::default()
        });
        assert!(!ids(&wanted(&c, false, &[])).contains(&SourceId::HomeAssistant));
        assert!(ids(&wanted(&c, false, &[Role::Ha(0)])).contains(&SourceId::HomeAssistant));
        assert!(ids(&wanted(&c, false, &[Role::PortWatch])).contains(&SourceId::PortWatch));
    }

    #[test]
    fn a_broken_kubeconfig_is_not_quoted() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path().join("k8s.yaml");
        assert_eq!(no_client(&at).fault(), Fault::NotFound);
        std::fs::write(&at, "users: s3cret").unwrap();
        let (tx, rx) = mpsc::channel();
        let ctx = SourceCtx {
            tx,
            shutdown: CancellationToken::new(),
        };
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let mut launcher = Launcher::new(false, watch::channel(false).1);
        runtime.block_on(launcher.task(&Spec::Pods(at), ctx));
        match rx.try_recv() {
            Ok(Event::Link {
                target: LinkTarget::K8sApi,
                up: false,
                reason: Some(r),
            }) => {
                assert_eq!(r.fault(), Fault::Other);
                assert!(!r.text().contains("s3cret"), "{}", r.text());
            }
            other => panic!("{other:?}"),
        }
    }

    struct Rig {
        runtime: tokio::runtime::Runtime,
        set: SourceSet,
        rx: mpsc::Receiver<Event>,
        started: Arc<Mutex<Vec<SourceId>>>,
    }

    /// Sources that send one event when they stop. `Astro` ends at once and
    /// `Github` ignores its token.
    fn rig() -> Rig {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let (tx, rx) = mpsc::channel();
        let started = Arc::new(Mutex::new(Vec::new()));
        let log = started.clone();
        let launch: Launch = Box::new(move |spec, ctx| {
            let id = spec.id();
            log.lock().unwrap().push(id);
            Box::pin(async move {
                match id {
                    SourceId::Astro => return,
                    SourceId::Github => std::future::pending::<()>().await,
                    _ => ctx.shutdown.cancelled().await,
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
                ctx.emit(Event::ForceNight(None));
            })
        });
        Rig {
            set: SourceSet::new(
                runtime.handle().clone(),
                tx,
                CancellationToken::new(),
                launch,
            ),
            runtime,
            rx,
            started,
        }
    }

    impl Rig {
        fn apply(&mut self, wanted: &[Spec]) -> Vec<SourceId> {
            let gone = self.set.stop_unwanted(wanted);
            self.set.start_missing(wanted);
            gone
        }
        fn started(&self) -> Vec<SourceId> {
            std::mem::take(&mut self.started.lock().unwrap())
        }
    }

    fn rain(poll_secs: u64) -> Spec {
        Spec::Rain(buienradar::RainConfig {
            lat: 52.0,
            lon: 5.0,
            poll_secs,
        })
    }

    fn portwatch() -> Spec {
        Spec::PortWatch(portwatch::PortWatchConfig { poll_secs: 60 })
    }

    #[test]
    fn untouched_sources_keep_running() {
        let mut r = rig();
        assert!(r.apply(&[rain(60), portwatch()]).is_empty());
        assert_eq!(r.started(), [SourceId::Rain, SourceId::PortWatch]);
        assert!(r.apply(&[rain(60), portwatch()]).is_empty());
        assert!(r.started().is_empty(), "nothing changed");
        // changed settings: only that one, and its last event is in the
        // queue before the new one starts
        let wanted = [rain(120), portwatch()];
        assert_eq!(r.set.stop_unwanted(&wanted), [SourceId::Rain]);
        assert_eq!(r.rx.try_iter().count(), 1);
        r.set.start_missing(&wanted);
        assert_eq!(r.started(), [SourceId::Rain]);
        // gone
        assert_eq!(r.apply(&[rain(120)]), [SourceId::PortWatch]);
        assert!(r.started().is_empty());
        assert_eq!(r.set.ids(), [SourceId::Rain]);
    }

    #[test]
    fn a_source_that_ended_is_tried_again_but_a_decoded_gif_is_not() {
        let mut r = rig();
        let astro = Spec::Astro { lat: 1.0, lon: 2.0 };
        r.apply(std::slice::from_ref(&astro));
        while !r.set.running[0].task.is_finished() {
            std::thread::yield_now();
        }
        assert_eq!(r.apply(&[astro]), [SourceId::Astro]);
        assert_eq!(r.started(), [SourceId::Astro, SourceId::Astro]);
        let gifs = wanted(&with_gifs(), true, &[]);
        r.apply(&gifs);
        r.started();
        let done = &mut r.set.running[0];
        done.stop.cancel();
        r.runtime.block_on(&mut done.task).unwrap();
        // renamed: the picture is the same
        let mut renamed = with_gifs();
        renamed.gifs[0].name = "kitty".into();
        renamed.screens[0].roles = vec!["gif:kitty".into()];
        let renamed = wanted(&renamed, true, &[]);
        assert!(r.apply(&renamed).is_empty());
        assert!(r.started().is_empty());
    }

    #[test]
    fn a_source_that_does_not_stop_is_aborted() {
        let mut r = rig();
        r.apply(&[Spec::Github(github::GithubConfig {
            token: "t".into(),
            poll_secs: 60,
            ci_repos: vec![],
        })]);
        let t = std::time::Instant::now();
        assert_eq!(r.apply(&[]), [SourceId::Github]);
        assert!(t.elapsed() < STOP_WAIT + Duration::from_secs(1));
        assert!(r.rx.try_recv().is_err());
    }

    #[test]
    fn another_entity_keeps_the_home_assistant_data() {
        let ha = |url: &str, n: u16| {
            Spec::HomeAssistant(homeassistant::HaConfig {
                url: url.into(),
                token: "t".into(),
                poll_secs: 10,
                entities: (0..n)
                    .map(|index| homeassistant::HaQuery {
                        index,
                        entity: format!("sensor.{index}"),
                        attribute: None,
                        unit: None,
                    })
                    .collect(),
            })
        };
        let mut r = rig();
        r.apply(&[ha("http://a", 1)]);
        assert!(r.apply(&[ha("http://a", 2)]).is_empty());
        assert_eq!(r.started().len(), 2, "restarted all the same");
        assert_eq!(r.apply(&[ha("http://b", 2)]), [SourceId::HomeAssistant]);
    }
}
