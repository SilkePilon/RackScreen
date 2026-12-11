//! Start and stop the monitor: sources on tokio, displays on threads, the render loop.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::JoinHandle;
use std::time::Duration;

use anyhow::{Context, Result};
use rackscreen_core::model::Thresholds;
use rackscreen_core::night::parse_hhmm;
use rackscreen_core::screens::Entry;
use rackscreen_core::shows::schedule::ShowScheduler;
use rackscreen_core::shows::world::{gap_px, Layout};
use rackscreen_core::theme::Role;
use rackscreen_sources::SourceCtx;
use tokio_util::sync::CancellationToken;

use crate::config::{expand_home, Config};
use crate::hub::{ControlHandle, Hub};
use crate::panels::{open_panels, Panels};
use crate::runloop::{LinkCfg, NightWindow, RenderLoop, ScreenSlot};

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
        if let Some(h) = &hub {
            h.power_config(crate::power::PowerInit {
                power: cfg.power.clone(),
                kubeconfig: expand_home(&cfg.k8s.kubeconfig),
            });
        }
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
            SourceKind::K8s => {
                spawn_k8s_sources(&runtime, cfg, ctx.clone());
                None
            }
        };

        // The fake source produces its own electricity events; every other
        // source mode polls the real APIs.
        if !matches!(source, SourceKind::Fake) {
            spawn_energy_sources(&runtime, cfg, &ctx);
            spawn_external_sources(&runtime, cfg, &ctx);
        }
        // GIFs are pasted links, real in every source mode.
        spawn_gif_source(&runtime, cfg, &ctx);
        let sen_demand = spawn_sen_source(&runtime, cfg, &ctx, matches!(source, SourceKind::Fake));
        // The globe's map is decoded on first use; do it now, off the render
        // threads, when a screen will draw the globe (sen falls back to it).
        if cfg.uses_role(Role::Iss) || cfg.uses_role(Role::Sen) {
            let warm = std::thread::Builder::new()
                .name("globe-warm".into())
                .spawn(rackscreen_render::globe::warm);
            if let Err(e) = warm {
                tracing::debug!("globe warm-up thread: {e}");
            }
        }

        // displays
        let panels = open_panels(cfg, opts.sim, opts.sim_grid, key_tx)?;
        let stop = panels.stop.clone();
        let slots: Vec<ScreenSlot> = panels
            .handles
            .iter()
            .enumerate()
            .map(|(i, h)| {
                ScreenSlot::new(
                    i,
                    h.first_role(),
                    h.orient,
                    h.mailbox.clone(),
                    cfg.display.brightness,
                )
            })
            .collect();
        // Each screen cycles through its configured role list.
        let screen_entries: Vec<Vec<Entry>> =
            panels.handles.iter().map(|h| h.entries.clone()).collect();

        // render loop
        let night = NightWindow {
            enabled: cfg.night.enabled,
            start_min: parse_hhmm(&cfg.night.start).context("night.start")?,
            end_min: parse_hhmm(&cfg.night.end).context("night.end")?,
        };
        let render = RenderLoop {
            rx,
            screens: slots,
            screen_entries,
            thresholds: Thresholds {
                hot_cpu: cfg.thresholds.hot_cpu,
                hot_mem: cfg.thresholds.hot_mem,
                hot_temp: cfg.thresholds.hot_temp,
            },
            night,
            fps,
            stop: stop.clone(),
            token_present: matches!(source, SourceKind::Fake)
                || (cfg.electricity.enabled && !cfg.electricity.token.is_empty()),
            location_present: matches!(source, SourceKind::Fake) || cfg.location().is_some(),
            github_token_present: matches!(source, SourceKind::Fake)
                || (cfg.github.enabled && !cfg.github.token.is_empty()),
            ai_models_token_present: matches!(source, SourceKind::Fake) || cfg.ai_models.ready(),
            ai_models_page_secs: cfg.ai_models.effective_page_secs(),
            arr_configured: matches!(source, SourceKind::Fake) || cfg.media.keyed(),
            jellyfin_configured: matches!(source, SourceKind::Fake)
                || (cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty()),
            music_configured: matches!(source, SourceKind::Fake)
                || (cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty()),
            printer_configured: matches!(source, SourceKind::Fake) || cfg.bambu.ready(),
            ha_configured: matches!(source, SourceKind::Fake) || cfg.homeassistant.ready(),
            ha_slots: cfg.ha_slots(),
            spotify_token: (!matches!(source, SourceKind::Fake)
                && cfg.spotify.enabled
                && !cfg.spotify.client_id.trim().is_empty())
            .then(crate::spotify::token_path)
            .flatten(),
            one_at_a_time: cfg.display.one_at_a_time,
            transitions: cfg.transitions.to_core()?,
            shows: ShowScheduler::new(cfg.shows.enabled, cfg.shows.every_mins, cfg.shows.defs()),
            show_layout: Layout {
                panels: panels.handles.len() as u32,
                gap: gap_px(cfg.shows.gap_mm),
            },
            show_order: cfg.shows.screen_order(panels.handles.len()),
            play_path: crate::play::state_dir().map(|d| crate::play::request_path(&d)),
            control_rx,
            hub: hub.clone(),
            links: LinkCfg {
                k8s: matches!(source, SourceKind::K8s),
                qbit: cfg.qbittorrent.enabled,
                electricity: cfg.electricity.enabled && !cfg.electricity.token.is_empty(),
                weather: cfg.weather.enabled && cfg.location().is_some(),
                rain: cfg.rain.enabled && cfg.location().is_some(),
                github: cfg.github.enabled && !cfg.github.token.is_empty(),
                argocd: cfg.argocd.enabled,
                simulated: matches!(source, SourceKind::Fake),
            },
            sen_demand,
            gif_names: cfg.gifs.iter().map(|g| g.name.clone()).collect(),
            ha_names: cfg
                .homeassistant
                .entities
                .iter()
                .map(|e| e.name.clone())
                .collect(),
        };
        if let Some(h) = &hub {
            // a restart with fewer screens drops the frames of the rest
            h.frames.set_active(cfg.screens.len());
            h.set_control(Some(ControlHandle {
                events: tx.clone(),
                control: control_tx,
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
            hub,
        })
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

/// The SEN live stream, when a screen has the `sen` role. It idles until the
/// render loop raises the returned demand flag; the simulator plays a
/// recorded segment in place of the stream.
fn spawn_sen_source(
    runtime: &tokio::runtime::Runtime,
    cfg: &Config,
    ctx: &SourceCtx,
    fake: bool,
) -> Option<tokio::sync::watch::Sender<bool>> {
    if !cfg.uses_role(Role::Sen) {
        return None;
    }
    let feed = if fake {
        rackscreen_sources::sen::Feed::Loop(rackscreen_sources::fake::SEN_DEMO_SEGMENT)
    } else {
        rackscreen_sources::sen::Feed::Live
    };
    rackscreen_sources::sen::set_fps(cfg.sen.fps);
    let (tx, rx) = tokio::sync::watch::channel(false);
    runtime.spawn(rackscreen_sources::sen::run_sen(feed, ctx.clone(), rx));
    Some(tx)
}

/// Download and decode the GIFs the screens show, if any.
fn spawn_gif_source(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
    let gifs: Vec<rackscreen_sources::gif::GifSpec> = cfg
        .used_gifs()
        .into_iter()
        .map(|(index, name, url)| rackscreen_sources::gif::GifSpec { index, name, url })
        .collect();
    if gifs.is_empty() {
        return;
    }
    let dir = crate::config::gif_cache_dir().unwrap_or_else(|| {
        let d = std::env::temp_dir().join("rackscreen-gifs");
        tracing::warn!("no home directory; caching GIFs in {}", d.display());
        d
    });
    tracing::info!("{} GIFs, cache {}", gifs.len(), dir.display());
    // under sudo the cache is the invoking user's, so the files are theirs
    let owner = crate::config::sudo_user().map(|u| (u.uid.as_raw(), u.gid.as_raw()));
    let cache = rackscreen_sources::gif::GifCache { dir, owner };
    runtime.spawn(rackscreen_sources::gif::run_gifs(gifs, cache, ctx.clone()));
}

/// Electricity Maps. It is independent of the cluster, so it runs whenever
/// the source is not the fake one.
fn spawn_energy_sources(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
    if cfg.electricity.enabled && !cfg.electricity.token.is_empty() {
        let ecfg = rackscreen_sources::electricity::ElectricityConfig {
            zone: cfg.electricity.zone.clone(),
            token: cfg.electricity.token.clone(),
            poll_secs: cfg.electricity.poll_secs,
        };
        runtime.spawn(rackscreen_sources::electricity::run_electricity(
            ecfg,
            ctx.clone(),
        ));
    } else if cfg.electricity.enabled {
        tracing::warn!("electricity enabled but no token set; electricity screens stay on no-data");
    }
}

/// The token file the Spotify source reads, when Spotify is on and has a
/// client ID. The source starts even before a login exists and picks one
/// up once the web UI writes it.
fn spotify_token_path(cfg: &Config) -> Option<std::path::PathBuf> {
    if !cfg.spotify.enabled {
        return None;
    }
    if cfg.spotify.client_id.trim().is_empty() {
        tracing::warn!("spotify enabled but no client id set; add one in the web UI");
        return None;
    }
    let path = crate::spotify::token_path();
    if path.is_none() {
        tracing::warn!("spotify: no home directory for the token file");
    }
    path
}

/// The printer source's settings, when the printer is set up. Cloud mode
/// starts before a login exists and picks one up once the web UI writes it.
fn bambu_config(cfg: &Config) -> Option<rackscreen_sources::bambu::BambuConfig> {
    use crate::config::BambuMode;
    use rackscreen_sources::bambu::BambuConfig;
    if !cfg.bambu.ready() {
        return None;
    }
    let b = &cfg.bambu;
    match b.mode {
        BambuMode::Lan => Some(BambuConfig::lan(
            &b.host,
            &b.serial,
            &b.access_code,
            crate::bambu::pin_path(),
        )),
        BambuMode::Cloud => match crate::bambu::token_path() {
            Some(path) => Some(BambuConfig::cloud(&b.serial, path)),
            None => {
                tracing::warn!("bambu: no home directory for the login's token file");
                None
            }
        },
    }
}

/// Sky and GitHub sources: public APIs and local maths, independent of the cluster.
fn spawn_external_sources(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
    if cfg.uses_role(Role::PortWatch) {
        runtime.spawn(rackscreen_sources::portwatch::run_portwatch(
            rackscreen_sources::portwatch::PortWatchConfig {
                poll_secs: cfg.portwatch.effective_poll_secs(),
            },
            ctx.clone(),
        ));
    }
    if cfg.ai_models.ready() {
        runtime.spawn(rackscreen_sources::ai_models::run_ai_models(
            rackscreen_sources::ai_models::AiModelsConfig {
                api_key: cfg.ai_models.api_key.trim().to_string(),
                poll_secs: cfg.ai_models.effective_poll_secs(),
            },
            ctx.clone(),
        ));
    } else if cfg.ai_models.enabled {
        tracing::warn!("ai_models enabled but no api_key set; ai-models screen stays on set-token");
    }
    if cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty() {
        runtime.spawn(rackscreen_sources::jellyfin::run_jellyfin(
            rackscreen_sources::jellyfin::JellyfinConfig {
                url: cfg.jellyfin.url.trim().to_string(),
                api_key: cfg.jellyfin.api_key.clone(),
                poll_secs: cfg.jellyfin.poll_secs,
            },
            ctx.clone(),
        ));
    } else if cfg.jellyfin.enabled {
        tracing::warn!("jellyfin enabled but no url set; the role says Check config");
    }
    if let Some(bambu) = bambu_config(cfg) {
        runtime.spawn(rackscreen_sources::bambu::run_bambu(bambu, ctx.clone()));
    } else if cfg.bambu.enabled {
        tracing::warn!("bambu enabled but not set up; the role says Check config");
    }
    let ha = cfg.used_ha();
    if cfg.homeassistant.ready() && !ha.is_empty() {
        runtime.spawn(rackscreen_sources::homeassistant::run_homeassistant(
            rackscreen_sources::homeassistant::HaConfig {
                url: cfg.homeassistant.url.trim().to_string(),
                token: cfg.homeassistant.token.trim().to_string(),
                poll_secs: cfg.homeassistant.poll_secs,
                entities: ha
                    .into_iter()
                    .map(|(index, e)| rackscreen_sources::homeassistant::HaQuery {
                        index,
                        entity: e.entity.trim().to_string(),
                        attribute: Some(e.attribute.trim().to_string()).filter(|a| !a.is_empty()),
                        unit: Some(e.unit.trim().to_string()).filter(|u| !u.is_empty()),
                    })
                    .collect(),
            },
            ctx.clone(),
        ));
    } else if cfg.homeassistant.enabled && !cfg.homeassistant.ready() {
        tracing::warn!(
            "homeassistant enabled but url or token missing; its roles say Check config"
        );
    }
    if let Some(token_path) = spotify_token_path(cfg) {
        runtime.spawn(rackscreen_sources::spotify::run_spotify(
            rackscreen_sources::spotify::SpotifyConfig {
                client_id: cfg.spotify.client_id.trim().to_string(),
                token_path,
            },
            ctx.clone(),
        ));
    }
    let location = cfg.location();
    let needs_location = cfg.weather.enabled || cfg.rain.enabled || cfg.iss.enabled;
    let Some((lat, lon)) = location else {
        if needs_location {
            tracing::warn!("weather/rain/iss enabled but no location set; sky screens show a pin");
        }
        if cfg.github.enabled {
            spawn_github(runtime, cfg, ctx);
        }
        return;
    };
    // sun and moon cost nothing and every sky role wants them
    runtime.spawn(rackscreen_sources::astro::run_astro(lat, lon, ctx.clone()));
    if cfg.weather.enabled {
        runtime.spawn(rackscreen_sources::open_meteo::run_weather(
            rackscreen_sources::open_meteo::WeatherConfig {
                lat,
                lon,
                poll_secs: cfg.weather.poll_secs,
            },
            ctx.clone(),
        ));
    }
    if cfg.rain.enabled {
        runtime.spawn(rackscreen_sources::buienradar::run_rain(
            rackscreen_sources::buienradar::RainConfig {
                lat,
                lon,
                poll_secs: cfg.rain.poll_secs,
            },
            ctx.clone(),
        ));
    }
    if cfg.iss.enabled {
        runtime.spawn(rackscreen_sources::iss::run_iss(
            rackscreen_sources::iss::IssConfig {
                lat,
                lon,
                min_elevation: cfg.iss.min_elevation,
                cache: crate::play::state_dir()
                    .map(|d| rackscreen_sources::iss::tle_cache_path_in(&d)),
            },
            ctx.clone(),
        ));
    }
    if cfg.github.enabled {
        spawn_github(runtime, cfg, ctx);
    }
}

fn spawn_github(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
    if cfg.github.token.is_empty() {
        tracing::warn!("github enabled but no token set; gh-activity stays on the key icon");
        return;
    }
    runtime.spawn(rackscreen_sources::github::run_github(
        rackscreen_sources::github::GithubConfig {
            token: cfg.github.token.clone(),
            poll_secs: cfg.github.poll_secs,
            ci_repos: cfg.github.ci_repos.clone(),
        },
        ctx.clone(),
    ));
}

fn spawn_k8s_sources(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: SourceCtx) {
    let kubeconfig = expand_home(&cfg.k8s.kubeconfig);
    let cfg2 = cfg.clone();
    runtime.spawn(async move {
        let client = match rackscreen_sources::k8s::make_client(&kubeconfig).await {
            Ok(c) => c,
            Err(e) => {
                tracing::error!("kubernetes client: {e:#}");
                return;
            }
        };
        tokio::spawn(rackscreen_sources::k8s::run_pod_watch(
            client.clone(),
            ctx.clone(),
        ));
        tokio::spawn(rackscreen_sources::k8s::run_node_watch(
            client.clone(),
            ctx.clone(),
        ));
        let prom = rackscreen_sources::prometheus::PromConfig {
            namespace: cfg2.prometheus.namespace.clone(),
            service: cfg2.prometheus.service.clone(),
            port: cfg2.prometheus.port,
            poll_secs: cfg2.prometheus.poll_secs,
            ignore_alerts: cfg2.prometheus.ignore_alerts.clone(),
        };
        tokio::spawn(rackscreen_sources::prometheus::run_prometheus(
            client.clone(),
            prom,
            ctx.clone(),
        ));
        if cfg2.argocd.enabled {
            tokio::spawn(rackscreen_sources::argocd::run_argocd(
                client.clone(),
                rackscreen_sources::argocd::ArgoConfig {
                    namespace: cfg2.argocd.namespace.clone(),
                },
                ctx.clone(),
            ));
        }
        if cfg2.qbittorrent.enabled {
            let q = rackscreen_sources::qbittorrent::QbitConfig {
                namespace: cfg2.qbittorrent.namespace.clone(),
                service: cfg2.qbittorrent.service.clone(),
                port: cfg2.qbittorrent.port,
                user: cfg2.qbittorrent.user.clone(),
                pass: cfg2.qbittorrent.pass.clone(),
                poll_secs: cfg2.qbittorrent.poll_secs,
            };
            tokio::spawn(rackscreen_sources::qbittorrent::run_qbittorrent(
                client.clone(),
                q,
                ctx.clone(),
            ));
        }
        if cfg2.media.keyed() {
            let app = |kind, a: &crate::config::ArrCfg| rackscreen_sources::arr::ArrApp {
                kind,
                service: a.service.clone(),
                port: a.port,
                api_key: a.api_key.trim().to_string(),
            };
            let apps: Vec<rackscreen_sources::arr::ArrApp> = [
                app(rackscreen_sources::arr::ArrKind::Radarr, &cfg2.media.radarr),
                app(rackscreen_sources::arr::ArrKind::Sonarr, &cfg2.media.sonarr),
                app(rackscreen_sources::arr::ArrKind::Lidarr, &cfg2.media.lidarr),
            ]
            .into_iter()
            .filter(|a| !a.api_key.is_empty())
            .collect();
            tokio::spawn(rackscreen_sources::arr::run_arr(
                client,
                rackscreen_sources::arr::ArrConfig {
                    namespace: cfg2.media.namespace.clone(),
                    apps,
                    poll_secs: 10,
                },
                ctx,
            ));
        } else if cfg2.media.enabled {
            tracing::warn!("media enabled but no arr api key set; the media card shows the qBittorrent torrent");
        }
    });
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
