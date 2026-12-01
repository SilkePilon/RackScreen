//! `rackscreen power-final`: NUT's SHUTDOWNCMD on the RackScreen Pi. Waits until every other machine on the UPS stops answering ping, logs how long that took, then powers the Pi off. It never waits past the battery: once the UPS reports only the Pi's halt plus the off-delay (and a margin) of runtime, it powers off at once.

use std::net::IpAddr;
use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::Result;
use rackscreen_app::power_files::{
    append_log, unix_now, HostsFile, LogEntry, DEFAULT_UPSC, LOG_FILE,
};
use rackscreen_core::power::battery_reserve_secs;

use crate::shell::Shell;

const STEP: Duration = Duration::from_secs(2);
/// Without a hosts file: how long to wait before powering off anyway.
const DEFAULT_WAIT: Duration = Duration::from_secs(180);
/// `final_wait_secs` is held to the config's own range, whatever the file says.
const MIN_WAIT_SECS: u32 = 30;
const MAX_WAIT_SECS: u32 = 900;
/// Failed pings in a row before a host counts as dark.
const MISSES: u32 = 2;
/// Reads in a row without an answer from upsd before power-final assumes
/// the worst about the battery.
const BATTERY_MISSES: u32 = 2;

/// What `upsc` said about the battery.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Battery {
    pub runtime_secs: Option<u32>,
    /// `ups.status` holds `LB` or `FSD`.
    pub low_or_fsd: bool,
    /// `ups.delay.shutdown`, when the UPS reports it.
    pub offdelay_secs: Option<u32>,
}

/// Parse `upsc <ups>` output (`name: value` lines).
pub fn parse_upsc(text: &str) -> Battery {
    let get = |k: &str| {
        text.lines()
            .filter_map(|l| l.split_once(':'))
            .find(|(n, _)| n.trim() == k)
            .map(|(_, v)| v.trim())
    };
    let secs = |k: &str| {
        get(k)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map(|v| v.max(0.0) as u32)
    };
    let status: Vec<&str> = get("ups.status").unwrap_or("").split_whitespace().collect();
    Battery {
        runtime_secs: secs("battery.runtime"),
        low_or_fsd: status.contains(&"LB") || status.contains(&"FSD"),
        offdelay_secs: secs("ups.delay.shutdown"),
    }
}

/// `upsc`'s target as written by the service, or the default when it
/// does not look like `ups@host[:port]` (it is passed to a root command).
fn upsc_target(file: Option<&HostsFile>) -> String {
    let t = file.map_or(DEFAULT_UPSC, |f| f.upsc.as_str());
    let ok = !t.is_empty()
        && !t.starts_with('-')
        && t.contains('@')
        && t.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '@' | '[' | ']')
        });
    if ok {
        t.to_string()
    } else {
        eprintln!("power-final: ignoring upsc target {t:?}; using {DEFAULT_UPSC}");
        DEFAULT_UPSC.to_string()
    }
}

/// Decides, read by read, when the battery no longer allows waiting.
pub struct BatteryWatch {
    /// `power.ups_offdelay_secs` from the hosts file.
    offdelay_secs: u32,
    misses: u32,
}

impl BatteryWatch {
    pub fn new(offdelay_secs: u32) -> BatteryWatch {
        BatteryWatch {
            offdelay_secs,
            misses: 0,
        }
    }

    /// `Some(why)` when the Pi must power off now. `None` = upsd did not
    /// answer.
    pub fn check(&mut self, reading: Option<Battery>) -> Option<String> {
        match reading {
            Some(b) => {
                if let Some(r) = b.runtime_secs {
                    self.misses = 0;
                    let offdelay = self.offdelay_secs.max(b.offdelay_secs.unwrap_or(0));
                    let reserve = battery_reserve_secs(offdelay);
                    return (r <= reserve).then(|| {
                        format!("battery runtime {r} s is down to the Pi's reserve ({reserve} s)")
                    });
                }
                // the UPS answered without a runtime: nothing to wait on
                // while it says the battery is low or shutting down
                self.misses = 0;
                b.low_or_fsd
                    .then(|| "the UPS reports no battery runtime while LB/FSD is set".into())
            }
            None => {
                self.misses += 1;
                (self.misses >= BATTERY_MISSES)
                    .then(|| "no battery reading from upsd; assuming the worst".into())
            }
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Waited {
    /// Every host stopped answering after this many seconds.
    Dark(u32),
    TimedOut,
    /// The battery cannot carry more waiting; `hosts_up` still answered.
    BatteryLow {
        why: String,
        hosts_up: usize,
    },
}

/// Waits until no host in `hosts` answers, `max` passed or `battery` says
/// stop (checked first, every round). A host is dark after `MISSES` failed
/// pings in a row (one lost packet is not enough); its time is that of the
/// first of those misses. With no hosts it waits for `max` or the battery.
pub fn wait_dark(
    hosts: &[String],
    max: Duration,
    alive: &mut dyn FnMut(&str) -> bool,
    battery: &mut dyn FnMut() -> Option<String>,
    sleep: &mut dyn FnMut(Duration),
    elapsed: &mut dyn FnMut() -> Duration,
) -> Waited {
    // (host, misses in a row, time of the first of them)
    let mut up: Vec<(String, u32, Duration)> = hosts
        .iter()
        .map(|h| (h.clone(), 0, Duration::ZERO))
        .collect();
    let watching = !up.is_empty();
    let mut dark_at = Duration::ZERO;
    loop {
        if let Some(why) = battery() {
            return Waited::BatteryLow {
                why,
                hosts_up: up.len(),
            };
        }
        let answered: Vec<bool> = up.iter().map(|(h, _, _)| alive(h)).collect();
        let t = elapsed();
        for ((_, misses, since), ok) in up.iter_mut().zip(answered) {
            if ok {
                *misses = 0;
            } else {
                if *misses == 0 {
                    *since = t;
                }
                *misses += 1;
            }
        }
        up.retain(|(_, misses, since)| {
            let dark = *misses >= MISSES;
            if dark {
                dark_at = dark_at.max(*since);
            }
            !dark
        });
        if watching && up.is_empty() {
            return Waited::Dark(dark_at.as_secs() as u32);
        }
        if t >= max {
            return Waited::TimedOut;
        }
        sleep(STEP);
    }
}

/// True when `path` is a symlink: as root we never write through one.
fn is_symlink(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

/// We run as root: a log file we just created would be root-owned and the
/// service could no longer append to it. Give it to whoever owns the state
/// directory, without following a link. Best effort; never blocks the
/// power-off.
fn hand_log_to_dir_owner(state_dir: &Path) {
    use std::os::unix::fs::MetadataExt;
    if let Ok(m) = std::fs::metadata(state_dir) {
        let _ = std::os::unix::fs::lchown(state_dir.join(LOG_FILE), Some(m.uid()), Some(m.gid()));
    }
}

/// The hosts worth pinging: entries whose `ip` is not an IP address are
/// dropped (and said so), so nothing from the file reaches ping as an option.
fn valid_hosts(file: Option<&HostsFile>) -> Vec<String> {
    let mut out = Vec::new();
    for h in file.iter().flat_map(|f| f.hosts.iter()) {
        match h.ip.trim().parse::<IpAddr>() {
            Ok(ip) => out.push(ip.to_string()),
            Err(_) => eprintln!(
                "power-final: skipping host {:?}: {:?} is not an IP address",
                h.name, h.ip
            ),
        }
    }
    out
}

/// How long to wait at most: the file's `final_wait_secs` held to
/// 30..=900, or the default without a file.
fn max_wait(file: Option<&HostsFile>) -> Duration {
    file.map_or(DEFAULT_WAIT, |f| {
        Duration::from_secs(f.final_wait_secs.clamp(MIN_WAIT_SECS, MAX_WAIT_SECS) as u64)
    })
}

pub fn run(sh: &dyn Shell, state_dir: &Path) -> Result<()> {
    let start = Instant::now();
    let file = HostsFile::load(state_dir).ok().flatten();
    let target = upsc_target(file.as_ref());
    run_with(
        sh,
        state_dir,
        &mut |d| std::thread::sleep(d),
        &mut || start.elapsed(),
        &mut || {
            sh.run("upsc", &[&target])
                .ok()
                .filter(|o| o.success())
                .map(|o| parse_upsc(&o.stdout))
        },
    )
}

/// `run` with the clock and the battery injected, so tests never wait for
/// real and can drain the battery.
pub fn run_with(
    sh: &dyn Shell,
    state_dir: &Path,
    sleep: &mut dyn FnMut(Duration),
    elapsed: &mut dyn FnMut() -> Duration,
    read_battery: &mut dyn FnMut() -> Option<Battery>,
) -> Result<()> {
    let file = HostsFile::load(state_dir).ok().flatten();
    let max = max_wait(file.as_ref());
    let hosts = valid_hosts(file.as_ref());
    let offdelay = file
        .as_ref()
        .map_or(rackscreen_core::power::DEFAULT_OFFDELAY_SECS, |f| {
            f.offdelay_secs
        });
    let mut watch = BatteryWatch::new(offdelay);
    let got = wait_dark(
        &hosts,
        max,
        &mut |ip| {
            sh.run("ping", &["-c", "1", "-W", "1", "--", ip])
                .map(|o| o.success())
                .unwrap_or(false)
        },
        &mut || watch.check(read_battery()),
        sleep,
        elapsed,
    );
    let (kind, text, secs) = match got {
        Waited::Dark(s) => (
            "hosts_off",
            format!("all {} hosts dark after {s} s", hosts.len()),
            Some(s),
        ),
        // a timeout or an early stop is a note, so it never feeds a
        // too-short measurement
        Waited::TimedOut if hosts.is_empty() => (
            "note",
            format!("no hosts to watch; waited {} s", max.as_secs()),
            None,
        ),
        Waited::TimedOut => (
            "note",
            format!(
                "hosts still answering after {} s; powering off anyway",
                max.as_secs()
            ),
            None,
        ),
        Waited::BatteryLow { why, hosts_up } => (
            "note",
            format!("{why}; powering off with {hosts_up} hosts still answering"),
            None,
        ),
    };
    // The log is best effort: never block the power-off on it, and never
    // write through a symlink as root.
    if !is_symlink(&state_dir.join(LOG_FILE)) {
        let _ = append_log(
            state_dir,
            &LogEntry {
                unix: unix_now(),
                kind: kind.into(),
                text,
                secs,
                discharge: None,
            },
        );
        hand_log_to_dir_owner(state_dir);
    }
    sh.check("systemctl", &["poweroff"])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::{FakeShell, Output};
    use rackscreen_app::power_files::Host;
    use std::cell::Cell;

    fn full() -> Option<Battery> {
        Some(Battery {
            runtime_secs: Some(1500),
            low_or_fsd: true,
            offdelay_secs: Some(20),
        })
    }

    #[test]
    fn waits_until_all_hosts_are_dark() {
        let t = Cell::new(0u64);
        let mut pings = 0;
        let got = wait_dark(
            &["a".into(), "b".into()],
            Duration::from_secs(180),
            &mut |h| {
                pings += 1;
                // a goes dark at 10 s, b at 40 s
                (h == "a" && t.get() < 10) || (h == "b" && t.get() < 40)
            },
            &mut || None,
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(got, Waited::Dark(40));
        assert!(pings > 2);
    }

    #[test]
    fn gives_up_at_the_limit() {
        let t = Cell::new(0u64);
        let got = wait_dark(
            &["a".into()],
            Duration::from_secs(30),
            &mut |_| true,
            &mut || None,
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(got, Waited::TimedOut);
        assert!(t.get() >= 30);
    }

    #[test]
    fn a_low_battery_stops_the_wait() {
        let t = Cell::new(0u64);
        let got = wait_dark(
            &["a".into(), "b".into()],
            Duration::from_secs(180),
            &mut |h| h == "a",
            &mut || (t.get() >= 20).then(|| "low".to_string()),
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(
            got,
            Waited::BatteryLow {
                why: "low".into(),
                hosts_up: 1
            }
        );
        assert_eq!(t.get(), 20);
    }

    #[test]
    fn the_battery_watch_keeps_the_pis_reserve() {
        let mut w = BatteryWatch::new(20);
        let at = |r: u32| {
            Some(Battery {
                runtime_secs: Some(r),
                low_or_fsd: true,
                offdelay_secs: Some(20),
            })
        };
        // reserve: 30 s halt + 20 s off-delay + 20 s margin = 70 s
        assert_eq!(w.check(at(71)), None);
        assert!(w.check(at(70)).unwrap().contains("reserve (70 s)"));
        // the larger off-delay wins: the UPS says 60 s
        let mut w = BatteryWatch::new(20);
        let b = Some(Battery {
            runtime_secs: Some(100),
            low_or_fsd: true,
            offdelay_secs: Some(60),
        });
        assert!(w.check(b).is_some());
    }

    #[test]
    fn the_battery_watch_assumes_the_worst_without_a_reading() {
        // the UPS answers but has no runtime while LB/FSD is set: stop now
        let mut w = BatteryWatch::new(20);
        let no_runtime = |low_or_fsd| {
            Some(Battery {
                runtime_secs: None,
                low_or_fsd,
                offdelay_secs: None,
            })
        };
        assert!(w.check(no_runtime(true)).is_some());
        // no runtime, but no LB/FSD either (e.g. on mains): keep waiting
        assert_eq!(w.check(no_runtime(false)), None);
        // upsd silent: one miss is a hiccup, two in a row stop the wait
        assert_eq!(w.check(None), None);
        assert!(w.check(None).is_some());
        // a good reading in between resets the count
        let mut w = BatteryWatch::new(20);
        assert_eq!(w.check(None), None);
        assert_eq!(w.check(full()), None);
        assert_eq!(w.check(None), None);
    }

    #[test]
    fn upsc_output_is_parsed() {
        let b = parse_upsc(
            "battery.charge: 36\nbattery.runtime: 522\nups.delay.shutdown: 20\nups.status: OB DISCHRG LB\n",
        );
        assert_eq!(
            b,
            Battery {
                runtime_secs: Some(522),
                low_or_fsd: true,
                offdelay_secs: Some(20),
            }
        );
        let b = parse_upsc("ups.status: OL CHRG\n");
        assert_eq!(b, Battery::default());
        assert!(parse_upsc("ups.status: FSD OB\n").low_or_fsd);
    }

    fn hosts(dir: &Path, ips: &[&str], wait: u32) {
        HostsFile {
            hosts: ips
                .iter()
                .map(|ip| Host {
                    name: "h".into(),
                    ip: ip.to_string(),
                })
                .collect(),
            final_wait_secs: wait,
            ..HostsFile::default()
        }
        .save(dir)
        .unwrap();
    }

    /// `run_with` on a fake clock; returns the seconds it waited.
    fn run_fake(
        sh: &FakeShell,
        dir: &Path,
        battery: &mut dyn FnMut(u64) -> Option<Battery>,
    ) -> u64 {
        let t = Cell::new(0u64);
        run_with(
            sh,
            dir,
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
            &mut || battery(t.get()),
        )
        .unwrap();
        t.get()
    }

    fn last_log(dir: &Path) -> LogEntry {
        rackscreen_app::power_files::read_log(dir, 10)
            .unwrap()
            .pop()
            .unwrap()
    }

    #[test]
    fn run_logs_and_powers_off() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 30);
        let sh = FakeShell::new();
        // ping fails: the host is already dark
        sh.respond("ping", Output::fail(1, ""));
        run_fake(&sh, dir.path(), &mut |_| full());
        assert!(sh.called("ping -c 1 -W 1 -- 192.168.0.9"));
        assert!(sh.called("systemctl poweroff"));
        let log = last_log(dir.path());
        assert_eq!(log.kind, "hosts_off");
        assert_eq!(log.secs, Some(0));
    }

    #[test]
    fn a_draining_battery_powers_the_pi_off_before_the_hosts_are_dark() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 180);
        let sh = FakeShell::new();
        // the host never goes dark; the battery loses 5 s of runtime a second
        sh.respond("ping", Output::ok(""));
        let waited = run_fake(&sh, dir.path(), &mut |t| {
            Some(Battery {
                runtime_secs: Some(200u64.saturating_sub(5 * t) as u32),
                low_or_fsd: true,
                offdelay_secs: Some(20),
            })
        });
        // 200 - 5 t <= 70 from t = 26 s; checked every 2 s
        assert_eq!(waited, 26);
        assert!(sh.called("systemctl poweroff"));
        let log = last_log(dir.path());
        assert_eq!(log.kind, "note");
        assert!(
            log.text
                .contains("powering off with 1 hosts still answering"),
            "{}",
            log.text
        );
    }

    #[test]
    fn a_silent_upsd_on_a_shutdown_does_not_hold_the_pi_up() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 180);
        let sh = FakeShell::new();
        sh.respond("ping", Output::ok(""));
        let waited = run_fake(&sh, dir.path(), &mut |_| None);
        assert_eq!(waited, 2);
        assert!(last_log(dir.path()).text.contains("no battery reading"));
    }

    #[test]
    fn upsc_reads_the_target_from_the_hosts_file() {
        let dir = tempfile::tempdir().unwrap();
        HostsFile {
            upsc: "ups1@10.0.0.2:3493".into(),
            ..HostsFile::default()
        }
        .save(dir.path())
        .unwrap();
        let sh = FakeShell::new();
        sh.respond(
            "upsc",
            Output::ok("battery.runtime: 10\nups.status: OB LB\n"),
        );
        run(&sh, dir.path()).unwrap();
        assert!(sh.called("upsc ups1@10.0.0.2:3493"), "{:?}", sh.calls());
        assert!(sh.called("systemctl poweroff"));
        // anything that could pass as an option falls back to the default
        let bad = HostsFile {
            upsc: "-h".into(),
            ..HostsFile::default()
        };
        assert_eq!(upsc_target(Some(&bad)), DEFAULT_UPSC);
        let bad = HostsFile {
            upsc: "apc@host; rm -rf /".into(),
            ..HostsFile::default()
        };
        assert_eq!(upsc_target(Some(&bad)), DEFAULT_UPSC);
    }

    #[test]
    fn one_lost_ping_does_not_count_as_dark() {
        let t = Cell::new(0u64);
        let got = wait_dark(
            &["a".into()],
            Duration::from_secs(180),
            // a drops one packet at 0 s, answers at 2 s, goes dark at 4 s
            &mut |_| t.get() == 2,
            &mut || None,
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(got, Waited::Dark(4));
    }

    #[test]
    fn an_empty_host_list_waits_the_full_limit() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &[], 30);
        let sh = FakeShell::new();
        assert_eq!(run_fake(&sh, dir.path(), &mut |_| full()), 30);
        assert!(!sh.called("ping"));
        assert!(sh.called("systemctl poweroff"));
        let log = last_log(dir.path());
        assert_eq!(log.kind, "note");
        assert_eq!(log.secs, None);
    }

    #[test]
    fn an_empty_host_list_still_watches_the_battery() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &[], 180);
        let sh = FakeShell::new();
        let waited = run_fake(&sh, dir.path(), &mut |t| {
            Some(Battery {
                runtime_secs: Some(if t < 10 { 500 } else { 60 }),
                low_or_fsd: true,
                offdelay_secs: Some(20),
            })
        });
        assert_eq!(waited, 10);
    }

    #[test]
    fn no_hosts_file_waits_the_default_and_watches_the_battery() {
        let dir = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        assert_eq!(run_fake(&sh, dir.path(), &mut |_| full()), 180);
        let waited = run_fake(&sh, dir.path(), &mut |t| {
            Some(Battery {
                runtime_secs: Some(if t < 40 { 500 } else { 60 }),
                low_or_fsd: true,
                offdelay_secs: None,
            })
        });
        assert_eq!(waited, 40);
    }

    #[test]
    fn the_final_wait_is_held_to_30_to_900_s() {
        let dir = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        hosts(dir.path(), &[], 0);
        assert_eq!(run_fake(&sh, dir.path(), &mut |_| full()), 30);
        hosts(dir.path(), &[], u32::MAX);
        assert_eq!(run_fake(&sh, dir.path(), &mut |_| full()), 900);
    }

    #[test]
    fn entries_that_are_not_ip_addresses_are_never_pinged() {
        let dir = tempfile::tempdir().unwrap();
        hosts(
            dir.path(),
            &["-f", "192.168.0.9", "nas.local", "", "fd7a::1"],
            30,
        );
        let sh = FakeShell::new();
        sh.respond("ping", Output::fail(1, ""));
        run_fake(&sh, dir.path(), &mut |_| full());
        let pings: Vec<String> = sh
            .calls()
            .into_iter()
            .filter(|c| c.starts_with("ping"))
            .collect();
        assert!(
            pings
                .iter()
                .all(|c| c.ends_with("-- 192.168.0.9") || c.ends_with("-- fd7a::1")),
            "{pings:?}"
        );
        assert!(sh.called("ping -c 1 -W 1 -- fd7a::1"));
        assert!(last_log(dir.path()).text.contains("all 2 hosts dark"));
        // only bad entries: nothing to watch, the full wait
        hosts(dir.path(), &["-f"], 30);
        let sh = FakeShell::new();
        assert_eq!(run_fake(&sh, dir.path(), &mut |_| full()), 30);
        assert!(!sh.called("ping"));
    }

    #[test]
    fn a_symlinked_log_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 30);
        let target = other.path().join("target");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, dir.path().join(LOG_FILE)).unwrap();
        let sh = FakeShell::new();
        sh.respond("ping", Output::fail(1, ""));
        run_fake(&sh, dir.path(), &mut |_| full());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        assert!(std::fs::symlink_metadata(dir.path().join(LOG_FILE))
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(sh.called("systemctl poweroff"));
    }

    #[test]
    fn run_writes_the_entry_to_the_log_file() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 30);
        let sh = FakeShell::new();
        sh.respond("ping", Output::fail(1, ""));
        run_fake(&sh, dir.path(), &mut |_| full());
        let text = std::fs::read_to_string(dir.path().join(LOG_FILE)).unwrap();
        assert!(text.contains("\"hosts_off\""), "{text}");
        assert!(text.contains("all 1 hosts dark after 0 s"), "{text}");
    }
}
