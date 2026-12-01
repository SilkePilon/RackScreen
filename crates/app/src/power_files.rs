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
/// Written by `nut-setup` only after NUT restarted with its settings.
pub const NUT_STAMP_FILE: &str = "nut-setup.ok";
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

/// What the last successful `nut-setup` applied.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NutStamp {
    pub unix: i64,
    pub ups: String,
    pub failsafe_charge_pct: u32,
    pub failsafe_runtime_secs: u32,
    pub offdelay_secs: u32,
    /// The live `SHUTDOWNCMD` in `upsmon.conf`, read back after the write.
    pub shutdowncmd: String,
}

impl NutStamp {
    pub fn load(dir: &Path) -> Result<Option<NutStamp>> {
        read_json(&dir.join(NUT_STAMP_FILE))
    }

    /// Checklist item 4: upsmon runs `power-final` at the end.
    pub fn runs_power_final(&self) -> bool {
        self.shutdowncmd
            .split_whitespace()
            .next()
            .is_some_and(|c| c.trim_matches('"').ends_with("rackscreen"))
            && self
                .shutdowncmd
                .split_whitespace()
                .nth(1)
                .is_some_and(|a| a.trim_matches('"') == "power-final")
    }
}

/// The one rule for "nut-setup has run" (the controller's checklist and
/// `GET /api/power/setup`): its secrets and the stamp it writes last, once
/// everything else succeeded, can both be read.
pub fn nut_setup_done(dir: &Path) -> bool {
    matches!(NutSecrets::load(dir), Ok(Some(_))) && matches!(NutStamp::load(dir), Ok(Some(_)))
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
    /// What `upsc` reads the battery from: `ups@host:port`.
    #[serde(default = "default_upsc")]
    pub upsc: String,
    /// `power.ups_offdelay_secs`, for the battery reserve.
    #[serde(default = "default_offdelay")]
    pub offdelay_secs: u32,
}

pub const DEFAULT_UPSC: &str = "apc@127.0.0.1:3493";

fn default_upsc() -> String {
    DEFAULT_UPSC.into()
}

fn default_offdelay() -> u32 {
    rackscreen_core::power::DEFAULT_OFFDELAY_SECS
}

impl Default for HostsFile {
    fn default() -> Self {
        HostsFile {
            hosts: Vec::new(),
            final_wait_secs: 180,
            upsc: default_upsc(),
            offdelay_secs: default_offdelay(),
        }
    }
}

/// `upsc`'s `ups@host:port` for a NUT server; an IPv6 host goes in brackets.
pub fn upsc_target(ups: &str, host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("{ups}@[{host}]:{port}")
    } else {
        format!("{ups}@{host}:{port}")
    }
}

impl HostsFile {
    pub fn load(dir: &Path) -> Result<Option<HostsFile>> {
        read_json(&dir.join(HOSTS_FILE))
    }

    /// Through a temp file, synced before the rename: a power cut never
    /// leaves a half-written or empty file.
    pub fn save(&self, dir: &Path) -> Result<()> {
        let path = dir.join(HOSTS_FILE);
        let tmp = dir.join(format!("{HOSTS_FILE}.tmp"));
        let written = std::fs::File::create(&tmp).and_then(|mut f| {
            f.write_all(&serde_json::to_vec_pretty(self)?)?;
            f.sync_all()
        });
        if let Err(e) = written {
            let _ = std::fs::remove_file(&tmp);
            return Err(e).with_context(|| format!("write {}", tmp.display()));
        }
        std::fs::rename(&tmp, &path).with_context(|| format!("rename to {}", path.display()))?;
        sync_dir(dir);
        Ok(())
    }
}

/// Makes a rename in `dir` durable. Best effort: the data itself is
/// already synced.
fn sync_dir(dir: &Path) {
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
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
    append_log_with(dir, e, LOG_MAX_BYTES, LOG_KEEP)
}

fn append_log_with(dir: &Path, e: &LogEntry, max_bytes: u64, keep: usize) -> Result<()> {
    let path = dir.join(LOG_FILE);
    if std::fs::metadata(&path)
        .map(|m| m.len() > max_bytes)
        .unwrap_or(false)
    {
        // A failed trim only means a longer log; the entry still goes in.
        if let Err(err) = trim_log(dir, &path, keep) {
            tracing::warn!("power log trim failed: {err:#}");
        }
    }
    // One write per line, so the service and a root helper appending at the
    // same time never interleave inside a line.
    let line = format!("{}\n", serde_json::to_string(e)?);
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .with_context(|| format!("open {}", path.display()))?;
    f.write_all(line.as_bytes()).context("append power log")
}

/// Rewrites the log with its newest `keep` entries through a temp file and a
/// rename, keeping the original's owner and mode where we are allowed to.
fn trim_log(dir: &Path, path: &Path, keep: usize) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let mut text = String::new();
    for k in &read_log(dir, keep)? {
        text.push_str(&serde_json::to_string(k)?);
        text.push('\n');
    }
    let tmp = dir.join(format!("{LOG_FILE}.{}.tmp", std::process::id()));
    std::fs::write(&tmp, text).with_context(|| format!("write {}", tmp.display()))?;
    if let Ok(m) = std::fs::metadata(path) {
        // Only root can change owners; as the service user this is a no-op.
        let _ = std::os::unix::fs::chown(&tmp, Some(m.uid()), Some(m.gid()));
        let _ = std::fs::set_permissions(&tmp, m.permissions());
    }
    std::fs::rename(&tmp, path).with_context(|| {
        let _ = std::fs::remove_file(&tmp);
        format!("rename to {}", path.display())
    })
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
    // The newest entry of the kind that carries a number.
    let newest = |kind: &str| {
        entries
            .iter()
            .rev()
            .find_map(|e| if e.kind == kind { e.secs } else { None })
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
    fn nut_setup_is_done_with_secrets_and_stamp() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!nut_setup_done(dir.path()));
        std::fs::write(
            dir.path().join(NUT_FILE),
            r#"{"rackscreen_password":"a","secondary_password":"b"}"#,
        )
        .unwrap();
        assert!(!nut_setup_done(dir.path()), "secrets alone");
        std::fs::write(dir.path().join(NUT_STAMP_FILE), "not json").unwrap();
        assert!(!nut_setup_done(dir.path()), "a broken stamp");
        std::fs::write(
            dir.path().join(NUT_STAMP_FILE),
            serde_json::to_vec(&NutStamp::default()).unwrap(),
        )
        .unwrap();
        assert!(nut_setup_done(dir.path()));
        std::fs::remove_file(dir.path().join(NUT_FILE)).unwrap();
        assert!(!nut_setup_done(dir.path()), "stamp alone");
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
    fn log_is_trimmed_past_the_limit() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..20 {
            let mut e = entry("note", Some(i));
            e.text = "x".repeat(40);
            append_log_with(dir.path(), &e, 200, 3).unwrap();
        }
        let text = std::fs::read_to_string(dir.path().join(LOG_FILE)).unwrap();
        let lines = text.lines().count();
        assert!((3..=4).contains(&lines), "{lines} lines:\n{text}");
        let all = read_log(dir.path(), 100).unwrap();
        assert_eq!(all.len(), lines);
        assert_eq!(all.last().unwrap().secs, Some(19));
        let secs: Vec<_> = all.iter().map(|e| e.secs.unwrap()).collect();
        assert!(secs.windows(2).all(|w| w[0] < w[1]), "{secs:?}");
    }

    #[test]
    fn measured_skips_entries_without_secs() {
        let log = vec![
            entry("app_stop", Some(100)),
            entry("hosts_off", Some(80)),
            entry("app_stop", None),
            entry("hosts_off", None),
        ];
        let m = measured(&log);
        assert_eq!(m.app_stop_secs, Some(100));
        assert_eq!(m.hosts_off_secs, Some(80));
        assert_eq!(measured(&[entry("app_stop", None)]).app_stop_secs, None);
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
            ..HostsFile::default()
        };
        h.save(dir.path()).unwrap();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(h));
        let names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert!(!names.iter().any(|n| n.ends_with(".tmp")), "{names:?}");
        // an older file without the upsc target and the off-delay still loads
        std::fs::write(
            dir.path().join(HOSTS_FILE),
            r#"{"hosts":[],"final_wait_secs":60}"#,
        )
        .unwrap();
        let old = HostsFile::load(dir.path()).unwrap().unwrap();
        assert_eq!((old.upsc.as_str(), old.offdelay_secs), (DEFAULT_UPSC, 20));
    }
}
