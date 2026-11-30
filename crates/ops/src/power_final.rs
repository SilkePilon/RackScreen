//! `rackscreen power-final`: NUT's SHUTDOWNCMD on the RackScreen Pi. Waits until every other machine on the UPS stops answering ping, logs how long that took, then powers the Pi off.

use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::Result;
use rackscreen_app::power_files::{append_log, unix_now, Host, HostsFile, LogEntry, LOG_FILE};

use crate::shell::Shell;

const STEP: Duration = Duration::from_secs(2);
/// Without a hosts file: how long to wait before powering off anyway.
const DEFAULT_WAIT: Duration = Duration::from_secs(180);
/// Failed pings in a row before a host counts as dark.
const MISSES: u32 = 2;

/// Seconds until no host in `hosts` answers, or `None` once `max` passed.
/// A host is dark after `MISSES` failed pings in a row (one lost packet is
/// not enough); its time is that of the first of those misses.
pub fn wait_dark(
    hosts: &[String],
    max: Duration,
    alive: &mut dyn FnMut(&str) -> bool,
    sleep: &mut dyn FnMut(Duration),
    elapsed: &mut dyn FnMut() -> Duration,
) -> Option<u32> {
    // (host, misses in a row, time of the first of them)
    let mut up: Vec<(String, u32, Duration)> = hosts
        .iter()
        .map(|h| (h.clone(), 0, Duration::ZERO))
        .collect();
    let mut dark_at = Duration::ZERO;
    loop {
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
        if up.is_empty() {
            return Some(dark_at.as_secs() as u32);
        }
        if t >= max {
            return None;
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

pub fn run(sh: &dyn Shell, state_dir: &Path) -> Result<()> {
    let start = Instant::now();
    run_with(sh, state_dir, &mut |d| std::thread::sleep(d), &mut || {
        start.elapsed()
    })
}

/// `run` with the clock injected, so tests never wait for real.
pub fn run_with(
    sh: &dyn Shell,
    state_dir: &Path,
    sleep: &mut dyn FnMut(Duration),
    elapsed: &mut dyn FnMut() -> Duration,
) -> Result<()> {
    let file = HostsFile::load(state_dir).ok().flatten();
    let max = file.as_ref().map_or(DEFAULT_WAIT, |f| {
        Duration::from_secs(f.final_wait_secs as u64)
    });
    let hosts: Vec<String> = file
        .iter()
        .flat_map(|f| f.hosts.iter().map(|h: &Host| h.ip.clone()))
        .collect();
    let (kind, text, secs) = if hosts.is_empty() {
        // nothing to watch: give the other machines the full time
        sleep(max);
        (
            "note",
            format!("no hosts to watch; waited {} s", max.as_secs()),
            None,
        )
    } else {
        let got = wait_dark(
            &hosts,
            max,
            &mut |ip| {
                sh.run("ping", &["-c", "1", "-W", "1", ip])
                    .map(|o| o.success())
                    .unwrap_or(false)
            },
            sleep,
            elapsed,
        );
        match got {
            Some(s) => (
                "hosts_off",
                format!("all {} hosts dark after {s} s", hosts.len()),
                Some(s),
            ),
            // a timeout is a note, so it never feeds a too-short measurement
            None => (
                "note",
                format!(
                    "hosts still answering after {} s; powering off anyway",
                    max.as_secs()
                ),
                None,
            ),
        }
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
    use std::cell::Cell;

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
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(got, Some(40));
        assert!(pings > 2);
    }

    #[test]
    fn gives_up_at_the_limit() {
        let t = Cell::new(0u64);
        let got = wait_dark(
            &["a".into()],
            Duration::from_secs(30),
            &mut |_| true,
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(got, None);
        assert!(t.get() >= 30);
    }

    #[test]
    fn run_logs_and_powers_off() {
        let dir = tempfile::tempdir().unwrap();
        HostsFile {
            hosts: vec![Host {
                name: "a".into(),
                ip: "192.168.0.9".into(),
            }],
            final_wait_secs: 30,
        }
        .save(dir.path())
        .unwrap();
        let sh = FakeShell::new();
        // ping fails: the host is already dark
        sh.respond("ping", Output::fail(1, ""));
        run(&sh, dir.path()).unwrap();
        assert!(sh.called("ping -c 1 -W 1 192.168.0.9"));
        assert!(sh.called("systemctl poweroff"));
        let log = rackscreen_app::power_files::read_log(dir.path(), 10).unwrap();
        assert_eq!(log.last().unwrap().kind, "hosts_off");
        assert_eq!(log.last().unwrap().secs, Some(0));
    }

    #[test]
    fn one_lost_ping_does_not_count_as_dark() {
        let t = Cell::new(0u64);
        let got = wait_dark(
            &["a".into()],
            Duration::from_secs(180),
            // a drops one packet at 0 s, answers at 2 s, goes dark at 4 s
            &mut |_| t.get() == 2,
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        );
        assert_eq!(got, Some(4));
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
        }
        .save(dir)
        .unwrap();
    }

    #[test]
    fn an_empty_host_list_waits_the_full_limit() {
        let dir = tempfile::tempdir().unwrap();
        hosts(dir.path(), &[], 30);
        let sh = FakeShell::new();
        let t = Cell::new(0u64);
        run_with(
            &sh,
            dir.path(),
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        )
        .unwrap();
        assert_eq!(t.get(), 30);
        assert!(!sh.called("ping"));
        assert!(sh.called("systemctl poweroff"));
        let log = rackscreen_app::power_files::read_log(dir.path(), 10).unwrap();
        assert_eq!(log.last().unwrap().kind, "note");
        assert_eq!(log.last().unwrap().secs, None);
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
        let t = Cell::new(0u64);
        run_with(
            &sh,
            dir.path(),
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        )
        .unwrap();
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
        let t = Cell::new(0u64);
        run_with(
            &sh,
            dir.path(),
            &mut |d| t.set(t.get() + d.as_secs()),
            &mut || Duration::from_secs(t.get()),
        )
        .unwrap();
        let text = std::fs::read_to_string(dir.path().join(LOG_FILE)).unwrap();
        assert!(text.contains("\"hosts_off\""), "{text}");
        assert!(text.contains("all 1 hosts dark after 0 s"), "{text}");
    }
}
