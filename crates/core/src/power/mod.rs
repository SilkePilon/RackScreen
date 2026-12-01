//! UPS safe shutdown: settings, UPS readings, trigger rules and the
//! recommendations the web UI shows. Pure; `app::power` does the I/O.

pub mod machine;
pub mod plan;

use serde::{Deserialize, Serialize};

/// `power.mode`: `dry` runs everything except the actions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    #[default]
    Dry,
    Armed,
}

/// One reading of the UPS from `upsd` (`LIST VAR`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct UpsReading {
    pub on_battery: bool,
    pub low_battery: bool,
    pub fsd: bool,
    pub charging: bool,
    pub charge_pct: Option<f32>,
    pub runtime_secs: Option<u32>,
    pub load_pct: f32,
    pub input_v: f32,
    /// `ups.realpower.nominal` in W; 0 when unknown.
    pub nominal_w: f32,
    /// `ups.delay.shutdown`: how long the UPS waits before cutting output.
    pub offdelay_secs: u32,
}

/// APC's default off-delay when the UPS does not report one.
pub const DEFAULT_OFFDELAY_SECS: u32 = 20;

impl UpsReading {
    pub fn from_vars(vars: &[(String, String)]) -> UpsReading {
        let get = |k: &str| vars.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        let num = |k: &str| get(k).and_then(|v| v.trim().parse::<f32>().ok());
        // A negative, NaN or infinite value is impossible: unknown, never 0.
        let real = |k: &str| num(k).filter(|v| v.is_finite() && *v >= 0.0);
        let status: Vec<&str> = get("ups.status").unwrap_or("").split_whitespace().collect();
        let flag = |f: &str| status.contains(&f);
        UpsReading {
            on_battery: flag("OB"),
            low_battery: flag("LB"),
            fsd: flag("FSD"),
            charging: flag("CHRG"),
            charge_pct: real("battery.charge"),
            runtime_secs: real("battery.runtime").map(|v| v as u32),
            load_pct: num("ups.load").unwrap_or(0.0),
            input_v: num("input.voltage").unwrap_or(0.0),
            nominal_w: num("ups.realpower.nominal").unwrap_or(0.0),
            offdelay_secs: real("ups.delay.shutdown")
                .map(|v| v as u32)
                .unwrap_or(DEFAULT_OFFDELAY_SECS),
        }
    }

    pub fn load_w(&self) -> f32 {
        self.load_pct / 100.0 * self.nominal_w
    }
}

/// Which rule started a shutdown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    RuntimeLeft,
    OnBattery,
    Charge,
    /// A button on the web UI.
    Manual,
}

/// The enabled trigger rules; `None` is switched off.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Triggers {
    pub runtime_left_secs: Option<u32>,
    pub on_battery_secs: Option<u32>,
    pub charge_pct: Option<f32>,
}

impl Triggers {
    /// The first rule that holds, checked in the order runtime, time on
    /// battery, charge. Only on battery; an unknown value never fires.
    pub fn fired(&self, ups: &UpsReading, on_battery_for: f64) -> Option<Trigger> {
        if !ups.on_battery {
            return None;
        }
        if let (Some(limit), Some(have)) = (self.runtime_left_secs, ups.runtime_secs) {
            if have < limit {
                return Some(Trigger::RuntimeLeft);
            }
        }
        if let Some(limit) = self.on_battery_secs {
            if on_battery_for >= limit as f64 {
                return Some(Trigger::OnBattery);
            }
        }
        if let (Some(limit), Some(have)) = (self.charge_pct, ups.charge_pct) {
            if have < limit {
                return Some(Trigger::Charge);
            }
        }
        None
    }

    /// The rule expected to fire first and the seconds until it does. The
    /// charge rule needs `full_runtime` (seconds a full battery lasts now).
    pub fn next(
        &self,
        ups: &UpsReading,
        on_battery_for: f64,
        full_runtime: Option<u32>,
    ) -> Option<(Trigger, u32)> {
        let mut best: Option<(Trigger, u32)> = None;
        let mut offer = |t: Trigger, secs: u32| {
            if best.is_none_or(|(_, b)| secs < b) {
                best = Some((t, secs));
            }
        };
        if let (Some(limit), Some(have)) = (self.runtime_left_secs, ups.runtime_secs) {
            offer(Trigger::RuntimeLeft, have.saturating_sub(limit));
        }
        if let Some(limit) = self.on_battery_secs {
            offer(
                Trigger::OnBattery,
                (limit as f64 - on_battery_for).max(0.0) as u32,
            );
        }
        if let (Some(limit), Some(have), Some(full)) =
            (self.charge_pct, ups.charge_pct, full_runtime)
        {
            let frac = ((have - limit).max(0.0) / 100.0) as f64;
            offer(Trigger::Charge, (frac * full as f64).round() as u32);
        }
        best
    }
}

/// What the state machine needs from `power:`.
#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub mode: Mode,
    pub triggers: Triggers,
    pub takeover_delay_secs: u32,
    pub app_stop_timeout_secs: u32,
    pub volume_detach_timeout_secs: u32,
    /// `restore.auto`: put the apps back without the button, and try a
    /// failed restore again.
    pub restore_auto: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            mode: Mode::Dry,
            triggers: Triggers {
                runtime_left_secs: Some(DEFAULT_RUNTIME_LEFT_SECS),
                on_battery_secs: Some(600),
                charge_pct: None,
            },
            takeover_delay_secs: 5,
            app_stop_timeout_secs: 180,
            volume_detach_timeout_secs: 120,
            restore_auto: true,
        }
    }
}

/// Charge lost per minute at one load, from a real outage.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Discharge {
    pub load_w: f32,
    pub pct_per_min: f32,
}

/// Numbers measured on earlier runs; `None` until measured.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Measured {
    pub app_stop_secs: Option<u32>,
    pub hosts_off_secs: Option<u32>,
    /// Oldest first.
    pub discharge: Vec<Discharge>,
}

pub const DEFAULT_APP_STOP_SECS: u32 = 120;
pub const DEFAULT_HOSTS_OFF_SECS: u32 = 90;
/// The RackScreen Pi's own power-off.
pub const PI_OFF_SECS: u32 = 30;
/// `HOSTSYNC` in the Pi's `upsmon.conf`: how long upsmon waits for the
/// secondaries to log out before it runs `SHUTDOWNCMD`.
pub const HOSTSYNC_SECS: u32 = 15;
/// `FINALDELAY` in the Pi's `upsmon.conf`.
pub const FINALDELAY_SECS: u32 = 5;
/// Slack on top of the Pi's halt and the UPS off-delay.
pub const BATTERY_MARGIN_SECS: u32 = 20;

/// Battery runtime `power-final` keeps for the Pi's own halt and the UPS
/// off-delay: once the UPS reports this little, it stops waiting for the
/// other machines and powers the Pi off.
pub fn battery_reserve_secs(offdelay_secs: u32) -> u32 {
    PI_OFF_SECS + offdelay_secs + BATTERY_MARGIN_SECS
}

/// From upsmon's decision to shut down to the Pi being off, without the
/// wait for the other machines.
fn primary_overhead(offdelay_secs: u32) -> u32 {
    HOSTSYNC_SECS + FINALDELAY_SECS + PI_OFF_SECS + offdelay_secs
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Recs {
    pub shutdown_needs_secs: u32,
    pub runtime_left_secs: u32,
    pub on_battery_secs: u32,
    pub charge_pct: f32,
    pub failsafe_runtime_secs: u32,
    pub full_runtime_secs: Option<u32>,
}

fn ceil_min(secs: u32) -> u32 {
    secs.div_ceil(60) * 60
}

/// Seconds a full battery lasts at the current load: the newest measured
/// discharge within ±20 % of the load, else the UPS's runtime scaled up from
/// its charge.
pub fn full_runtime(m: &Measured, ups: &UpsReading) -> Option<u32> {
    let w = ups.load_w();
    if w > 0.0 {
        if let Some(d) = m
            .discharge
            .iter()
            .rev()
            .find(|d| d.pct_per_min > 0.0 && (d.load_w - w).abs() <= 0.2 * w)
        {
            return Some((100.0 / d.pct_per_min * 60.0).round() as u32);
        }
    }
    match (ups.runtime_secs, ups.charge_pct) {
        (Some(r), Some(c)) if c > 0.0 => Some((r as f32 / (c / 100.0)).round() as u32),
        _ => None,
    }
}

/// `power.failsafe.runtime_secs` by default.
pub const DEFAULT_FAILSAFE_RUNTIME_SECS: u32 = 300;
/// `power.triggers.runtime_left.secs` by default.
pub const DEFAULT_RUNTIME_LEFT_SECS: u32 = 480;
/// `power.final_wait_secs` by default.
pub const DEFAULT_FINAL_WAIT_SECS: u32 = 180;
/// `power.app_stop_timeout_secs` by default.
pub const DEFAULT_APP_STOP_TIMEOUT_SECS: u32 = 180;
/// `power.volume_detach_timeout_secs` by default.
pub const DEFAULT_VOLUME_DETACH_TIMEOUT_SECS: u32 = 120;
/// The most `power.failsafe.runtime_secs` may be (config validation).
pub const FAILSAFE_MAX_SECS: u32 = 900;
/// The most `power.triggers.runtime_left.secs` may be (config validation).
pub const RUNTIME_LEFT_MAX_SECS: u32 = 3600;
/// Room after the apps stopped for the Longhorn volumes to detach, before
/// NUT's LB may come.
pub const VOLUME_MARGIN_SECS: u32 = 60;

/// The config values the recommendations depend on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RecCfg {
    pub failsafe_runtime_secs: u32,
    pub final_wait_secs: u32,
    /// `power.ups_offdelay_secs`: what nut-setup gives the UPS.
    pub offdelay_secs: u32,
    pub app_stop_timeout_secs: u32,
    pub volume_detach_timeout_secs: u32,
}

impl Default for RecCfg {
    fn default() -> Self {
        RecCfg {
            failsafe_runtime_secs: DEFAULT_FAILSAFE_RUNTIME_SECS,
            final_wait_secs: DEFAULT_FINAL_WAIT_SECS,
            offdelay_secs: DEFAULT_OFFDELAY_SECS,
            app_stop_timeout_secs: DEFAULT_APP_STOP_TIMEOUT_SECS,
            volume_detach_timeout_secs: DEFAULT_VOLUME_DETACH_TIMEOUT_SECS,
        }
    }
}

/// - Failsafe runtime: on LB the Pi waits for the hosts (up to
///   `final_wait_secs`), then halts and the UPS waits its off-delay, so it
///   covers the longer of `hosts_off` and the final wait plus that; it never
///   asks for less than the final-wait warning does, nor more than the
///   config allows.
/// - Runtime trigger: 1.5 x what a shutdown needs, and never so close to
///   the failsafe (the larger of the configured and the recommended one)
///   that NUT's LB comes before the run reaches FSD: the app stop plus
///   [`VOLUME_MARGIN_SECS`] for the volumes, at most what the two step
///   timeouts allow; in whole minutes, at most the config's maximum.
pub fn recommend(m: &Measured, ups: &UpsReading, cfg: &RecCfg) -> Recs {
    let app = m.app_stop_secs.unwrap_or(DEFAULT_APP_STOP_SECS);
    let hosts = m.hosts_off_secs.unwrap_or(DEFAULT_HOSTS_OFF_SECS);
    let needs = app + hosts + primary_overhead(ups.offdelay_secs);
    let offdelay = ups.offdelay_secs.max(cfg.offdelay_secs);
    let failsafe =
        (hosts.max(cfg.final_wait_secs) + primary_overhead(offdelay)).min(FAILSAFE_MAX_SECS);
    let before_fsd =
        (app + VOLUME_MARGIN_SECS).min(cfg.app_stop_timeout_secs + cfg.volume_detach_timeout_secs);
    let runtime_left = ceil_min(needs * 3 / 2)
        .max(ceil_min(
            cfg.failsafe_runtime_secs.max(failsafe) + before_fsd,
        ))
        .min(RUNTIME_LEFT_MAX_SECS);
    let full = full_runtime(m, ups);
    let on_battery = match full {
        Some(f) => (f / 2 / 60 * 60).clamp(60, 600),
        None => 600,
    };
    let charge = match full {
        Some(f) if f > 0 => (runtime_left as f32 / f as f32 * 100.0 + 10.0).clamp(5.0, 95.0),
        _ => 50.0,
    };
    Recs {
        shutdown_needs_secs: needs,
        runtime_left_secs: runtime_left,
        on_battery_secs: on_battery,
        charge_pct: charge,
        failsafe_runtime_secs: failsafe,
        full_runtime_secs: full,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Warning {
    /// The UPS has less runtime now than a shutdown needs.
    NotEnoughRuntime {
        needs_secs: u32,
        have_secs: u32,
    },
    Charging {
        pct: f32,
    },
    HostsMissing {
        names: Vec<String>,
    },
    /// The low-battery failsafe fires later than the hosts need to power off.
    FailsafeShort {
        failsafe_secs: u32,
        needs_secs: u32,
    },
    /// On a low-battery failsafe `power-final` may wait longer than the
    /// failsafe runtime lasts; it stops early on a low battery then.
    FinalWaitLong {
        wait_secs: u32,
        failsafe_secs: u32,
    },
}

/// The longest a failsafe shutdown takes on the Pi (`final_wait_secs` plus
/// HOSTSYNC, FINALDELAY, the Pi's halt and the UPS off-delay), when that is
/// more than `failsafe_runtime_secs`.
pub fn final_wait_warning(
    final_wait_secs: u32,
    offdelay_secs: u32,
    failsafe_runtime_secs: u32,
) -> Option<Warning> {
    let wait = final_wait_secs + primary_overhead(offdelay_secs);
    (wait > failsafe_runtime_secs).then_some(Warning::FinalWaitLong {
        wait_secs: wait,
        failsafe_secs: failsafe_runtime_secs,
    })
}

pub fn warnings(
    recs: &Recs,
    ups: &UpsReading,
    failsafe_runtime_secs: u32,
    missing: &[String],
) -> Vec<Warning> {
    let mut out = Vec::new();
    if let Some(have) = ups.runtime_secs {
        if have < recs.shutdown_needs_secs {
            out.push(Warning::NotEnoughRuntime {
                needs_secs: recs.shutdown_needs_secs,
                have_secs: have,
            });
        }
    }
    if let Some(pct) = ups.charge_pct {
        if ups.charging && pct < 90.0 {
            out.push(Warning::Charging { pct });
        }
    }
    if !missing.is_empty() {
        out.push(Warning::HostsMissing {
            names: missing.to_vec(),
        });
    }
    if failsafe_runtime_secs < recs.failsafe_runtime_secs {
        out.push(Warning::FailsafeShort {
            failsafe_secs: failsafe_runtime_secs,
            needs_secs: recs.failsafe_runtime_secs,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn reading(on_battery: bool, charge: f32, runtime: u32, load: f32) -> UpsReading {
        UpsReading {
            on_battery,
            charge_pct: Some(charge),
            runtime_secs: Some(runtime),
            load_pct: load,
            nominal_w: 900.0,
            offdelay_secs: 20,
            ..UpsReading::default()
        }
    }

    #[test]
    fn reading_from_upsd_vars() {
        let r = UpsReading::from_vars(&vars(&[
            ("ups.status", "OB LB FSD"),
            ("battery.charge", "36"),
            ("battery.runtime", "522"),
            ("ups.load", "7"),
            ("input.voltage", "221.0"),
            ("ups.realpower.nominal", "900"),
            ("ups.delay.shutdown", "20"),
        ]));
        assert!(r.on_battery && r.low_battery && r.fsd && !r.charging);
        assert_eq!(r.charge_pct, Some(36.0));
        assert_eq!(r.runtime_secs, Some(522));
        assert_eq!(r.load_pct, 7.0);
        assert_eq!(r.input_v, 221.0);
        assert_eq!(r.offdelay_secs, 20);
        assert!((r.load_w() - 63.0).abs() < 0.01);

        // an impossible runtime or charge is unknown, never 0 (which would fire a trigger)
        let odd = UpsReading::from_vars(&vars(&[
            ("ups.status", "OB"),
            ("battery.runtime", "-1"),
            ("battery.charge", "-3"),
            ("ups.delay.shutdown", "-5"),
        ]));
        assert_eq!((odd.runtime_secs, odd.charge_pct), (None, None));
        assert_eq!(odd.offdelay_secs, 20);
        let t = Triggers {
            runtime_left_secs: Some(360),
            on_battery_secs: None,
            charge_pct: Some(50.0),
        };
        assert_eq!(t.fired(&odd, 10.0), None);
        let online = UpsReading::from_vars(&vars(&[("ups.status", "OL CHRG")]));
        assert!(!online.on_battery && online.charging);
        assert_eq!(online.charge_pct, None);
        assert_eq!(online.runtime_secs, None);
        // the APC default when the UPS does not say
        assert_eq!(online.offdelay_secs, 20);
    }

    #[test]
    fn triggers_fire_in_order_and_only_on_battery() {
        let t = Triggers {
            runtime_left_secs: Some(360),
            on_battery_secs: Some(600),
            charge_pct: Some(50.0),
        };
        assert_eq!(t.fired(&reading(false, 10.0, 10, 7.0), 9999.0), None);
        assert_eq!(
            t.fired(&reading(true, 40.0, 300, 7.0), 700.0),
            Some(Trigger::RuntimeLeft)
        );
        assert_eq!(
            t.fired(&reading(true, 40.0, 900, 7.0), 700.0),
            Some(Trigger::OnBattery)
        );
        assert_eq!(
            t.fired(&reading(true, 40.0, 900, 7.0), 10.0),
            Some(Trigger::Charge)
        );
        assert_eq!(t.fired(&reading(true, 80.0, 900, 7.0), 10.0), None);
        // an unknown runtime or charge never fires its rule
        let mut r = reading(true, 80.0, 900, 7.0);
        r.runtime_secs = None;
        r.charge_pct = None;
        assert_eq!(t.fired(&r, 10.0), None);
        let off = Triggers {
            runtime_left_secs: None,
            on_battery_secs: None,
            charge_pct: None,
        };
        assert_eq!(off.fired(&reading(true, 1.0, 1, 7.0), 9999.0), None);
    }

    #[test]
    fn next_trigger_is_the_soonest() {
        let t = Triggers {
            runtime_left_secs: Some(360),
            on_battery_secs: Some(600),
            charge_pct: Some(30.0),
        };
        // runtime 900 -> 540 s; battery 600-100 -> 500 s; charge (40-30)% of 1450 -> 145 s
        assert_eq!(
            t.next(&reading(true, 40.0, 900, 7.0), 100.0, Some(1450)),
            Some((Trigger::Charge, 145))
        );
        // without a full runtime the charge rule has no estimate
        assert_eq!(
            t.next(&reading(true, 40.0, 900, 7.0), 100.0, None),
            Some((Trigger::OnBattery, 500))
        );
        assert_eq!(
            t.next(&reading(true, 40.0, 900, 7.0), 600.0, None),
            Some((Trigger::OnBattery, 0))
        );
    }

    #[test]
    fn recommendations_from_defaults() {
        let ups = reading(false, 36.0, 522, 7.0);
        let r = recommend(&Measured::default(), &ups, &RecCfg::default());
        // 120 + 90 + 15 (HOSTSYNC) + 5 (FINALDELAY) + 20 + 30
        assert_eq!(r.shutdown_needs_secs, 280);
        // 280 x 1.5 = 420; but failsafe 300 + app stop 120 + 60 for the
        // volumes = 480 wins
        assert_eq!(r.runtime_left_secs, 480);
        // 522 / 0.36
        assert_eq!(r.full_runtime_secs, Some(1450));
        // half of 1450 = 725 -> 720, capped at 600
        assert_eq!(r.on_battery_secs, 600);
        // 480 / 1450 = 33 % + 10
        assert!((r.charge_pct - 43.10).abs() < 0.1, "{}", r.charge_pct);
        // the final wait (180) outlasts hosts_off (90): 180 + 15 + 5 + 30 + 20
        assert_eq!(r.failsafe_runtime_secs, 250);
        // the defaults agree with their own recommendations
        let d = RecCfg::default();
        assert_eq!(d.failsafe_runtime_secs, DEFAULT_FAILSAFE_RUNTIME_SECS);
        assert!(d.failsafe_runtime_secs >= r.failsafe_runtime_secs);
        assert_eq!(DEFAULT_RUNTIME_LEFT_SECS, r.runtime_left_secs);
        assert_eq!(DEFAULT_RUNTIME_LEFT_SECS, 480);
        assert_eq!(
            final_wait_warning(d.final_wait_secs, d.offdelay_secs, d.failsafe_runtime_secs),
            None
        );
    }

    #[test]
    fn the_recommended_failsafe_never_triggers_the_final_wait_warning() {
        for final_wait in [30, 90, 180, 300, 600, 900] {
            for offdelay in [10, 20, 60, 600] {
                for hosts in [None, Some(60), Some(400)] {
                    let m = Measured {
                        hosts_off_secs: hosts,
                        ..Measured::default()
                    };
                    let mut ups = reading(false, 80.0, 1500, 7.0);
                    // the UPS may report another off-delay than the config
                    ups.offdelay_secs = 20;
                    let cfg = RecCfg {
                        final_wait_secs: final_wait,
                        offdelay_secs: offdelay,
                        ..RecCfg::default()
                    };
                    let r = recommend(&m, &ups, &cfg);
                    let what =
                        format!("final wait {final_wait}, off-delay {offdelay}, hosts {hosts:?}");
                    let hosts = hosts.unwrap_or(DEFAULT_HOSTS_OFF_SECS);
                    let wanted = hosts.max(final_wait) + 50 + offdelay;
                    if wanted <= FAILSAFE_MAX_SECS {
                        assert_eq!(
                            final_wait_warning(final_wait, offdelay, r.failsafe_runtime_secs),
                            None,
                            "{what}"
                        );
                        assert!(r.failsafe_runtime_secs >= hosts + 50 + offdelay, "{what}");
                    } else {
                        // more than the config allows: the most it allows
                        assert_eq!(r.failsafe_runtime_secs, FAILSAFE_MAX_SECS, "{what}");
                    }
                }
            }
        }
    }

    #[test]
    fn the_recommendations_can_always_be_applied_together() {
        // applying the failsafe recommendation never breaks
        // runtime_left >= failsafe, whatever the config holds now
        for failsafe in [60, 120, 300, 600, 900] {
            for final_wait in [30, 180, 900] {
                for app in [None, Some(30), Some(600)] {
                    let m = Measured {
                        app_stop_secs: app,
                        ..Measured::default()
                    };
                    let cfg = RecCfg {
                        failsafe_runtime_secs: failsafe,
                        final_wait_secs: final_wait,
                        ..RecCfg::default()
                    };
                    let r = recommend(&m, &reading(false, 80.0, 1500, 7.0), &cfg);
                    let what = format!("failsafe {failsafe}, final wait {final_wait}, app {app:?}");
                    assert!(
                        (60..=FAILSAFE_MAX_SECS).contains(&r.failsafe_runtime_secs),
                        "{what}"
                    );
                    assert!(r.runtime_left_secs >= r.failsafe_runtime_secs, "{what}");
                    assert!(r.runtime_left_secs >= failsafe, "{what}");
                    assert!(r.runtime_left_secs <= 3600, "{what}");
                }
            }
        }
    }

    #[test]
    fn the_runtime_trigger_leaves_room_to_stop_the_apps_before_lb() {
        let ups = reading(false, 80.0, 1500, 7.0);
        let at = |app: u32, failsafe: u32| {
            let m = Measured {
                app_stop_secs: Some(app),
                hosts_off_secs: Some(30),
                ..Measured::default()
            };
            let cfg = RecCfg {
                failsafe_runtime_secs: failsafe,
                ..RecCfg::default()
            };
            recommend(&m, &ups, &cfg).runtime_left_secs
        };
        // failsafe 600 + app 100 + 60 for the volumes = 760 -> 780
        assert_eq!(at(100, 600), 780);
        // a slow app stop is bounded by what the run can take before FSD:
        // app stop timeout 180 + volume timeout 120 = 300; 600 + 300 = 900
        assert_eq!(at(500, 600), 900);
        // a failsafe below its recommendation counts as the recommendation
        // (250 with the defaults): 250 + 100 + 60 = 410 -> 420, not 120 + 160
        let m = Measured {
            app_stop_secs: Some(100),
            hosts_off_secs: Some(30),
            ..Measured::default()
        };
        let low = RecCfg {
            failsafe_runtime_secs: 120,
            ..RecCfg::default()
        };
        assert_eq!(recommend(&m, &ups, &low).runtime_left_secs, 420);
    }

    #[test]
    fn recommendations_use_measurements() {
        let ups = reading(true, 50.0, 600, 10.0); // 90 W
        let m = Measured {
            app_stop_secs: Some(200),
            hosts_off_secs: Some(150),
            discharge: vec![
                Discharge {
                    load_w: 400.0,
                    pct_per_min: 20.0,
                },
                Discharge {
                    load_w: 95.0,
                    pct_per_min: 5.0,
                },
            ],
        };
        let cfg = RecCfg {
            failsafe_runtime_secs: 600,
            ..RecCfg::default()
        };
        let r = recommend(&m, &ups, &cfg);
        assert_eq!(r.shutdown_needs_secs, 420);
        // 420 x 1.5 = 630 -> 660, but failsafe 600 + app stop 200 + 60 = 860 -> 900 wins
        assert_eq!(r.runtime_left_secs, 900);
        // the 95 W measurement is within 20 % of 90 W: 100 / 5 = 20 min
        assert_eq!(r.full_runtime_secs, Some(1200));
        assert_eq!(r.on_battery_secs, 600);
        // max(150 hosts, 180 final wait) + 70
        assert_eq!(r.failsafe_runtime_secs, 250);
        // no full runtime at all: fixed fallbacks
        let mut blind = ups.clone();
        blind.charge_pct = None;
        let r = recommend(&Measured::default(), &blind, &RecCfg::default());
        assert_eq!(r.full_runtime_secs, None);
        assert_eq!(r.on_battery_secs, 600);
        assert_eq!(r.charge_pct, 50.0);
    }

    #[test]
    fn the_battery_reserve_covers_the_pi_and_the_off_delay() {
        // 30 s Pi halt + 20 s off-delay + 20 s margin
        assert_eq!(battery_reserve_secs(20), 70);
        assert_eq!(battery_reserve_secs(60), 110);
    }

    #[test]
    fn a_final_wait_longer_than_the_failsafe_warns() {
        // 180 + 15 + 5 + 30 + 20 = 250 > 180
        assert_eq!(
            final_wait_warning(180, 20, 180),
            Some(Warning::FinalWaitLong {
                wait_secs: 250,
                failsafe_secs: 180
            })
        );
        // 30 + 15 + 5 + 30 + 20 = 100 <= 180
        assert_eq!(final_wait_warning(30, 20, 180), None);
        assert_eq!(final_wait_warning(130, 20, 200), None);
    }

    #[test]
    fn warnings_list() {
        let mut ups = reading(true, 36.0, 200, 7.0);
        ups.charging = true;
        let cfg = RecCfg {
            failsafe_runtime_secs: 120,
            ..RecCfg::default()
        };
        let r = recommend(&Measured::default(), &ups, &cfg);
        let w = warnings(&r, &ups, 120, &["truenas-scale".to_string()]);
        assert_eq!(
            w,
            vec![
                Warning::NotEnoughRuntime {
                    needs_secs: 280,
                    have_secs: 200
                },
                Warning::Charging { pct: 36.0 },
                Warning::HostsMissing {
                    names: vec!["truenas-scale".into()]
                },
                Warning::FailsafeShort {
                    failsafe_secs: 120,
                    needs_secs: 250
                },
            ]
        );
        let calm = reading(false, 100.0, 1500, 7.0);
        let r = recommend(&Measured::default(), &calm, &RecCfg::default());
        assert!(warnings(&r, &calm, 300, &[]).is_empty());
    }
}
