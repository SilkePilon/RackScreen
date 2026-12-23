//! The part of the config a running monitor can take over without stopping.
//! The render loop starts from a `LiveConfig` and later gets new ones, both
//! through the code here, so an edit and a fresh start end up the same.

use std::path::PathBuf;

use anyhow::{Context, Result};
use rackscreen_core::anim::Secs;
use rackscreen_core::model::{HaSlot, Model, Moves, Thresholds};
use rackscreen_core::night::parse_hhmm;
use rackscreen_core::screens::Entry;
use rackscreen_core::shows::schedule::ShowScheduler;
use rackscreen_core::shows::world::{gap_px, Layout};
use rackscreen_core::shows::ShowDef;
use rackscreen_core::transition::Transitions;

use crate::config::Config;
use crate::runloop::{music_ready, LinkCfg, NightWindow};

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
        } = self;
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
    fn a_fake_source_configures_everything() {
        let c = LiveConfig::from_config(&Config::default(), true).unwrap();
        assert!(c.token_present && c.printer_configured && c.links.simulated);
        assert!(!c.links.k8s && c.spotify_token.is_none());
        let mut bad = Config::default();
        bad.night.start = "25:99".into();
        assert!(LiveConfig::from_config(&bad, false).is_err());
    }
}
