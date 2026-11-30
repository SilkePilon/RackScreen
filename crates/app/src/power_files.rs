//! Files the power controller, the web UI and the root helpers share in /var/lib/rackscreen.

use std::io::Write;
use std::path::Path;

use anyhow::{Context, Result};
use rackscreen_core::power::{Discharge, Measured};
use serde::{Deserialize, Serialize};

pub const STATE_DIR: &str = "/var/lib/rackscreen";
pub const NUT_FILE: &str = "nut.json";
pub const TOKEN_FILE: &str = "power-token";
pub const RESTORE_FILE: &str = "power-restore.json";
pub const LOG_FILE: &str = "power-log.jsonl";
pub const HOSTS_FILE: &str = "power-hosts.json";
/// RackScreen's NUT user (`actions = FSD`).
pub const NUT_USER: &str = "rackscreen";
/// The user every secondary `upsmon` logs in as.
pub const SECONDARY_USER: &str = "secondary";
/// The log is cut back to this many lines once it passes 1 MiB.
const LOG_KEEP: usize = 2000;
const LOG_MAX_BYTES: u64 = 1 << 20;

pub fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Option<T>> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(
            serde_json::from_slice(&b).with_context(|| format!("parse {}", path.display()))?,
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("read {}", path.display())),
    }
}

/// Written by `rackscreen nut-setup`; readable by the service user only.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NutSecrets {
    pub rackscreen_password: String,
    pub secondary_password: String,
}

impl NutSecrets {
    pub fn load(dir: &Path) -> Result<Option<NutSecrets>> {
        read_json(&dir.join(NUT_FILE))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Host {
    pub name: String,
    pub ip: String,
}

/// What `power-final` waits for: written by the controller, read as root.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostsFile {
    pub hosts: Vec<Host>,
    pub final_wait_secs: u32,
}

impl HostsFile {
    pub fn load(dir: &Path) -> Result<Option<HostsFile>> {
        read_json(&dir.join(HOSTS_FILE))
    }

    pub fn save(&self, dir: &Path) -> Result<()> {
        let path = dir.join(HOSTS_FILE);
        let tmp = dir.join(format!("{HOSTS_FILE}.tmp"));
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)
            .with_context(|| format!("write {}", tmp.display()))?;
        std::fs::rename(&tmp, &path).with_context(|| format!("rename to {}", path.display()))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LogEntry {
    pub unix: i64,
    pub kind: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secs: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discharge: Option<Discharge>,
}

pub fn append_log(dir: &Path, e: &LogEntry) -> Result<()> {
    let path = dir.join(LOG_FILE);
    if std::fs::metadata(&path)
        .map(|m| m.len() > LOG_MAX_BYTES)
        .unwrap_or(false)
    {
        let keep = read_log(dir, LOG_KEEP)?;
        let mut text = String::new();
        for k in &keep {
            text.push_str(&serde_json::to_string(k)?);
            text.push('\n');
        }
        std::fs::write(&path, text).with_context(|| format!("trim {}", path.display()))?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .with_context(|| format!("open {}", path.display()))?;
    writeln!(f, "{}", serde_json::to_string(e)?).context("append power log")
}

/// The newest `max` entries, oldest first; unreadable lines are skipped.
pub fn read_log(dir: &Path, max: usize) -> Result<Vec<LogEntry>> {
    let text = match std::fs::read_to_string(dir.join(LOG_FILE)) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e).context("read power log"),
    };
    let all: Vec<LogEntry> = text
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    let skip = all.len().saturating_sub(max);
    Ok(all.into_iter().skip(skip).collect())
}

pub fn measured(entries: &[LogEntry]) -> Measured {
    let newest = |kind: &str| {
        entries
            .iter()
            .rev()
            .find(|e| e.kind == kind)
            .and_then(|e| e.secs)
    };
    Measured {
        app_stop_secs: newest("app_stop"),
        hosts_off_secs: newest("hosts_off"),
        discharge: entries.iter().filter_map(|e| e.discharge).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::power::Discharge;

    fn entry(kind: &str, secs: Option<u32>) -> LogEntry {
        LogEntry {
            unix: 1,
            kind: kind.into(),
            text: kind.into(),
            secs,
            discharge: None,
        }
    }

    #[test]
    fn log_round_trip_skips_bad_lines_and_caps() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..5 {
            append_log(dir.path(), &entry("note", Some(i))).unwrap();
        }
        std::fs::OpenOptions::new()
            .append(true)
            .open(dir.path().join(LOG_FILE))
            .and_then(|mut f| std::io::Write::write_all(&mut f, b"not json\n"))
            .unwrap();
        let all = read_log(dir.path(), 100).unwrap();
        assert_eq!(all.len(), 5);
        assert_eq!(all[0].secs, Some(0));
        let last2 = read_log(dir.path(), 2).unwrap();
        assert_eq!(
            last2.iter().map(|e| e.secs).collect::<Vec<_>>(),
            vec![Some(3), Some(4)]
        );
        assert!(read_log(&dir.path().join("missing"), 10)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn measured_takes_the_newest_numbers() {
        let mut d = entry("discharge", None);
        d.discharge = Some(Discharge {
            load_w: 63.0,
            pct_per_min: 4.0,
        });
        let log = vec![
            entry("app_stop", Some(100)),
            entry("hosts_off", Some(80)),
            d,
            entry("app_stop", Some(140)),
        ];
        let m = measured(&log);
        assert_eq!(m.app_stop_secs, Some(140));
        assert_eq!(m.hosts_off_secs, Some(80));
        assert_eq!(
            m.discharge,
            vec![Discharge {
                load_w: 63.0,
                pct_per_min: 4.0
            }]
        );
    }

    #[test]
    fn secrets_and_hosts_files() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(NutSecrets::load(dir.path()).unwrap(), None);
        std::fs::write(
            dir.path().join(NUT_FILE),
            r#"{"rackscreen_password":"a","secondary_password":"b"}"#,
        )
        .unwrap();
        assert_eq!(
            NutSecrets::load(dir.path())
                .unwrap()
                .unwrap()
                .secondary_password,
            "b"
        );
        let h = HostsFile {
            hosts: vec![Host {
                name: "a".into(),
                ip: "192.168.0.9".into(),
            }],
            final_wait_secs: 180,
        };
        h.save(dir.path()).unwrap();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(h));
    }
}
