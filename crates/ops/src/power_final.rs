//! `rackscreen power-final`: NUT's SHUTDOWNCMD on the RackScreen Pi. Waits until every other machine on the UPS stops answering ping, logs how long that took, then powers the Pi off. It never waits past the battery: once the UPS reports only the Pi's halt plus the off-delay (and a margin) of runtime, or says LB without a runtime, it powers off at once. Without a battery reading it waits for the hosts, bounded by `final_wait_secs`.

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
/// What `upsc` said about the battery.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Battery {
    pub runtime_secs: Option<u32>,
    /// `ups.status` holds `LB`: the UPS itself says the battery is low.
    pub low_battery: bool,
    /// `ups.status` holds `FSD`.
    pub fsd: bool,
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
            // negative, NaN or infinite is impossible: no value, never 0
            .filter(|v| v.is_finite() && *v >= 0.0)
            .map(|v| v as u32)
    };
    let status: Vec<&str> = get("ups.status").unwrap_or("").split_whitespace().collect();
    Battery {
        runtime_secs: secs("battery.runtime"),
        low_battery: status.contains(&"LB"),
        fsd: status.contains(&"FSD"),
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
/// Only a reading that says so stops the wait: when the Pi powers off, the
/// UPS cuts every machine about `offdelay` seconds later, so stopping early
/// on a guess would cut nodes that are still shutting down.
pub struct BatteryWatch {
    /// `power.ups_offdelay_secs` from the hosts file.
    offdelay_secs: u32,
    /// Why the battery could not be read, the first time.
    unavailable: Option<String>,
}

impl BatteryWatch {
    pub fn new(offdelay_secs: u32) -> BatteryWatch {
        BatteryWatch {
            offdelay_secs,
            unavailable: None,
        }
    }

    /// Why the battery could not be read, the first time it could not.
    pub fn unavailable(&self) -> Option<&str> {
        self.unavailable.as_deref()
    }

    fn note_unavailable(&mut self, why: String) {
        if self.unavailable.is_none() {
            eprintln!(
                "power-final: battery check unavailable ({why}); waiting for the hosts up to final_wait_secs"
            );
            self.unavailable = Some(why);
        }
    }

    /// `Some(why)` when the Pi must power off now:
    /// - a runtime at or below the Pi's reserve;
    /// - no runtime, but the UPS itself says `LB`.
    ///
    /// Anything else (no runtime with only `FSD`, upsc missing, upsd down
    /// or silent) keeps waiting, bounded by `final_wait_secs`.
    pub fn check(&mut self, reading: Result<Battery, String>) -> Option<String> {
        match reading {
            Ok(Battery {
                runtime_secs: Some(r),
                offdelay_secs,
                ..
            }) => {
                let offdelay = self.offdelay_secs.max(offdelay_secs.unwrap_or(0));
                let reserve = battery_reserve_secs(offdelay);
                (r <= reserve).then(|| {
                    format!("battery runtime {r} s is down to the Pi's reserve ({reserve} s)")
                })
            }
            Ok(b) if b.low_battery => {
                Some("the UPS says battery low (LB) and reports no runtime".into())
            }
            Ok(_) => {
                self.note_unavailable("the UPS reports no battery.runtime".into());
                None
            }
            Err(e) => {
                self.note_unavailable(e);
                None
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

/// Where the distributions put `upsc`: Debian 13, Fedora and Raspberry Pi
/// OS on trixie in /usr/bin, Debian 12 in /bin. Never looked up on PATH:
/// upsmon's SHUTDOWNCMD runs with whatever environment upsmon has.
pub const UPSC_PATHS: [&str; 2] = ["/usr/bin/upsc", "/bin/upsc"];
/// One `upsc` call; a hung upsd must not hold power-final up.
const UPSC_TIMEOUT: Duration = Duration::from_secs(5);

/// The first of [`UPSC_PATHS`] that exists.
pub fn find_upsc(exists: &dyn Fn(&Path) -> bool) -> Option<&'static str> {
    UPSC_PATHS.into_iter().find(|p| exists(Path::new(p)))
}

/// Runs `program args` and parses its output as `upsc`'s, or says why
/// there is no reading. Killed after `timeout`.
pub fn read_upsc_with(program: &str, args: &[&str], timeout: Duration) -> Result<Battery, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("cannot run {program}: {e}"))?;
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) if start.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "{program} did not answer within {} s",
                    timeout.as_secs_f32()
                ));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Err(format!("wait for {program}: {e}")),
        }
    };
    let mut out = String::new();
    if let Some(mut o) = child.stdout.take() {
        let _ = o.read_to_string(&mut out);
    }
    if !status.success() {
        return Err(format!("{program} failed ({status})"));
    }
    Ok(parse_upsc(&out))
}

pub fn run(sh: &dyn Shell, state_dir: &Path) -> Result<()> {
    let start = Instant::now();
    let file = HostsFile::load(state_dir).ok().flatten();
    let target = upsc_target(file.as_ref());
    let upsc = find_upsc(&|p| p.exists());
    run_with(
        sh,
        state_dir,
        &mut |d| std::thread::sleep(d),
        &mut || start.elapsed(),
        &mut || match upsc {
            Some(p) => read_upsc_with(p, &[&target], UPSC_TIMEOUT),
            None => Err(format!("upsc not found ({})", UPSC_PATHS.join(", "))),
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
    read_battery: &mut dyn FnMut() -> Result<Battery, String>,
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
    let text = match watch.unavailable() {
        Some(why) => format!("{text} (battery check unavailable: {why})"),
        None => text,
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

    fn full() -> Result<Battery, String> {
        Ok(Battery {
            runtime_secs: Some(1500),
            fsd: true,
            offdelay_secs: Some(20),
            ..Battery::default()
        })
    }

    /// The UPS on battery with `runtime` left, FSD set (the armed path).
    fn at(runtime: u32) -> Result<Battery, String> {
        Ok(Battery {
            runtime_secs: Some(runtime),
            fsd: true,
            offdelay_secs: Some(20),
            ..Battery::default()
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
        // reserve: 30 s halt + 20 s off-delay + 20 s margin = 70 s
        assert_eq!(w.check(at(71)), None);
        assert!(w.check(at(70)).unwrap().contains("reserve (70 s)"));
        // the larger off-delay wins: the UPS says 60 s
        let mut w = BatteryWatch::new(20);
        let b = Ok(Battery {
            runtime_secs: Some(100),
            offdelay_secs: Some(60),
            ..Battery::default()
        });
        assert!(w.check(b).is_some());
        assert_eq!(w.unavailable(), None);
    }

    #[test]
    fn low_battery_without_a_runtime_stops_the_wait() {
        let mut w = BatteryWatch::new(20);
        let lb = Ok(Battery {
            low_battery: true,
            fsd: true,
            ..Battery::default()
        });
        assert!(w.check(lb).unwrap().contains("LB"));
    }

    #[test]
    fn fsd_alone_without_a_runtime_keeps_waiting() {
        let mut w = BatteryWatch::new(20);
        let fsd = || {
            Ok(Battery {
                fsd: true,
                ..Battery::default()
            })
        };
        for _ in 0..10 {
            assert_eq!(w.check(fsd()), None);
        }
        assert_eq!(w.unavailable(), Some("the UPS reports no battery.runtime"));
    }

    #[test]
    fn a_failed_read_keeps_waiting_and_remembers_the_first_reason() {
        let mut w = BatteryWatch::new(20);
        for _ in 0..10 {
            assert_eq!(w.check(Err("upsc not found".into())), None);
        }
        assert_eq!(w.check(Err("upsd down".into())), None);
        assert_eq!(w.unavailable(), Some("upsc not found"));
        // a good reading later still counts
        assert!(w.check(at(10)).is_some());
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
                low_battery: true,
                fsd: false,
                offdelay_secs: Some(20),
            }
        );
        let b = parse_upsc("ups.status: OL CHRG\n");
        assert_eq!(b, Battery::default());
        let b = parse_upsc("ups.status: FSD OB\n");
        assert!(b.fsd && !b.low_battery);
        // an impossible runtime is no runtime, not 0 (which would stop the wait)
        for bad in ["-1", "-0.5", "nan", "inf", "lots"] {
            let b = parse_upsc(&format!("battery.runtime: {bad}\nups.status: OB FSD\n"));
            assert_eq!(b.runtime_secs, None, "{bad}");
            let mut w = BatteryWatch::new(20);
            assert_eq!(w.check(Ok(b)), None, "{bad}");
        }
        assert_eq!(parse_upsc("ups.delay.shutdown: -20\n").offdelay_secs, None);
        assert_eq!(parse_upsc("battery.runtime: 0\n").runtime_secs, Some(0));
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
        battery: &mut dyn FnMut(u64) -> Result<Battery, String>,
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
            at(200u64.saturating_sub(5 * t) as u32)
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
    fn without_a_battery_reading_power_final_waits_for_the_hosts() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 180);
        let sh = FakeShell::new();
        // the host keeps answering; upsc cannot be run at all
        let waited = run_fake(&sh, dir.path(), &mut |_| {
            Err("upsc not found (/usr/bin/upsc, /bin/upsc)".into())
        });
        assert_eq!(waited, 180, "bounded by final_wait_secs only");
        let log = last_log(dir.path());
        assert!(
            log.text
                .contains("battery check unavailable: upsc not found"),
            "{}",
            log.text
        );
        assert_eq!(log.text.matches("unavailable").count(), 1, "{}", log.text);
        // the same with FSD set and no runtime: the hosts still get their time
        let sh = FakeShell::new();
        sh.respond("ping", Output::fail(1, ""));
        let waited = run_fake(&sh, dir.path(), &mut |_| {
            Ok(Battery {
                fsd: true,
                ..Battery::default()
            })
        });
        assert_eq!(waited, 2, "stops when the hosts are dark, not before");
        assert_eq!(last_log(dir.path()).kind, "hosts_off");
    }

    #[test]
    fn low_battery_without_a_runtime_powers_the_pi_off() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &["192.168.0.9"], 180);
        let sh = FakeShell::new();
        sh.respond("ping", Output::ok(""));
        let waited = run_fake(&sh, dir.path(), &mut |t| {
            Ok(Battery {
                low_battery: t >= 30,
                fsd: true,
                ..Battery::default()
            })
        });
        assert_eq!(waited, 30);
        assert!(last_log(dir.path())
            .text
            .contains("powering off with 1 hosts"));
    }

    #[test]
    fn upsc_is_found_by_absolute_path_only() {
        assert_eq!(find_upsc(&|_| true), Some("/usr/bin/upsc"));
        assert_eq!(
            find_upsc(&|p| p == Path::new("/bin/upsc")),
            Some("/bin/upsc")
        );
        assert_eq!(find_upsc(&|_| false), None);
    }

    #[test]
    fn upsc_runs_are_parsed_bounded_and_failures_explained() {
        let ok = read_upsc_with(
            "/bin/sh",
            &[
                "-c",
                "echo 'battery.runtime: 300'; echo 'ups.status: OB LB'",
            ],
            Duration::from_secs(5),
        )
        .unwrap();
        assert_eq!(ok.runtime_secs, Some(300));
        assert!(ok.low_battery);
        let e = read_upsc_with("/bin/sh", &["-c", "exit 1"], Duration::from_secs(5)).unwrap_err();
        assert!(e.contains("failed"), "{e}");
        let t = Instant::now();
        let e =
            read_upsc_with("/bin/sh", &["-c", "sleep 10"], Duration::from_millis(200)).unwrap_err();
        assert!(e.contains("did not answer"), "{e}");
        assert!(t.elapsed() < Duration::from_secs(3));
        let e = read_upsc_with("/nonexistent/upsc", &[], Duration::from_secs(1)).unwrap_err();
        assert!(e.contains("cannot run"), "{e}");
    }

    #[test]
    fn the_upsc_target_comes_from_the_hosts_file() {
        let good = HostsFile {
            upsc: "ups1@10.0.0.2:3493".into(),
            ..HostsFile::default()
        };
        assert_eq!(upsc_target(Some(&good)), "ups1@10.0.0.2:3493");
        assert_eq!(upsc_target(None), DEFAULT_UPSC);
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
        let waited = run_fake(&sh, dir.path(), &mut |t| at(if t < 10 { 500 } else { 60 }));
        assert_eq!(waited, 10);
    }

    #[test]
    fn no_hosts_file_waits_the_default_and_watches_the_battery() {
        let dir = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        assert_eq!(run_fake(&sh, dir.path(), &mut |_| full()), 180);
        let waited = run_fake(&sh, dir.path(), &mut |t| at(if t < 40 { 500 } else { 60 }));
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
