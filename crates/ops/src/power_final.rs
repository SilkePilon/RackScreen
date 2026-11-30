//! `rackscreen power-final`: NUT's SHUTDOWNCMD on the RackScreen Pi. Waits until every other machine on the UPS stops answering ping, logs how long that took, then powers the Pi off.

use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::Result;
use rackscreen_app::power_files::{append_log, unix_now, Host, HostsFile, LogEntry, LOG_FILE};

use crate::shell::Shell;

const STEP: Duration = Duration::from_secs(2);
/// Without a hosts file: how long to wait before powering off anyway.
const DEFAULT_WAIT: Duration = Duration::from_secs(180);

/// Seconds until no host in `hosts` answers, or `None` once `max` passed.
pub fn wait_dark(
    hosts: &[String],
    max: Duration,
    alive: &mut dyn FnMut(&str) -> bool,
    sleep: &mut dyn FnMut(Duration),
    elapsed: &mut dyn FnMut() -> Duration,
) -> Option<u32> {
    let mut up: Vec<String> = hosts.to_vec();
    loop {
        up.retain(|h| alive(h));
        let t = elapsed();
        if up.is_empty() {
            return Some(t.as_secs() as u32);
        }
        if t >= max {
            return None;
        }
        sleep(STEP);
    }
}

/// We run as root: a log file we just created would be root-owned and the
/// service could no longer append to it. Give it to whoever owns the state
/// directory. Best effort; never blocks the power-off.
fn hand_log_to_dir_owner(state_dir: &Path) {
    use std::os::unix::fs::MetadataExt;
    if let Ok(m) = std::fs::metadata(state_dir) {
        let _ = std::os::unix::fs::chown(state_dir.join(LOG_FILE), Some(m.uid()), Some(m.gid()));
    }
}

pub fn run(sh: &dyn Shell, state_dir: &Path) -> Result<()> {
    let file = HostsFile::load(state_dir).ok().flatten();
    let (hosts, max) = match &file {
        Some(f) => (
            f.hosts
                .iter()
                .map(|h: &Host| h.ip.clone())
                .collect::<Vec<_>>(),
            Duration::from_secs(f.final_wait_secs as u64),
        ),
        None => (Vec::new(), DEFAULT_WAIT),
    };
    let start = Instant::now();
    if file.is_none() {
        // nothing to watch: give the other machines the default time
        std::thread::sleep(max);
    } else {
        let got = wait_dark(
            &hosts,
            max,
            &mut |ip| {
                sh.run("ping", &["-c", "1", "-W", "1", ip])
                    .map(|o| o.success())
                    .unwrap_or(false)
            },
            &mut |d| std::thread::sleep(d),
            &mut || start.elapsed(),
        );
        let (secs, text) = match got {
            Some(s) => (s, format!("all {} hosts dark after {s} s", hosts.len())),
            None => (
                max.as_secs() as u32,
                format!(
                    "hosts still answering after {} s; powering off anyway",
                    max.as_secs()
                ),
            ),
        };
        // the log is best effort: never block the power-off on it
        let _ = append_log(
            state_dir,
            &LogEntry {
                unix: unix_now(),
                kind: if got.is_some() {
                    "hosts_off".into()
                } else {
                    "note".into()
                },
                text,
                secs: got.map(|_| secs),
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
    fn run_leaves_the_log_file_in_place() {
        // As root the log is handed to the state dir's owner; here we can
        // only check the file is there and nothing failed on the way.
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
        sh.respond("ping", Output::fail(1, ""));
        run(&sh, dir.path()).unwrap();
        let log = dir.path().join(rackscreen_app::power_files::LOG_FILE);
        assert!(log.exists());
        assert_eq!(owner_of(&log), owner_of(dir.path()));
    }

    fn owner_of(p: &Path) -> (u32, u32) {
        use std::os::unix::fs::MetadataExt;
        let m = std::fs::metadata(p).unwrap();
        (m.uid(), m.gid())
    }
}
