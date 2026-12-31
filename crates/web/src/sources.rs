//! `/api/sources`: where the widgets get their data, whether that works, and
//! what to do when it does not.

use std::sync::Arc;
use std::time::Instant;

use axum::extract::State;
use axum::Json;
use rackscreen_app::config::{ArgocdCfg, BambuMode, Config, K8sCfg, QbitCfg};
use rackscreen_app::hub::{LinkInfo, StatusSnapshot};
use rackscreen_core::event::LinkTarget;
use rackscreen_core::links::{sentence, Fault};
use rackscreen_core::power::Mode;
use rackscreen_core::theme::Role;
use serde::Serialize;

use crate::{ApiError, ApiResult, AppState};

#[derive(Serialize)]
pub struct SourceList {
    pub sources: Vec<SourceInfo>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SourceInfo {
    pub id: &'static str,
    pub name: &'static str,
    /// `connected`, `waiting` (set up, no answer yet), `attention` (it fails
    /// or a setting is missing) or `off` (not set up).
    pub state: &'static str,
    pub detail: String,
    /// Seconds since the last good answer.
    pub age_secs: Option<u64>,
    pub problem: Option<String>,
    pub fix: Option<String>,
    /// The config path that fixes it, dotted.
    pub field: Option<&'static str>,
    /// Its widgets, by their name in the config.
    pub widgets: Vec<String>,
}

struct Source {
    id: &'static str,
    name: &'static str,
    /// The links it is made of, the most telling one first.
    links: &'static [LinkTarget],
}

const SOURCES: [Source; 14] = [
    Source {
        id: "kubernetes",
        name: "Kubernetes",
        links: &[
            LinkTarget::K8sApi,
            LinkTarget::Prometheus,
            LinkTarget::ArgoCd,
        ],
    },
    Source {
        id: "ups",
        name: "UPS",
        links: &[LinkTarget::Ups],
    },
    Source {
        id: "electricity",
        name: "Electricity Maps",
        links: &[LinkTarget::Electricity],
    },
    Source {
        id: "weather",
        name: "Weather and sky",
        links: &[LinkTarget::Weather, LinkTarget::Rain, LinkTarget::Iss],
    },
    Source {
        id: "sen",
        name: "Sen",
        links: &[LinkTarget::Sen],
    },
    Source {
        id: "downloads",
        name: "Downloads",
        links: &[LinkTarget::QBittorrent, LinkTarget::Arr],
    },
    Source {
        id: "jellyfin",
        name: "Jellyfin",
        links: &[LinkTarget::Jellyfin],
    },
    Source {
        id: "spotify",
        name: "Spotify",
        links: &[LinkTarget::Spotify],
    },
    Source {
        id: "bambu",
        name: "Bambu Lab",
        links: &[LinkTarget::Bambu],
    },
    Source {
        id: "homeassistant",
        name: "Home Assistant",
        links: &[LinkTarget::HomeAssistant],
    },
    Source {
        id: "github",
        name: "GitHub",
        links: &[LinkTarget::Github],
    },
    Source {
        id: "ai-models",
        name: "Artificial Analysis",
        links: &[LinkTarget::AiModels],
    },
    Source {
        id: "portwatch",
        name: "PortWatch",
        links: &[LinkTarget::PortWatch],
    },
    Source {
        id: "gif-search",
        name: "GIF search",
        links: &[],
    },
];

/// The source a role belongs to. The music role takes Jellyfin's music too,
/// but every role has one source: Spotify.
pub fn source_of(role: Role) -> &'static str {
    match role {
        Role::Cpu
        | Role::Mem
        | Role::Pods
        | Role::Health
        | Role::Thermal
        | Role::Storage
        | Role::Net
        | Role::Deploys
        | Role::Traffic
        | Role::Restarts
        | Role::Uptime
        | Role::Fans
        | Role::Load => "kubernetes",
        Role::Ups | Role::Mains | Role::Watts => "ups",
        Role::PowerMix | Role::Renewable => "electricity",
        Role::Weather
        | Role::Wind
        | Role::Aqi
        | Role::Rain
        | Role::Sun
        | Role::Moon
        | Role::Iss => "weather",
        Role::Sen => "sen",
        Role::Media => "downloads",
        Role::Jellyfin => "jellyfin",
        Role::Music => "spotify",
        Role::Printer => "bambu",
        Role::Ha(_) => "homeassistant",
        Role::GhActivity | Role::Ci => "github",
        Role::AiModels => "ai-models",
        Role::PortWatch => "portwatch",
        Role::Gif(_) => "gif-search",
        // never in the list of widgets
        Role::NewYear => "",
    }
}

/// What the config says about a source.
#[derive(Debug, PartialEq)]
enum Setup {
    Off,
    /// Switched on, but a setting is missing.
    Missing {
        problem: &'static str,
        fix: &'static str,
        field: &'static str,
    },
    Ready,
}

/// The first empty setting, else `Ready`.
fn complete(checks: &[(bool, &'static str, &'static str, &'static str)]) -> Setup {
    checks
        .iter()
        .find(|(ok, ..)| !ok)
        .map_or(Setup::Ready, |&(_, problem, fix, field)| Setup::Missing {
            problem,
            fix,
            field,
        })
}

fn filled(s: &str) -> bool {
    !s.trim().is_empty()
}

fn setup(id: &str, cfg: &Config, status: &StatusSnapshot) -> Setup {
    const LOCATION: (&str, &str) = ("Set the location of your rack.", "location.lat");
    match id {
        "kubernetes" => complete(&[(
            filled(&cfg.k8s.kubeconfig),
            "There is no kubeconfig.",
            "Fill in the path of the kubeconfig.",
            "k8s.kubeconfig",
        )]),
        "ups" => {
            let seen = status
                .link_table
                .iter()
                .any(|l| l.target == LinkTarget::Ups);
            if seen || status.ups_from_prometheus || cfg.power.mode == Mode::Armed {
                Setup::Ready
            } else {
                Setup::Off
            }
        }
        "electricity" if cfg.electricity.enabled => complete(&[
            (
                filled(&cfg.electricity.token),
                "The Electricity Maps token is missing.",
                "Paste your token.",
                "electricity.token",
            ),
            (
                filled(&cfg.electricity.zone),
                "The electricity zone is missing.",
                "Fill in your zone, for example NL.",
                "electricity.zone",
            ),
        ]),
        // the sun and the moon need no more than the location
        "weather" => {
            let on = cfg.weather.enabled || cfg.rain.enabled || cfg.iss.enabled;
            match cfg.location() {
                Some(_) => Setup::Ready,
                None if on => Setup::Missing {
                    problem: "The location is missing.",
                    fix: LOCATION.0,
                    field: LOCATION.1,
                },
                None => Setup::Off,
            }
        }
        // the stream plays without them, but would not know its night
        "sen" => {
            let setup = complete(&[
                (
                    cfg.location().is_some(),
                    "Without a location, Sen cannot tell when the ISS is in daylight.",
                    LOCATION.0,
                    LOCATION.1,
                ),
                (
                    cfg.iss.enabled,
                    "Without the ISS, Sen cannot tell when it is in daylight.",
                    "Switch the ISS on.",
                    "iss.enabled",
                ),
            ]);
            if setup != Setup::Ready && !cfg.uses_role(Role::Sen) {
                Setup::Off
            } else {
                setup
            }
        }
        // qBittorrent is on until someone switches it off, so on its own it
        // does not say that downloads are set up
        "downloads"
            if cfg.media.enabled
                && !cfg.media.keyed()
                && (!cfg.qbittorrent.enabled || cfg.qbittorrent == QbitCfg::default()) =>
        {
            complete(&[(
                false,
                "There is no API key for Radarr, Sonarr or Lidarr.",
                "Paste the API key of at least one of them.",
                "media.radarr.api_key",
            )])
        }
        "downloads" if cfg.qbittorrent.enabled || cfg.media.keyed() => Setup::Ready,
        "jellyfin" if cfg.jellyfin.enabled => complete(&[
            (
                filled(&cfg.jellyfin.url),
                "The address of Jellyfin is missing.",
                "Fill in the address, for example http://192.168.1.10:8096.",
                "jellyfin.url",
            ),
            (
                filled(&cfg.jellyfin.api_key),
                "The Jellyfin API key is missing.",
                "Make a key in the Jellyfin dashboard and paste it.",
                "jellyfin.api_key",
            ),
        ]),
        "spotify" if cfg.spotify.enabled => complete(&[(
            filled(&cfg.spotify.client_id),
            "The Spotify client ID is missing.",
            "Paste the client ID of your Spotify app.",
            "spotify.client_id",
        )]),
        "bambu" if cfg.bambu.enabled => {
            let lan = cfg.bambu.mode == BambuMode::Lan;
            complete(&[
                (
                    !lan || filled(&cfg.bambu.host),
                    "The address of the printer is missing.",
                    "Fill in the IP address from the printer's screen.",
                    "bambu.host",
                ),
                (
                    filled(&cfg.bambu.serial),
                    "The serial number of the printer is missing.",
                    "Fill in the serial number from the printer's screen.",
                    "bambu.serial",
                ),
                (
                    !lan || filled(&cfg.bambu.access_code),
                    "The access code of the printer is missing.",
                    "Fill in the access code from the printer's screen.",
                    "bambu.access_code",
                ),
            ])
        }
        "homeassistant" if cfg.homeassistant.enabled => complete(&[
            (
                filled(&cfg.homeassistant.url),
                "The address of Home Assistant is missing.",
                "Fill in the address, for example http://homeassistant.local:8123.",
                "homeassistant.url",
            ),
            (
                filled(&cfg.homeassistant.token),
                "The Home Assistant token is missing.",
                "Make a long-lived access token in your profile and paste it.",
                "homeassistant.token",
            ),
        ]),
        "github" if cfg.github.enabled => complete(&[(
            filled(&cfg.github.token),
            "The GitHub token is missing.",
            "Make a token on GitHub and paste it.",
            "github.token",
        )]),
        "ai-models" if cfg.ai_models.enabled => complete(&[(
            filled(&cfg.ai_models.api_key),
            "The Artificial Analysis key is missing.",
            "Paste your API key.",
            "ai_models.api_key",
        )]),
        "portwatch" => Setup::Ready,
        // the search of Tenor closed in June 2026, so its key gives nothing
        "gif-search" if filled(&cfg.gif_search.giphy_key) => Setup::Ready,
        _ => Setup::Off,
    }
}

/// A link that is down only because the defaults look for something this
/// cluster, or this Pi, does not have. Nobody asked for it, so it is no
/// trouble.
fn never_set_up(l: &LinkInfo, cfg: &Config) -> bool {
    let absent = !l.up
        && l.good_at.is_none()
        && l.reason
            .as_ref()
            .is_some_and(|r| r.fault() == Fault::NotFound);
    absent
        && match l.target {
            LinkTarget::K8sApi => cfg.k8s == K8sCfg::default(),
            LinkTarget::ArgoCd => cfg.argocd == ArgocdCfg::default(),
            LinkTarget::QBittorrent => cfg.qbittorrent == QbitCfg::default(),
            _ => false,
        }
}

/// What to do about a link that is down, and the setting to look at.
fn fix(l: &LinkInfo, cfg: &Config) -> (&'static str, Option<&'static str>) {
    use Fault::*;
    use LinkTarget::*;
    let fault = l.reason.as_ref().map_or(Other, |r| r.fault());
    let text = l.reason.as_ref().map_or("", |r| r.text());
    let wait = match fault {
        Unreachable => "Check the internet connection. RackScreen tries again by itself.",
        _ => "RackScreen tries again by itself.",
    };
    match (l.target, fault) {
        (K8sApi, NotFound) => (
            "Put the kubeconfig there, or change the path.",
            Some("k8s.kubeconfig"),
        ),
        (K8sApi, Unreachable) => (
            "Check that the cluster is on and in the same network.",
            Some("k8s.kubeconfig"),
        ),
        (K8sApi, _) => (
            "Check that the kubeconfig is still valid.",
            Some("k8s.kubeconfig"),
        ),
        (Prometheus, NotFound) => (
            "Check the namespace, the service and the port of Prometheus.",
            Some("prometheus.service"),
        ),
        (Prometheus, _) => (
            "Check that Prometheus runs in the cluster.",
            Some("prometheus.service"),
        ),
        (ArgoCd, NotFound) => (
            "Switch Argo CD off if the cluster does not have it.",
            Some("argocd.enabled"),
        ),
        (ArgoCd, _) => (
            "Check that Argo CD runs and the kubeconfig may read its applications.",
            Some("argocd.namespace"),
        ),
        (QBittorrent, Denied) => (
            "Check the user name and the password.",
            Some("qbittorrent.pass"),
        ),
        (QBittorrent, NotFound) => (
            "Check the namespace and the service, or switch qBittorrent off.",
            Some("qbittorrent.service"),
        ),
        (QBittorrent, _) => (
            "Check that qBittorrent runs in the cluster.",
            Some("qbittorrent.service"),
        ),
        (Arr, _) => {
            let text = text.to_lowercase();
            let (key, service) = if text.contains("sonarr") {
                ("media.sonarr.api_key", "media.sonarr.service")
            } else if text.contains("lidarr") {
                ("media.lidarr.api_key", "media.lidarr.service")
            } else {
                ("media.radarr.api_key", "media.radarr.service")
            };
            match fault {
                Denied => ("Check the API key.", Some(key)),
                _ => (
                    "Check the namespace and the service, and that the app runs.",
                    Some(service),
                ),
            }
        }
        (Ups, _) => (
            "Check that NUT runs and that the USB cable of the UPS is plugged in.",
            Some("power.nut.host"),
        ),
        (Electricity, Denied) => ("Check the token.", Some("electricity.token")),
        (Electricity, NotFound) => ("Check the zone.", Some("electricity.zone")),
        (Jellyfin, Denied) => ("Check the API key.", Some("jellyfin.api_key")),
        (Jellyfin, _) => (
            "Check that Jellyfin is on and the address is right.",
            Some("jellyfin.url"),
        ),
        (Spotify, Denied) => ("Log in to Spotify again.", None),
        (Bambu, _) if cfg.bambu.mode == BambuMode::Cloud => match fault {
            Denied => ("Log in to Bambu Lab again.", None),
            _ => ("Check that the printer is on and online.", None),
        },
        (Bambu, Denied) => (
            "Check the access code on the printer's screen.",
            Some("bambu.access_code"),
        ),
        (Bambu, Other) => ("Look in the log for what to do.", None),
        (Bambu, _) => (
            "Check that the printer is on and in the same network.",
            Some("bambu.host"),
        ),
        (HomeAssistant, Denied) => (
            "Make a new long-lived access token in your profile and paste it.",
            Some("homeassistant.token"),
        ),
        (HomeAssistant, NotFound) => (
            "Check the entity ID, or remove the entity.",
            Some("homeassistant.entities"),
        ),
        (HomeAssistant, _) => (
            "Check that Home Assistant is on and the address is right.",
            Some("homeassistant.url"),
        ),
        (Github, Denied) => (
            "Check that the token is valid and not expired.",
            Some("github.token"),
        ),
        (AiModels, Denied) => ("Check the API key.", Some("ai_models.api_key")),
        (Electricity | Weather | Rain | Iss | Sen | Spotify | Github | AiModels | PortWatch, _) => {
            (wait, None)
        }
    }
}

/// `12 s`, `4 min`, `3 h`, `2 days`.
fn span(secs: u64) -> String {
    match secs {
        0..=59 => format!("{secs} s"),
        60..=3599 => format!("{} min", secs / 60),
        3600..=172_799 => format!("{} h", secs / 3600),
        _ => format!("{} days", secs / 86_400),
    }
}

/// What a source that works has to tell.
fn good_detail(id: &str, status: &StatusSnapshot, age: Option<u64>) -> String {
    let tile = |key| status.tiles.iter().find(|t| t.key == key);
    let told = match id {
        "kubernetes" => tile("nodes").map(|t| format!("{} nodes ready", t.value)),
        "ups" => tile("ups").map(|t| format!("Battery at {}{}", t.value, t.unit)),
        "weather" => tile("weather").map(|t| format!("{} {} outside", t.value, t.unit)),
        _ => None,
    };
    told.or_else(|| age.map(|a| format!("Last answer {} ago", span(a))))
        .unwrap_or_else(|| "Connected".into())
}

/// Every source, in a fixed order, from the config and what the render loop
/// last published.
pub fn source_list(cfg: &Config, status: &StatusSnapshot, now: Instant) -> Vec<SourceInfo> {
    let mut list: Vec<SourceInfo> = SOURCES
        .iter()
        .map(|s| SourceInfo {
            widgets: cfg
                .pickable_roles()
                .into_iter()
                .filter(|r| source_of(*r) == s.id)
                .map(|r| cfg.role_name(r))
                .collect(),
            ..source_info(s, cfg, status, now)
        })
        .collect();
    // everything about downloads goes through the cluster
    let cluster = list[0].state;
    if let Some(d) = list
        .iter_mut()
        .find(|s| s.id == "downloads" && s.state == "waiting")
    {
        match cluster {
            "off" => (d.state, d.detail) = ("off", "Not set up".into()),
            "connected" => {}
            _ => d.detail = "Waits for Kubernetes".into(),
        }
    }
    list
}

fn source_info(s: &Source, cfg: &Config, status: &StatusSnapshot, now: Instant) -> SourceInfo {
    let info = SourceInfo {
        id: s.id,
        name: s.name,
        state: "off",
        detail: "Not set up".into(),
        age_secs: None,
        problem: None,
        fix: None,
        field: None,
        widgets: Vec::new(),
    };
    match setup(s.id, cfg, status) {
        Setup::Off => return info,
        Setup::Missing {
            problem,
            fix,
            field,
        } => {
            return SourceInfo {
                state: "attention",
                detail: "Not complete".into(),
                problem: Some(problem.into()),
                fix: Some(fix.into()),
                field: Some(field),
                ..info
            }
        }
        Setup::Ready => {}
    }
    let age = |l: &LinkInfo| {
        l.good_at
            .map(|t| now.saturating_duration_since(t).as_secs())
    };
    let heard: Vec<&LinkInfo> = s
        .links
        .iter()
        .filter_map(|t| status.link_table.iter().find(|l| l.target == *t))
        .collect();
    let links: Vec<&LinkInfo> = heard
        .iter()
        .copied()
        .filter(|l| !never_set_up(l, cfg))
        .collect();
    if links.is_empty() && !heard.is_empty() {
        return info;
    }
    if let Some(l) = links.iter().find(|l| !l.up) {
        let (fix, field) = fix(l, cfg);
        let age = age(l);
        return SourceInfo {
            state: "attention",
            detail: age.map_or("No answer yet".into(), |a| {
                format!("Last answer {} ago", span(a))
            }),
            age_secs: age,
            problem: Some(match &l.reason {
                // it is clean already; this is the last door
                Some(r) => sentence(r.text()),
                None => format!("{} does not answer.", s.name),
            }),
            fix: Some(fix.into()),
            field,
            ..info
        };
    }
    let from_prometheus = s.id == "ups" && status.ups_from_prometheus;
    let astro_only =
        s.id == "weather" && !(cfg.weather.enabled || cfg.rain.enabled || cfg.iss.enabled);
    if links.is_empty() && !(from_prometheus || astro_only || s.id == "gif-search") {
        let on_demand = match s.id {
            // it runs only while its turn is near, by day
            "sen" => true,
            "portwatch" | "homeassistant" => !on_a_screen(s.id, cfg),
            _ => false,
        };
        return SourceInfo {
            state: "waiting",
            detail: if s.id == "homeassistant" && cfg.homeassistant.entities.is_empty() {
                "Add an entity to show it".into()
            } else if on_demand {
                "Starts when a screen shows it".into()
            } else {
                "Waits for the first answer".into()
            },
            ..info
        };
    }
    let age = links.iter().filter_map(|l| age(l)).min();
    SourceInfo {
        state: "connected",
        detail: if astro_only {
            "Sun and moon only".into()
        } else {
            good_detail(s.id, status, age)
        },
        age_secs: age,
        ..info
    }
}

fn on_a_screen(id: &str, cfg: &Config) -> bool {
    cfg.pickable_roles()
        .into_iter()
        .any(|r| source_of(r) == id && cfg.uses_role(r))
}

pub async fn sources(State(state): State<Arc<AppState>>) -> ApiResult<SourceList> {
    let cfg = Config::load_or_default(&state.hub.config_path)
        .map_err(|e| ApiError::internal(format!("{e:#}")))?;
    Ok(Json(SourceList {
        sources: source_list(&cfg, &state.hub.status(), Instant::now()),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_app::config::{GifCfg, HaEntityCfg};
    use rackscreen_core::links::Reason;
    use std::time::Duration;

    /// A process old enough for links from hours ago.
    fn now() -> Instant {
        Instant::now() + Duration::from_secs(100_000)
    }

    fn up(target: LinkTarget, now: Instant, age: u64) -> LinkInfo {
        LinkInfo {
            target,
            up: true,
            reason: None,
            good_at: Some(now - Duration::from_secs(age)),
        }
    }

    fn down(target: LinkTarget, fault: Fault, text: &str) -> LinkInfo {
        LinkInfo {
            target,
            up: false,
            reason: Some(Reason::new(fault, text)),
            good_at: None,
        }
    }

    fn with(link_table: Vec<LinkInfo>) -> StatusSnapshot {
        StatusSnapshot {
            link_table,
            ..Default::default()
        }
    }

    fn one(id: &str, cfg: &Config, status: &StatusSnapshot, now: Instant) -> SourceInfo {
        source_list(cfg, status, now)
            .into_iter()
            .find(|s| s.id == id)
            .unwrap()
    }

    fn printer() -> Config {
        let mut c = Config::default();
        c.bambu.enabled = true;
        c.bambu.host = "192.168.1.50".into();
        c.bambu.serial = "01S00".into();
        c.bambu.access_code = "s3cret".into();
        c
    }

    #[test]
    fn every_role_has_one_source_and_every_source_a_place() {
        let mut cfg = Config::default();
        cfg.gifs.push(GifCfg {
            name: "cat".into(),
            url: "https://i.giphy.com/cat.gif".into(),
        });
        cfg.homeassistant.entities.push(HaEntityCfg {
            name: "desk".into(),
            entity: "sensor.desk".into(),
            ..Default::default()
        });
        let list = source_list(&cfg, &StatusSnapshot::default(), now());
        let ids: Vec<_> = list.iter().map(|s| s.id).collect();
        assert_eq!(
            ids,
            [
                "kubernetes",
                "ups",
                "electricity",
                "weather",
                "sen",
                "downloads",
                "jellyfin",
                "spotify",
                "bambu",
                "homeassistant",
                "github",
                "ai-models",
                "portwatch",
                "gif-search"
            ]
        );
        for role in cfg.pickable_roles() {
            let name = cfg.role_name(role);
            let n = list.iter().filter(|s| s.widgets.contains(&name)).count();
            assert_eq!(n, 1, "{name}");
        }
        assert_eq!(list[13].widgets, ["gif:cat"]);
        assert_eq!(list[9].widgets, ["ha:desk"]);
        for t in LinkTarget::ALL {
            let n = SOURCES.iter().filter(|s| s.links.contains(&t)).count();
            assert_eq!(n, 1, "{t:?}");
        }
    }

    #[test]
    fn a_source_goes_through_its_states() {
        let now = now();
        let none = StatusSnapshot::default();
        let s = one("bambu", &Config::default(), &none, now);
        assert_eq!((s.state, s.detail.as_str()), ("off", "Not set up"));

        let mut cfg = printer();
        cfg.bambu.access_code = " ".into();
        let s = one("bambu", &cfg, &none, now);
        assert_eq!((s.state, s.field), ("attention", Some("bambu.access_code")));
        assert!(s.problem.is_some() && s.fix.is_some());

        let cfg = printer();
        let s = one("bambu", &cfg, &none, now);
        assert_eq!((s.state, s.age_secs, s.problem), ("waiting", None, None));

        let s = one(
            "bambu",
            &cfg,
            &with(vec![up(LinkTarget::Bambu, now, 12)]),
            now,
        );
        assert_eq!((s.state, s.age_secs), ("connected", Some(12)));
        assert_eq!(s.detail, "Last answer 12 s ago");

        let mut l = down(
            LinkTarget::Bambu,
            Fault::Unreachable,
            "The printer does not answer at 192.168.1.50",
        );
        l.good_at = Some(now - Duration::from_secs(250));
        let s = one("bambu", &cfg, &with(vec![l]), now);
        assert_eq!(
            s,
            SourceInfo {
                id: "bambu",
                name: "Bambu Lab",
                state: "attention",
                detail: "Last answer 4 min ago".into(),
                age_secs: Some(250),
                problem: Some("The printer does not answer at 192.168.1.50.".into()),
                fix: Some("Check that the printer is on and in the same network.".into()),
                field: Some("bambu.host"),
                widgets: vec!["printer".into()],
            }
        );
    }

    #[test]
    fn defaults_nobody_asked_for_are_no_trouble() {
        let now = now();
        let mut cfg = Config::default();
        let missing = with(vec![down(
            LinkTarget::K8sApi,
            Fault::NotFound,
            "There is no kubeconfig at /home/pi/k8s-monitor.yaml",
        )]);
        assert_eq!(one("kubernetes", &cfg, &missing, now).state, "off");
        assert_eq!(one("downloads", &cfg, &missing, now).state, "off");
        cfg.k8s.kubeconfig = "/etc/k3s.yaml".into();
        let s = one("kubernetes", &cfg, &missing, now);
        assert_eq!((s.state, s.field), ("attention", Some("k8s.kubeconfig")));
        let s = one("downloads", &cfg, &missing, now);
        assert_eq!(
            (s.state, s.detail.as_str()),
            ("waiting", "Waits for Kubernetes")
        );

        // a cluster without Argo CD and qBittorrent
        let bare = with(vec![
            up(LinkTarget::K8sApi, now, 3),
            up(LinkTarget::Prometheus, now, 1),
            down(LinkTarget::ArgoCd, Fault::NotFound, "no Argo CD"),
            down(LinkTarget::QBittorrent, Fault::NotFound, "no service"),
        ]);
        let s = one("kubernetes", &cfg, &bare, now);
        assert_eq!((s.state, s.age_secs), ("connected", Some(1)));
        assert_eq!(one("downloads", &cfg, &bare, now).state, "off");
        cfg.media.enabled = true;
        let s = one("downloads", &cfg, &bare, now);
        assert_eq!(s.field, Some("media.radarr.api_key"), "asked for, no key");
        cfg.media.enabled = false;
        cfg.argocd.namespace = "cd".into();
        cfg.qbittorrent.user = "admin".into();
        let s = one("kubernetes", &cfg, &bare, now);
        assert_eq!((s.state, s.field), ("attention", Some("argocd.enabled")));
        assert_eq!(one("downloads", &cfg, &bare, now).state, "attention");
    }

    #[test]
    fn the_arr_app_in_trouble_is_the_one_to_fix() {
        let now = now();
        let mut cfg = Config::default();
        cfg.media.enabled = true;
        cfg.media.sonarr.api_key = "k".into();
        let field = |fault, text| {
            let status = with(vec![
                up(LinkTarget::QBittorrent, now, 1),
                down(LinkTarget::Arr, fault, text),
            ]);
            one("downloads", &cfg, &status, now).field
        };
        assert_eq!(
            field(Fault::Denied, "Sonarr refuses the login (HTTP 401)."),
            Some("media.sonarr.api_key")
        );
        assert_eq!(
            field(
                Fault::NotFound,
                "There is no service with lidarr in its name"
            ),
            Some("media.lidarr.service")
        );
    }

    #[test]
    fn sources_that_work_without_a_link_of_their_own() {
        let now = now();
        let mut cfg = Config::default();
        let none = StatusSnapshot::default();
        assert_eq!(one("ups", &cfg, &none, now).state, "off");
        let exporter = StatusSnapshot {
            ups_from_prometheus: true,
            ..Default::default()
        };
        assert_eq!(one("ups", &cfg, &exporter, now).state, "connected");
        assert_eq!(one("weather", &cfg, &none, now).state, "off");
        cfg.weather.enabled = true;
        assert_eq!(one("weather", &cfg, &none, now).field, Some("location.lat"));
        (cfg.location.lat, cfg.location.lon) = (Some(52.0), Some(5.0));
        assert_eq!(one("weather", &cfg, &none, now).state, "waiting");
        cfg.weather.enabled = false;
        assert_eq!(one("weather", &cfg, &none, now).state, "connected");
        assert_eq!(one("gif-search", &cfg, &none, now).state, "off");
        cfg.gif_search.giphy_key = "k".into();
        assert_eq!(one("gif-search", &cfg, &none, now).state, "connected");
        assert_eq!(one("sen", &cfg, &none, now).state, "off");
        cfg.screens[0].roles = vec!["sen".into()];
        assert_eq!(one("sen", &cfg, &none, now).field, Some("iss.enabled"));
        cfg.iss.enabled = true;
        assert_eq!(one("sen", &cfg, &none, now).state, "waiting");
        assert_eq!(
            one("portwatch", &cfg, &none, now).detail,
            "Starts when a screen shows it"
        );
    }

    #[test]
    fn every_fix_names_a_setting_the_config_has() {
        let mut cfg = Config::default();
        cfg.homeassistant.entities.push(HaEntityCfg::default());
        // the parts of a default config that are not written are added
        cfg.power.nut.port = 1;
        let all = serde_json::to_value(&cfg).unwrap();
        for target in LinkTarget::ALL {
            for fault in [
                Fault::Unreachable,
                Fault::Denied,
                Fault::NotFound,
                Fault::Other,
            ] {
                let (text, field) = fix(&down(target, fault, "x"), &cfg);
                assert!(text.ends_with('.'), "{text}");
                if let Some(f) = field {
                    let path = format!("/{}", f.replace('.', "/"));
                    assert!(all.pointer(&path).is_some(), "{f}");
                }
            }
        }
    }

    #[test]
    fn a_problem_has_no_secrets() {
        let mut cfg = Config::default();
        cfg.jellyfin.enabled = true;
        cfg.jellyfin.url = "http://me:s3cret@jf.lan:8096".into();
        cfg.jellyfin.api_key = "s3cret".into();
        let status = with(vec![down(
            LinkTarget::Jellyfin,
            Fault::Unreachable,
            &format!(
                "Jellyfin does not answer at {}?api_key=s3cret",
                cfg.jellyfin.url
            ),
        )]);
        let list = source_list(&cfg, &status, now());
        let json = serde_json::to_string(&list).unwrap();
        assert!(json.contains("at http://jf.lan:8096."), "{json}");
        assert!(!json.contains("s3cret"));
    }

    #[test]
    fn spans_read_naturally() {
        let s: Vec<_> = [5, 60, 3600, 90_000, 200_000].map(span).into();
        assert_eq!(s, ["5 s", "1 min", "1 h", "25 h", "2 days"]);
    }
}
