//! The four outage views that take over the panels on battery (spec section 7).

use crate::p2::chart::Card;
use crate::p2::ring::RingSpec;
use crate::p2::screen::P2Screen;
use crate::power::machine::{PowerView, Stage};
use crate::power::Trigger;
use crate::theme::p2::{BLUE, CRIT, OK, TEXT, TEXT2, WARN};
use crate::theme::Color;

fn rule(t: Trigger) -> &'static str {
    match t {
        Trigger::RuntimeLeft => "runtime",
        Trigger::OnBattery => "on battery",
        Trigger::Charge => "charge",
        Trigger::Manual => "manual",
    }
}

fn mmss(secs: u32) -> String {
    format!("{}:{:02}", secs / 60, secs % 60)
}

fn running(stage: Stage) -> bool {
    matches!(
        stage,
        Stage::StoppingApps | Stage::WaitingVolumes | Stage::Fsd
    )
}

fn pill(v: &PowerView, text: &str, color: Color) -> Option<(String, Color)> {
    let t = if v.dry {
        format!("DRY · {text}")
    } else {
        text.to_string()
    };
    Some((t, color))
}

/// The outage view at a panel's show position: 0 runtime, 1 next trigger,
/// 2 progress, 3 load (wrapping).
pub fn outage_screen(v: &PowerView, position: u32) -> P2Screen {
    let p = &v.progress;
    let back = v.stage == Stage::PowerBack;
    let tone = if back {
        OK
    } else if running(v.stage) {
        CRIT
    } else {
        WARN
    };
    let mut s = match position % 4 {
        0 => {
            let mut s = if back {
                let mut s = P2Screen::new(
                    "RUNTIME",
                    v.ups
                        .charge_pct
                        .map(|c| format!("{c:.0}"))
                        .unwrap_or("—".into()),
                );
                s.unit = Some("%".into());
                s.ring = RingSpec::fill(v.ups.charge_pct.unwrap_or(0.0) / 100.0, OK);
                s
            } else {
                let mut s = P2Screen::new(
                    "RUNTIME",
                    v.ups
                        .runtime_secs
                        .map(|r| (r / 60).to_string())
                        .unwrap_or("—".into()),
                );
                s.unit = Some("min".into());
                let frac = match (v.ups.runtime_secs, v.full_runtime_secs) {
                    (Some(r), Some(f)) if f > 0 => r as f32 / f as f32,
                    _ => 0.0,
                };
                s.ring = RingSpec::fill(frac.clamp(0.0, 1.0), tone);
                s
            };
            s.icon = "ms-battery_charging_full";
            s.pill = pill(v, if back { "Power back" } else { "On battery" }, tone);
            s
        }
        1 => {
            let mut s = if back {
                let mut s = P2Screen::new("NEXT", "OK");
                s.pill = pill(v, "Power back", OK);
                s
            } else if running(v.stage) {
                let mut s = P2Screen::new("NEXT", "Now");
                s.pill = pill(v, "Shutting down", CRIT);
                s.ring = RingSpec::fill(1.0, CRIT);
                s
            } else {
                let mut s = P2Screen::new(
                    "NEXT",
                    v.next.map(|(_, secs)| mmss(secs)).unwrap_or("—".into()),
                );
                let name = v.next.map(|(t, _)| rule(t)).unwrap_or("off");
                s.pill = pill(v, &format!("Shutdown · {name}"), WARN);
                let left = v.next.map(|(_, secs)| secs).unwrap_or(600).min(600) as f32;
                s.ring = RingSpec::fill(1.0 - left / 600.0, WARN);
                s
            };
            s.icon = "ms-timer";
            s
        }
        2 => {
            let ratio = |a: u32, b: u32| if b == 0 { 0.0 } else { a as f32 / b as f32 };
            let mut s = match v.stage {
                Stage::StoppingApps => {
                    let mut s =
                        P2Screen::new("APPS", format!("{}/{}", p.apps_stopped, p.apps_total));
                    s.unit = Some("apps".into());
                    s.ring = RingSpec::fill(ratio(p.apps_stopped, p.apps_total), WARN);
                    s.pill = pill(v, "Stopping apps", WARN);
                    s
                }
                Stage::WaitingVolumes => {
                    let mut s = P2Screen::new("VOLUMES", p.volumes_left.to_string());
                    s.unit = Some("volumes".into());
                    s.ring = RingSpec::fill(1.0, WARN);
                    s.pill = pill(v, "Detaching volumes", WARN);
                    s
                }
                Stage::Fsd => {
                    let off = p.hosts_expected.saturating_sub(p.hosts_up);
                    let mut s = P2Screen::new("HOSTS", format!("{off}/{}", p.hosts_expected));
                    s.unit = Some("off".into());
                    s.ring = RingSpec::fill(ratio(off, p.hosts_expected), CRIT);
                    s.pill = pill(v, "Hosts powering off", CRIT);
                    s
                }
                Stage::Restoring => {
                    let mut s =
                        P2Screen::new("APPS", format!("{}/{}", p.apps_stopped, p.apps_total));
                    s.unit = Some("apps".into());
                    s.ring = RingSpec::fill(ratio(p.apps_stopped, p.apps_total), BLUE);
                    s.pill = pill(v, "Restoring apps", BLUE);
                    s
                }
                Stage::RestoreFailed => {
                    let hero = if p.apps_total == 0 {
                        "—".to_string()
                    } else {
                        format!("{}/{}", p.apps_stopped, p.apps_total)
                    };
                    let mut s = P2Screen::new("APPS", hero);
                    s.unit = Some("apps".into());
                    s.ring = RingSpec::fill(ratio(p.apps_stopped, p.apps_total), CRIT);
                    s.pill = pill(v, "Restore failed", CRIT);
                    s
                }
                Stage::OnBattery | Stage::PowerBack => {
                    let mut s =
                        P2Screen::new("HOSTS", format!("{}/{}", p.hosts_up, p.hosts_expected));
                    s.unit = Some("protected".into());
                    let all = p.hosts_up >= p.hosts_expected;
                    let color = if all { OK } else { WARN };
                    s.ring = RingSpec::fill(ratio(p.hosts_up, p.hosts_expected), color);
                    s.pill = if back {
                        pill(v, "Power back", OK)
                    } else {
                        pill(v, "Hosts ready", color)
                    };
                    s
                }
            };
            s.icon = "ms-deployed_code";
            s
        }
        _ => {
            let mut s = P2Screen::new("LOAD", format!("{:.0}", v.ups.load_w()));
            s.unit = Some("W".into());
            s.ring = RingSpec::fill((v.ups.load_pct / 100.0).clamp(0.0, 1.0), TEXT2);
            s.card = Some(Card::Stats(vec![
                (
                    v.ups
                        .charge_pct
                        .map(|c| format!("{c:.0}%"))
                        .unwrap_or("—".into()),
                    "charge".into(),
                    TEXT,
                ),
                (
                    format!("{}/{}", p.hosts_up, p.hosts_expected),
                    "hosts".into(),
                    TEXT,
                ),
            ]));
            s.pill = if back {
                pill(v, "Power back", OK)
            } else {
                pill(v, "On battery", WARN)
            };
            s.icon = "ms-bolt";
            s
        }
    };
    s.hero_color = TEXT;
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::power::machine::Progress;
    use crate::power::UpsReading;

    fn view(stage: Stage, dry: bool) -> PowerView {
        PowerView {
            stage,
            takeover: true,
            dry,
            ups: UpsReading {
                on_battery: true,
                charge_pct: Some(36.0),
                runtime_secs: Some(522),
                load_pct: 7.0,
                nominal_w: 900.0,
                offdelay_secs: 20,
                ..UpsReading::default()
            },
            next: Some((Trigger::RuntimeLeft, 252)),
            trigger: Some(Trigger::RuntimeLeft),
            progress: Progress {
                apps_stopped: 14,
                apps_total: 22,
                volumes_left: 3,
                hosts_up: 6,
                hosts_expected: 8,
            },
            full_runtime_secs: Some(1450),
        }
    }

    fn pill(s: &P2Screen) -> String {
        s.pill.as_ref().map(|p| p.0.clone()).unwrap_or_default()
    }

    #[test]
    fn on_battery_views() {
        let v = view(Stage::OnBattery, false);
        let s = outage_screen(&v, 0);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("8", Some("min")));
        assert_eq!(s.icon, "ms-battery_charging_full");
        assert_eq!(pill(&s), "On battery");
        let s = outage_screen(&v, 1);
        assert_eq!(s.hero, "4:12");
        assert_eq!(pill(&s), "Shutdown · runtime");
        let s = outage_screen(&v, 2);
        assert_eq!(
            (s.hero.as_str(), s.unit.as_deref()),
            ("6/8", Some("protected"))
        );
        let s = outage_screen(&v, 3);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("63", Some("W")));
        // positions wrap
        assert_eq!(outage_screen(&v, 4).hero, "8");
    }

    #[test]
    fn run_views_and_dry_pill() {
        let s = outage_screen(&view(Stage::StoppingApps, true), 2);
        assert_eq!(
            (s.hero.as_str(), s.unit.as_deref()),
            ("14/22", Some("apps"))
        );
        assert_eq!(pill(&s), "DRY · Stopping apps");
        let s = outage_screen(&view(Stage::WaitingVolumes, false), 2);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("3", Some("volumes")));
        let s = outage_screen(&view(Stage::Fsd, false), 2);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("2/8", Some("off")));
        let s = outage_screen(&view(Stage::Fsd, false), 1);
        assert_eq!(
            (s.hero.as_str(), pill(&s).as_str()),
            ("Now", "Shutting down")
        );
        let s = outage_screen(&view(Stage::PowerBack, false), 0);
        assert_eq!((s.hero.as_str(), pill(&s).as_str()), ("36", "Power back"));
        let s = outage_screen(&view(Stage::Restoring, false), 2);
        assert_eq!(
            (s.hero.as_str(), pill(&s).as_str()),
            ("14/22", "Restoring apps")
        );
    }

    #[test]
    fn every_pill_fits_its_slot_in_a_dry_run() {
        use crate::p2::font::{measure, FontId};
        use crate::p2::layout::{PILL_MAX_TEXT_W, PILL_PX};
        for stage in [
            Stage::OnBattery,
            Stage::StoppingApps,
            Stage::WaitingVolumes,
            Stage::Fsd,
            Stage::PowerBack,
            Stage::Restoring,
            Stage::RestoreFailed,
        ] {
            for t in [
                Trigger::RuntimeLeft,
                Trigger::OnBattery,
                Trigger::Charge,
                Trigger::Manual,
            ] {
                let mut v = view(stage, true);
                v.next = Some((t, 60));
                for pos in 0..4 {
                    let text = pill(&outage_screen(&v, pos));
                    let w = measure(FontId::SemiBold, PILL_PX, &text, 0.0);
                    assert!(w <= PILL_MAX_TEXT_W, "{text}: {w} px");
                }
            }
        }
    }

    #[test]
    fn restore_failed_view() {
        let mut v = view(Stage::RestoreFailed, false);
        v.takeover = false;
        let s = outage_screen(&v, 2);
        assert_eq!(
            (s.hero.as_str(), s.unit.as_deref(), pill(&s).as_str()),
            ("14/22", Some("apps"), "Restore failed")
        );
        assert_eq!(s.pill.as_ref().unwrap().1, CRIT);
        // failed before it knew the apps
        v.progress.apps_total = 0;
        v.progress.apps_stopped = 0;
        assert_eq!(outage_screen(&v, 2).hero, "—");
    }

    #[test]
    fn unknown_numbers_show_a_dash() {
        let mut v = view(Stage::OnBattery, false);
        v.ups.runtime_secs = None;
        v.next = None;
        assert_eq!(outage_screen(&v, 0).hero, "—");
        assert_eq!(outage_screen(&v, 1).hero, "—");
    }
}
