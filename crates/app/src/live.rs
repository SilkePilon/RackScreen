//! The part of the config a running monitor can take over without stopping.
//! The render loop starts from a `LiveConfig` and later gets new ones, both
//! through the code here, so an edit and a fresh start end up the same.

use std::path::PathBuf;

use anyhow::{Context, Result};
use rackscreen_core::anim::Secs;
use rackscreen_core::model::{HaSlot, Model, Moves, NewYearPlan, Thresholds};
use rackscreen_core::night::parse_hhmm;
use rackscreen_core::screens::Entry;
use rackscreen_core::shows::schedule::ShowScheduler;
use rackscreen_core::shows::world::{gap_px, Layout};
use rackscreen_core::shows::ShowDef;
use rackscreen_core::transition::Transitions;

use crate::config::Config;
use crate::runloop::{music_ready, LinkCfg, NightWindow};

/// What it takes for an edited config to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ApplyKind {
    /// Nothing changed, or only `gif_search:`, which the web server reads
    /// from the file on every search.
    None,
    /// The running monitor takes it over.
    Live,
    /// The displays have to be opened again.
    Monitor,
    /// The `web:` block changed: the whole process starts again.
    Process,
}

impl ApplyKind {
    pub fn name(self) -> &'static str {
        match self {
            ApplyKind::None => "none",
            ApplyKind::Live => "live",
            ApplyKind::Monitor => "monitor",
            ApplyKind::Process => "process",
        }
    }
}

/// What the displays were opened with: the panels, their wiring and the frame rate.
fn hardware(c: &Config) -> impl PartialEq {
    let panels: Vec<_> = c
        .screens
        .iter()
        .map(|s| (s.spi, s.cs, s.dc, s.rst, s.rotate, s.hflip, s.hz))
        .collect();
    (panels, c.display.fps, c.display.spi_chunk)
}

/// Going from `old` to `new` needs the displays opened again.
pub fn needs_monitor_restart(old: &Config, new: &Config) -> bool {
    hardware(old) != hardware(new)
}

pub fn apply_kind(old: &Config, new: &Config) -> ApplyKind {
    let same_but_search = Config {
        gif_search: new.gif_search.clone(),
        ..old.clone()
    };
    if old.web != new.web {
        ApplyKind::Process
    } else if needs_monitor_restart(old, new) {
        ApplyKind::Monitor
    } else if same_but_search != *new {
        ApplyKind::Live
    } else {
        ApplyKind::None
    }
}

/// When shows play, and which.
#[derive(Clone, Debug)]
pub struct ShowPlan {
    pub enabled: bool,
    pub every_mins: u32,
    pub list: Vec<&'static ShowDef>,
    pub layout: Layout,
    /// Config index of each screen from the left.
    pub order: Vec<usize>,
}

/// One `gifs:` entry. The URL says which GIF it is; two entries never share one.
#[derive(Clone, Debug, PartialEq)]
pub struct LiveGif {
    pub name: String,
    pub url: String,
}

/// One `homeassistant.entities` entry.
#[derive(Clone, Debug, PartialEq)]
pub struct LiveEntity {
    pub name: String,
    /// Entity id, attribute and unit: what is asked for. An entry with the
    /// same query keeps its data under a new name or place.
    pub query: [String; 3],
    pub slot: HaSlot,
}

#[derive(Clone, Debug)]
pub struct LiveConfig {
    /// Each physical screen's cycle (roles and their dwells).
    pub entries: Vec<Vec<Entry>>,
    pub thresholds: Thresholds,
    pub night: NightWindow,
    /// 0..=1, applied while packing frames.
    pub brightness: f32,
    /// Only one screen may transition at a time: four at once stall the SPI bus.
    pub one_at_a_time: bool,
    /// The transition styles for role changes and shows.
    pub transitions: Transitions,
    pub shows: ShowPlan,
    /// Whether an Electricity Maps token is configured; without one the
    /// electricity screens show "no token" instead of "waiting for data".
    pub token_present: bool,
    /// `location.lat`/`lon` are set; without them the sky screens show a pin.
    pub location_present: bool,
    /// A GitHub token is configured; without one `gh-activity` shows a key.
    pub github_token_present: bool,
    /// An Artificial Analysis API key is configured; without one `ai-models` shows a key.
    pub ai_models_token_present: bool,
    /// Seconds each page of the `ai-models` screen stays up before rotating.
    pub ai_models_page_secs: Secs,
    /// An arr API key is configured: the media card never shows the torrent.
    pub arr_configured: bool,
    /// `jellyfin.url` is set; without it the role says "Check config".
    pub jellyfin_configured: bool,
    /// A Jellyfin URL (or the fake source); with a Spotify login (checked
    /// every few seconds in `spotify_token`) the music role is configured
    /// too, otherwise it says "Check config".
    pub music_configured: bool,
    /// The Spotify token file while Spotify is on with a client id.
    pub spotify_token: Option<PathBuf>,
    /// `bambu` is on with a host, serial and access code.
    pub printer_configured: bool,
    /// `homeassistant` is on with a URL and token.
    pub ha_configured: bool,
    /// The config's `gifs:`, so `Role::Gif(i)` can be named.
    pub gifs: Vec<LiveGif>,
    /// The config's `homeassistant.entities`, for `Role::Ha(i)`.
    pub entities: Vec<LiveEntity>,
    /// Which links the config turned on.
    pub links: LinkCfg,
    /// The countdown on the last day of the year.
    pub new_year: NewYearPlan,
}

impl LiveConfig {
    /// `fake`: the simulated source feeds every role, so everything counts
    /// as configured.
    pub fn from_config(cfg: &Config, fake: bool) -> Result<LiveConfig> {
        let electricity = cfg.electricity.enabled && !cfg.electricity.token.is_empty();
        let github = cfg.github.enabled && !cfg.github.token.is_empty();
        let jellyfin = cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty();
        let located = cfg.location().is_some();
        Ok(LiveConfig {
            entries: cfg
                .screens
                .iter()
                .map(|s| cfg.screen_entries(s))
                .collect::<Result<_>>()?,
            thresholds: Thresholds {
                hot_cpu: cfg.thresholds.hot_cpu,
                hot_mem: cfg.thresholds.hot_mem,
                hot_temp: cfg.thresholds.hot_temp,
            },
            night: NightWindow {
                enabled: cfg.night.enabled,
                start_min: parse_hhmm(&cfg.night.start).context("night.start")?,
                end_min: parse_hhmm(&cfg.night.end).context("night.end")?,
            },
            brightness: cfg.display.brightness,
            one_at_a_time: cfg.display.one_at_a_time,
            transitions: cfg.transitions.to_core()?,
            shows: ShowPlan {
                enabled: cfg.shows.enabled,
                every_mins: cfg.shows.every_mins,
                list: cfg.shows.defs(),
                layout: Layout {
                    panels: cfg.screens.len() as u32,
                    gap: gap_px(cfg.shows.gap_mm),
                },
                order: cfg.shows.screen_order(cfg.screens.len()),
            },
            token_present: fake || electricity,
            location_present: fake || located,
            github_token_present: fake || github,
            ai_models_token_present: fake || cfg.ai_models.ready(),
            ai_models_page_secs: cfg.ai_models.effective_page_secs(),
            arr_configured: fake || cfg.media.keyed(),
            jellyfin_configured: fake || jellyfin,
            music_configured: fake || jellyfin,
            spotify_token: (!fake
                && cfg.spotify.enabled
                && !cfg.spotify.client_id.trim().is_empty())
            .then(crate::spotify::token_path)
            .flatten(),
            printer_configured: fake || cfg.bambu.ready(),
            ha_configured: fake || cfg.homeassistant.ready(),
            gifs: cfg
                .gifs
                .iter()
                .map(|g| LiveGif {
                    name: g.name.clone(),
                    url: g.url.clone(),
                })
                .collect(),
            entities: cfg
                .homeassistant
                .entities
                .iter()
                .zip(cfg.ha_slots())
                .map(|(e, slot)| LiveEntity {
                    name: e.name.clone(),
                    query: [&e.entity, &e.attribute, &e.unit].map(|s| s.trim().to_string()),
                    slot,
                })
                .collect(),
            links: LinkCfg {
                k8s: !fake,
                qbit: cfg.qbittorrent.enabled,
                electricity,
                weather: cfg.weather.enabled && located,
                rain: cfg.rain.enabled && located,
                github,
                argocd: cfg.argocd.enabled,
                simulated: fake,
            },
            new_year: NewYearPlan {
                enabled: cfg.new_year.enabled,
                hours: cfg.new_year.hours,
                screen: cfg.new_year.screen,
            },
        })
    }

    fn slots(&self) -> Vec<HaSlot> {
        self.entities.iter().map(|e| e.slot.clone()).collect()
    }

    /// Set up a new model.
    pub fn start(&self, model: &mut Model) {
        model.set_screen_entries(self.entries.clone());
        model.set_ha_slots(self.slots());
        let s = &self.shows;
        model.set_shows(
            ShowScheduler::new(s.enabled, s.every_mins, s.list.clone()),
            s.layout,
            s.order.clone(),
        );
        self.settings(model);
    }

    /// Change a running model from `old` to this: what the panels show and
    /// the data behind it stay.
    pub fn update(&self, old: &LiveConfig, model: &mut Model, now: Secs) {
        let urls = |c: &LiveConfig| c.gifs.iter().map(|g| g.url.clone()).collect::<Vec<_>>();
        let queries = |c: &LiveConfig| {
            c.entities
                .iter()
                .map(|e| e.query.clone())
                .collect::<Vec<_>>()
        };
        model.renumber(
            &Moves::between(&urls(old), &urls(self)),
            &Moves::between(&queries(old), &queries(self)),
            self.slots(),
        );
        model.update_screen_entries(self.entries.clone(), now);
        let s = &self.shows;
        model.configure_shows(
            s.enabled,
            s.every_mins,
            s.list.clone(),
            s.layout,
            s.order.clone(),
            now,
        );
        self.settings(model);
    }

    /// The settings that are set the same way at the start and later. Every
    /// field is named, so a new one cannot be left out by accident.
    fn settings(&self, model: &mut Model) {
        let LiveConfig {
            // `start` and `update` differ in these
            entries: _,
            shows: _,
            // the render loop reads these itself
            night: _,
            brightness: _,
            gifs: _,
            entities: _,
            links: _,
            thresholds,
            one_at_a_time,
            transitions,
            token_present,
            location_present,
            github_token_present,
            ai_models_token_present,
            ai_models_page_secs,
            arr_configured,
            jellyfin_configured,
            music_configured,
            spotify_token,
            printer_configured,
            ha_configured,
            new_year,
        } = self;
        model.set_new_year(*new_year);
        model.set_thresholds(*thresholds);
        model.set_one_at_a_time(*one_at_a_time);
        model.set_transitions(*transitions);
        model.set_token_present(*token_present);
        model.set_location_present(*location_present);
        model.set_github_token_present(*github_token_present);
        model.set_ai_models_token_present(*ai_models_token_present);
        model.set_ai_models_page_secs(*ai_models_page_secs);
        model.set_arr_configured(*arr_configured);
        model.set_jellyfin_configured(*jellyfin_configured);
        model.set_music_configured(music_ready(*music_configured, spotify_token.as_deref()));
        model.set_printer_configured(*printer_configured);
        model.set_ha_configured(*ha_configured);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{GifCfg, HaEntityCfg};
    use crate::sources::{wanted, Spec};
    use rackscreen_core::event::Event;
    use rackscreen_core::theme::Role;

    /// Everything a config sets on a model.
    fn settings(m: &Model, now: Secs) -> String {
        let loops: Vec<_> = (0..m.screen_count())
            .map(|i| m.screen(i).unwrap().entries().to_vec())
            .collect();
        let slots: Vec<_> = (0..8).map(|i| m.ha(i).map(|h| h.slot.clone())).collect();
        format!(
            "{loops:?} {slots:?} {:?} {:?} {:?} {:?}",
            m.thresholds(),
            m.transitions(),
            m.next_show_in(now),
            (
                m.token_present(),
                m.location_present(),
                m.github_token_present(),
                m.ai_models_token_present(),
                m.ai_models_page_secs(),
                m.arr_configured(),
                m.jellyfin_configured(),
                m.music_configured(),
                m.printer_configured(),
                m.ha_configured(),
            )
        )
    }

    fn edited() -> Config {
        let mut c = Config::default();
        c.screens[0].roles = vec!["mem".into(), "gif:cat".into()];
        c.screens[1].cycle_secs = 40;
        c.thresholds.hot_cpu = 55.0;
        c.transitions.style = "slide".into();
        c.shows.every_mins = 7;
        c.electricity.enabled = true;
        c.electricity.token = "t".into();
        c.location.lat = Some(52.0);
        c.location.lon = Some(5.0);
        c.github.enabled = true;
        c.github.token = "t".into();
        c.ai_models.enabled = true;
        c.ai_models.api_key = "k".into();
        c.ai_models.page_secs = 20.0;
        c.media.enabled = true;
        c.media.radarr.api_key = "k".into();
        c.jellyfin.enabled = true;
        c.jellyfin.url = "http://jf".into();
        c.homeassistant.enabled = true;
        c.homeassistant.url = "http://ha".into();
        c.homeassistant.token = "t".into();
        c.homeassistant.entities.push(HaEntityCfg {
            name: "desk".into(),
            entity: "sensor.desk".into(),
            label: "Desk".into(),
            ..Default::default()
        });
        c.gifs.push(GifCfg {
            name: "cat".into(),
            url: "https://i.giphy.com/cat.gif".into(),
        });
        c
    }

    /// The links once every source of `to` answered; with `from` its sources
    /// ran before, and those `to` changes or drops were let go of.
    fn links_after(from: Option<&Config>, to: &Config) -> rackscreen_core::links::Links {
        let mut m = Model::new(Thresholds::default());
        let answer = |m: &mut Model, specs: &[Spec]| {
            for link in specs.iter().filter_map(|s| s.id().link()) {
                m.apply(Event::link_up(link), 0.0);
            }
        };
        let new = wanted(to, false, &[]);
        if let Some(from) = from {
            let old = wanted(from, false, &[]);
            answer(&mut m, &old);
            let gone: Vec<_> = old.iter().filter(|s| !new.contains(s)).collect();
            m.forget(&gone.iter().map(|s| s.id()).collect::<Vec<_>>());
        }
        answer(&mut m, &new);
        m.links().clone()
    }

    #[test]
    fn an_applied_config_equals_a_fresh_start() {
        let from = LiveConfig::from_config(&Config::default(), false).unwrap();
        let to = LiveConfig::from_config(&edited(), false).unwrap();
        for (a, b) in [(&from, &to), (&to, &from)] {
            let mut applied = Model::new(Thresholds::default());
            a.start(&mut applied);
            b.update(a, &mut applied, 0.0);
            let mut fresh = Model::new(Thresholds::default());
            b.start(&mut fresh);
            assert_eq!(settings(&applied, 0.0), settings(&fresh, 0.0));
        }
        let (from_cfg, to_cfg) = (Config::default(), edited());
        for (a, b) in [(&from_cfg, &to_cfg), (&to_cfg, &from_cfg)] {
            assert_eq!(links_after(Some(a), b), links_after(None, b));
        }
        let mut m = Model::new(Thresholds::default());
        from.start(&mut m);
        let before = settings(&m, 0.0);
        to.start(&mut m);
        assert_ne!(settings(&m, 0.0), before, "the test sees the settings");
    }

    #[test]
    fn deleting_a_gif_does_not_change_the_picture() {
        let mut old = edited();
        old.gifs.insert(
            0,
            GifCfg {
                name: "dog".into(),
                url: "https://i.giphy.com/dog.gif".into(),
            },
        );
        let a = LiveConfig::from_config(&old, false).unwrap();
        let b = LiveConfig::from_config(&edited(), false).unwrap();
        let mut m = Model::new(Thresholds::default());
        a.start(&mut m);
        assert!(m.jump_to(0, Role::Gif(1), 1.0));
        b.update(&a, &mut m, 3.0);
        assert_eq!(m.current_role(0), Role::Gif(0));
        assert_eq!(m.screen(0).unwrap().elapsed(3.0), 2.0);
        m.tick(3.0);
        assert!(!m.screen(0).unwrap().transitioning());
    }

    #[test]
    fn apply_kind_follows_what_changed() {
        use ApplyKind::*;
        type Edit = fn(&mut Config);
        let kind = |edit: Edit| {
            let mut new = Config::default();
            edit(&mut new);
            apply_kind(&Config::default(), &new)
        };
        let cases: [(Edit, ApplyKind); 24] = [
            (|_| {}, None),
            (|c| c.gif_search.giphy_key = "k".into(), None),
            (|c| c.web.port = 1, Process),
            (|c| c.web.password = "x".into(), Process),
            (
                |c| {
                    c.web.port = 1;
                    c.display.fps = 30;
                },
                Process,
            ),
            (|c| drop(c.screens.pop()), Monitor),
            (|c| c.screens[0].spi = 9, Monitor),
            (|c| c.screens[0].cs = 9, Monitor),
            (|c| c.screens[0].dc = 99, Monitor),
            (|c| c.screens[0].rst = 99, Monitor),
            (|c| c.screens[0].rotate = 180, Monitor),
            (|c| c.screens[0].hflip = true, Monitor),
            (|c| c.screens[0].hz = 1, Monitor),
            (|c| c.display.fps = 30, Monitor),
            (|c| c.display.spi_chunk = 1, Monitor),
            (|c| c.screens[0].roles = vec!["moon".into()], Live),
            (|c| c.screens[0].cycle_secs = 99, Live),
            (|c| c.display.brightness = 0.3, Live),
            (|c| c.night.enabled = !c.night.enabled, Live),
            (|c| c.thresholds.hot_cpu = 1.0, Live),
            (|c| c.shows.every_mins = 99, Live),
            (|c| c.github.token = "t".into(), Live),
            (|c| c.k8s.kubeconfig = "/x".into(), Live),
            (|c| c.power.nut.ups = "other".into(), Live),
        ];
        for (i, (edit, want)) in cases.into_iter().enumerate() {
            assert_eq!(kind(edit), want, "case {i}");
        }
    }

    #[test]
    fn a_fake_source_configures_everything() {
        let c = LiveConfig::from_config(&Config::default(), true).unwrap();
        assert!(c.token_present && c.printer_configured && c.links.simulated);
        assert!(!c.links.k8s && c.spotify_token.is_none());
        let mut bad = Config::default();
        bad.night.start = "25:99".into();
        assert!(LiveConfig::from_config(&bad, false).is_err());
    }
}
