//! `rackscreen nut-setup`: NUT users, upsmon and ups.conf settings for the UPS shutdown. Root; idempotent.

use std::io::{Read, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use rackscreen_app::power_files::{
    unix_now, NutSecrets, NutStamp, NUT_FILE, NUT_STAMP_FILE, NUT_USER, SECONDARY_USER,
};
use rackscreen_core::power::{FINALDELAY_SECS, HOSTSYNC_SECS};

use crate::shell::Shell;

fn is_header(t: &str) -> Option<&str> {
    t.strip_prefix('[')?.strip_suffix(']')
}

/// Replace `[name]` and its body (up to the next section) in an INI-like
/// file such as `upsd.users`, or append it. Body lines are tab-indented.
/// Blank lines and comments right before the next header belong to that
/// header and are kept, so applying the same body twice changes nothing.
pub fn set_section(text: &str, name: &str, body: &[String]) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut skipping = false;
    let mut done = false;
    // blank lines and comments seen while skipping, kept if a header follows
    let mut held: Vec<String> = Vec::new();
    let block = |out: &mut Vec<String>| {
        out.push(format!("[{name}]"));
        out.extend(body.iter().map(|b| format!("\t{b}")));
    };
    for line in text.lines() {
        let t = line.trim();
        if let Some(h) = is_header(t) {
            out.append(&mut held);
            skipping = false;
            if h == name {
                skipping = true;
                done = true;
                block(&mut out);
                continue;
            }
        }
        if !skipping {
            out.push(line.to_string());
        } else if t.is_empty() || t.starts_with('#') {
            held.push(line.to_string());
        } else {
            held.clear();
        }
    }
    out.append(&mut held);
    if !done {
        if out.last().is_some_and(|l| !l.trim().is_empty()) {
            out.push(String::new());
        }
        block(&mut out);
    }
    out.join("\n") + "\n"
}

fn key_of(line: &str) -> Option<&str> {
    let t = line.trim();
    if t.is_empty() || t.starts_with('#') {
        return None;
    }
    t.split(|c: char| c == '=' || c.is_whitespace()).next()
}

/// In `ups.conf` section `[ups]`: drop the given keys and write them right
/// below the header (`None` = a flag without a value, like `ignorelb`).
pub fn set_keys(text: &str, ups: &str, keys: &[(&str, Option<String>)]) -> Result<String> {
    let mut out: Vec<String> = Vec::new();
    let mut inside = false;
    let mut found = false;
    for line in text.lines() {
        if let Some(h) = is_header(line.trim()) {
            inside = h == ups;
            out.push(line.to_string());
            if inside {
                found = true;
                for (k, v) in keys {
                    out.push(match v {
                        Some(v) => format!("\t{k} = {v}"),
                        None => format!("\t{k}"),
                    });
                }
            }
            continue;
        }
        if inside && key_of(line).is_some_and(|k| keys.iter().any(|(want, _)| *want == k)) {
            continue;
        }
        out.push(line.to_string());
    }
    if !found {
        bail!("ups.conf has no [{ups}] section");
    }
    Ok(out.join("\n") + "\n")
}

/// Set `KEY value` in `upsmon.conf`: the first live line is replaced, later
/// live duplicates dropped, comments kept; appended when missing.
pub fn set_directive(text: &str, key: &str, value: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut done = false;
    for line in text.lines() {
        if key_of(line) == Some(key) {
            if !done {
                out.push(format!("{key} {value}"));
                done = true;
            }
            continue;
        }
        out.push(line.to_string());
    }
    if !done {
        out.push(format!("{key} {value}"));
    }
    out.join("\n") + "\n"
}

fn random_password() -> Result<String> {
    let mut b = [0u8; 18];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut b))
        .context("read /dev/urandom")?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Copy `src` (already read as `text`) to `bak` with the source's mode and
/// owner. A new file only: an existing path, symlinks included, is an error.
fn backup(src: &Path, bak: &Path, text: &str) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(src).with_context(|| format!("stat {}", src.display()))?;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(bak)
        .with_context(|| format!("create {}", bak.display()))?;
    f.write_all(text.as_bytes())
        .with_context(|| format!("write {}", bak.display()))?;
    // Only root can change owners; elsewhere (tests) the error is ignored.
    let _ = std::os::unix::fs::fchown(&f, Some(meta.uid()), Some(meta.gid()));
    f.set_permissions(std::fs::Permissions::from_mode(meta.mode() & 0o7777))
        .with_context(|| format!("chmod {}", bak.display()))
}

/// Held for the whole run, so two runs never edit `/etc/nut` at once.
pub const LOCK_FILE: &str = "/run/rackscreen-nut-setup.lock";

/// The three files nut-setup edits in `/etc/nut`.
const NUT_FILES: [&str; 3] = ["upsd.users", "upsmon.conf", "ups.conf"];

pub struct NutSetup<'a> {
    pub sh: &'a dyn Shell,
    /// `/etc/nut`
    pub nut_dir: PathBuf,
    /// [`LOCK_FILE`]
    pub lock: PathBuf,
    /// `/var/lib/rackscreen`
    pub state_dir: PathBuf,
    /// The service user that owns the state directory.
    pub user: String,
    /// `/usr/local/bin/rackscreen`
    pub binary: String,
    pub ups: String,
    pub failsafe_charge_pct: u32,
    pub failsafe_runtime_secs: u32,
    pub offdelay_secs: u32,
}

fn refuse_symlink(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => {
            bail!("{} is a symlink; refusing to touch it", path.display())
        }
        _ => Ok(()),
    }
}

/// Write `data` to `path` as a new 0600 file: a temp file next to it, then a
/// rename. A symlink at `path` is refused, one at the temp path removed.
fn write_private(path: &Path, data: &[u8]) -> Result<()> {
    refuse_symlink(path)?;
    let name = path.file_name().context("file name")?.to_string_lossy();
    let tmp = path.with_file_name(format!(".{name}.tmp"));
    match std::fs::remove_file(&tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(e).with_context(|| format!("remove {}", tmp.display()))
        }
        _ => {}
    }
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .and_then(|mut f| {
            f.write_all(data)?;
            f.sync_all()
        });
    if let Err(e) = written.and_then(|_| std::fs::rename(&tmp, path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("write {}", path.display()));
    }
    Ok(())
}

/// An exclusive lock on `path`, or an error right away when another run
/// holds it. Never follows a symlink.
fn lock(path: &Path) -> Result<nix::fcntl::Flock<std::fs::File>> {
    use nix::fcntl::{Flock, FlockArg};
    let f = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .mode(0o600)
        .custom_flags(nix::libc::O_NOFOLLOW)
        .open(path)
        .with_context(|| format!("open {}", path.display()))?;
    Flock::lock(f, FlockArg::LockExclusiveNonblock).map_err(|(_, e)| match e {
        nix::errno::Errno::EWOULDBLOCK => {
            anyhow::anyhow!("another nut-setup is running; try again when it is done")
        }
        e => anyhow::anyhow!("lock {}: {e}", path.display()),
    })
}

/// Replace `path` with `data` in one step: a temp file next to it with the
/// same owner and mode, synced, then renamed over it. A reader (or a power
/// cut) sees the old file or the new one, never half of it.
fn replace_file(path: &Path, data: &[u8]) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    refuse_symlink(path)?;
    let meta = std::fs::metadata(path).with_context(|| format!("stat {}", path.display()))?;
    let name = path.file_name().context("file name")?.to_string_lossy();
    let tmp = path.with_file_name(format!(".{name}.rackscreen.tmp"));
    match std::fs::remove_file(&tmp) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(e).with_context(|| format!("remove {}", tmp.display()))
        }
        _ => {}
    }
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .and_then(|mut f| {
            f.write_all(data)?;
            // Only root can change owners; elsewhere (tests) the error is ignored.
            let _ = std::os::unix::fs::fchown(&f, Some(meta.uid()), Some(meta.gid()));
            f.set_permissions(std::fs::Permissions::from_mode(meta.mode() & 0o7777))?;
            f.sync_all()
        });
    if let Err(e) = written.and_then(|_| std::fs::rename(&tmp, path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("write {}", path.display()));
    }
    if let Some(dir) = path.parent() {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

impl NutSetup<'_> {
    /// Hand `path` to the service user (never through a symlink), then set
    /// `mode` if given.
    fn own(&self, path: &Path, mode: Option<u32>) -> Result<()> {
        refuse_symlink(path)?;
        let p = path.to_string_lossy().to_string();
        self.sh
            .check("chown", &["-h", &format!("{0}:{0}", self.user), &p])?;
        if let Some(mode) = mode {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
                .with_context(|| format!("chmod {p}"))?;
        }
        Ok(())
    }

    /// Edit `/etc/nut/<name>` in place; true when it changed.
    fn edit(
        &self,
        name: &str,
        out: &mut dyn FnMut(String),
        f: impl FnOnce(&str) -> Result<String>,
    ) -> Result<bool> {
        let path = self.nut_dir.join(name);
        let text =
            std::fs::read_to_string(&path).with_context(|| format!("read {}", path.display()))?;
        let new = f(&text)?;
        if new == text {
            out(format!("{name}: already set"));
            return Ok(false);
        }
        let bak = self.nut_dir.join(format!("{name}.rackscreen.bak"));
        if std::fs::symlink_metadata(&bak).is_err() {
            backup(&path, &bak, &text)?;
        }
        // the new file keeps the owner (root:nut) and mode of the old one
        replace_file(&path, new.as_bytes())?;
        out(format!("{name}: updated (backup {name}.rackscreen.bak)"));
        Ok(true)
    }

    pub fn run(&self, out: &mut dyn FnMut(String)) -> Result<()> {
        let _lock = lock(&self.lock)?;
        // refuse before anything changes, not halfway through
        for name in NUT_FILES {
            refuse_symlink(&self.nut_dir.join(name))?;
        }
        std::fs::create_dir_all(&self.state_dir)
            .with_context(|| format!("create {}", self.state_dir.display()))?;
        self.own(&self.state_dir, Some(0o750))?;

        // The stamp says NUT runs with these settings: gone until the
        // restart below proves it again.
        let stamp_path = self.state_dir.join(NUT_STAMP_FILE);
        refuse_symlink(&stamp_path)?;
        match std::fs::remove_file(&stamp_path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(e).with_context(|| format!("remove {}", stamp_path.display()))
            }
            _ => {}
        }

        let file = self.state_dir.join(NUT_FILE);
        // never read or replace secrets through a link the service user planted
        refuse_symlink(&file)?;
        let secrets = match NutSecrets::load(&self.state_dir)? {
            Some(s) => s,
            None => NutSecrets {
                rackscreen_password: random_password()?,
                secondary_password: random_password()?,
            },
        };
        write_private(&file, &serde_json::to_vec_pretty(&secrets)?)?;
        // already 0600 from the start; only the owner changes
        self.own(&file, None)?;
        out(format!("{}: NUT passwords", file.display()));

        self.edit("upsd.users", out, |t| {
            let t = set_section(
                t,
                NUT_USER,
                &[
                    format!("password = {}", secrets.rackscreen_password),
                    "actions = FSD".into(),
                ],
            );
            Ok(set_section(
                &t,
                SECONDARY_USER,
                &[
                    format!("password = {}", secrets.secondary_password),
                    "upsmon secondary".into(),
                ],
            ))
        })?;
        self.edit("upsmon.conf", out, |t| {
            let cmd = format!("\"{} power-final || /sbin/shutdown -h +0\"", self.binary);
            let t = set_directive(t, "SHUTDOWNCMD", &cmd);
            let t = set_directive(&t, "HOSTSYNC", &HOSTSYNC_SECS.to_string());
            Ok(set_directive(
                &t,
                "FINALDELAY",
                &FINALDELAY_SECS.to_string(),
            ))
        })?;
        self.edit("ups.conf", out, |t| {
            set_keys(
                t,
                &self.ups,
                &[
                    ("ignorelb", None),
                    (
                        "override.battery.charge.low",
                        Some(self.failsafe_charge_pct.to_string()),
                    ),
                    (
                        "override.battery.runtime.low",
                        Some(self.failsafe_runtime_secs.to_string()),
                    ),
                    ("offdelay", Some(self.offdelay_secs.to_string())),
                    // usbhid-ups wants ondelay above offdelay
                    ("ondelay", Some((self.offdelay_secs + 10).to_string())),
                ],
            )
        })?;
        // Always: an earlier run may have written the files and then failed
        // to restart, and upsd only learns the users on a restart.
        self.sh.check(
            "systemctl",
            &[
                "restart",
                "nut-driver.target",
                "nut-server.service",
                "nut-monitor.service",
            ],
        )?;
        out("NUT restarted".into());

        let upsmon = std::fs::read_to_string(self.nut_dir.join("upsmon.conf"))
            .context("read upsmon.conf")?;
        let shutdowncmd = upsmon
            .lines()
            .find(|l| key_of(l) == Some("SHUTDOWNCMD"))
            .and_then(|l| l.trim().strip_prefix("SHUTDOWNCMD"))
            .map(|v| v.trim().trim_matches('"').to_string())
            .unwrap_or_default();
        let stamp = NutStamp {
            unix: unix_now(),
            ups: self.ups.clone(),
            failsafe_charge_pct: self.failsafe_charge_pct,
            failsafe_runtime_secs: self.failsafe_runtime_secs,
            offdelay_secs: self.offdelay_secs,
            shutdowncmd,
        };
        write_private(&stamp_path, &serde_json::to_vec_pretty(&stamp)?)?;
        self.own(&stamp_path, None)?;
        out(format!("{}: settings applied", stamp_path.display()));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::FakeShell;

    const USERS: &str = "[upsmon]\n\tpassword = x\n\tupsmon primary\n";
    const UPSMON: &str = "MONITOR apc@localhost 1 upsmon x primary\n# SHUTDOWNCMD \"/sbin/old\"\nSHUTDOWNCMD \"/sbin/shutdown -h +0\"\nPOWERDOWNFLAG /etc/killpower\n";
    const UPS: &str = "maxretry = 3\n\n[apc]\n\tdriver = usbhid-ups\n\tport = auto\n\toffdelay = 60\n\n[other]\n\tdriver = dummy-ups\n";

    #[test]
    fn sections_are_replaced_or_appended() {
        let t = set_section(
            USERS,
            "rackscreen",
            &["password = a".into(), "actions = FSD".into()],
        );
        assert_eq!(
            t,
            "[upsmon]\n\tpassword = x\n\tupsmon primary\n\n[rackscreen]\n\tpassword = a\n\tactions = FSD\n"
        );
        let again = set_section(
            &t,
            "rackscreen",
            &["password = b".into(), "actions = FSD".into()],
        );
        assert!(
            again.contains("password = b") && !again.contains("password = a"),
            "{again}"
        );
        assert!(again.contains("[upsmon]\n\tpassword = x"), "{again}");
    }

    #[test]
    fn directives_replace_the_live_line() {
        let t = set_directive(
            UPSMON,
            "SHUTDOWNCMD",
            "\"/usr/local/bin/rackscreen power-final\"",
        );
        assert!(
            t.contains("# SHUTDOWNCMD \"/sbin/old\""),
            "comments stay: {t}"
        );
        assert!(
            t.contains("\nSHUTDOWNCMD \"/usr/local/bin/rackscreen power-final\"\n"),
            "{t}"
        );
        assert!(!t.contains("shutdown -h +0\"\n"), "{t}");
        let t = set_directive(&t, "HOSTSYNC", "15");
        assert!(t.ends_with("HOSTSYNC 15\n"), "{t}");
    }

    #[test]
    fn keys_go_into_the_ups_section() {
        let t = set_keys(
            UPS,
            "apc",
            &[
                ("ignorelb", None),
                ("offdelay", Some("20".into())),
                ("ondelay", Some("30".into())),
            ],
        )
        .unwrap();
        assert!(
            t.contains("[apc]\n\tignorelb\n\toffdelay = 20\n\tondelay = 30\n\tdriver = usbhid-ups"),
            "{t}"
        );
        assert!(!t.contains("offdelay = 60"), "{t}");
        assert!(t.contains("[other]\n\tdriver = dummy-ups"), "{t}");
        assert!(set_keys(UPS, "nope", &[("ignorelb", None)]).is_err());
    }

    #[test]
    fn set_section_twice_is_byte_for_byte_the_same() {
        let text = "[upsmon]\n\tpassword = x\n\n# admins below\n[admin]\n\tpassword = y\n";
        let apply = |t: &str| {
            let t = set_section(
                t,
                "rackscreen",
                &["password = a".into(), "actions = FSD".into()],
            );
            let t = set_section(&t, "upsmon", &["password = z".into()]);
            set_section(
                &t,
                "secondary",
                &["password = b".into(), "upsmon secondary".into()],
            )
        };
        let once = apply(text);
        assert!(once.contains("\n\n# admins below\n[admin]"), "{once}");
        assert_eq!(apply(&once), once);
    }

    fn fixture<'a>(sh: &'a FakeShell, root: &std::path::Path) -> NutSetup<'a> {
        let nut = root.join("nut");
        std::fs::create_dir_all(&nut).unwrap();
        std::fs::write(nut.join("upsd.users"), USERS).unwrap();
        std::fs::write(nut.join("upsmon.conf"), UPSMON).unwrap();
        std::fs::write(nut.join("ups.conf"), UPS).unwrap();
        again(sh, root)
    }

    /// The fixture's setup on the files as they are now.
    fn again<'a>(sh: &'a FakeShell, root: &std::path::Path) -> NutSetup<'a> {
        let nut = root.join("nut");
        NutSetup {
            sh,
            nut_dir: nut,
            state_dir: root.join("state"),
            lock: root.join("nut-setup.lock"),
            user: "silke".into(),
            binary: "/usr/local/bin/rackscreen".into(),
            ups: "apc".into(),
            failsafe_charge_pct: 10,
            failsafe_runtime_secs: 180,
            offdelay_secs: 20,
        }
    }

    fn mode_of(p: &std::path::Path) -> u32 {
        std::fs::metadata(p).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn backups_keep_the_source_mode() {
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        let users = setup.nut_dir.join("upsd.users");
        std::fs::set_permissions(&users, std::fs::Permissions::from_mode(0o640)).unwrap();
        setup.run(&mut |_| {}).unwrap();
        assert_eq!(
            mode_of(&setup.nut_dir.join("upsd.users.rackscreen.bak")),
            0o640
        );
        assert_eq!(mode_of(&users), 0o640);
    }

    #[test]
    fn nut_json_is_private() {
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        setup.run(&mut |_| {}).unwrap();
        assert_eq!(mode_of(&setup.state_dir.join(NUT_FILE)), 0o600);
        let mut names: Vec<_> = std::fs::read_dir(&setup.state_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [NUT_STAMP_FILE, NUT_FILE],
            "no temp file left behind"
        );
    }

    #[test]
    fn a_symlinked_nut_json_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        std::fs::create_dir_all(&setup.state_dir).unwrap();
        let target = root.path().join("target");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, setup.state_dir.join(NUT_FILE)).unwrap();
        let err = setup.run(&mut |_| {}).unwrap_err();
        assert!(format!("{err:#}").contains("symlink"), "{err:#}");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        assert!(!sh.called("systemctl"));
    }

    #[test]
    fn a_second_run_changes_nothing_but_still_restarts() {
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        setup.run(&mut |_| {}).unwrap();
        let mut lines = Vec::new();
        setup.run(&mut |l| lines.push(l)).unwrap();
        for name in ["upsd.users", "upsmon.conf", "ups.conf"] {
            assert!(lines.contains(&format!("{name}: already set")), "{lines:?}");
        }
        assert!(lines.contains(&"NUT restarted".to_string()), "{lines:?}");
        let restarts = sh
            .calls()
            .iter()
            .filter(|c| c.starts_with("systemctl restart"))
            .count();
        assert_eq!(restarts, 2);
    }

    #[test]
    fn the_stamp_is_written_only_after_a_good_restart() {
        use rackscreen_app::power_files::{NutStamp, NUT_STAMP_FILE};
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        setup.run(&mut |_| {}).unwrap();
        let stamp = NutStamp::load(&setup.state_dir).unwrap().unwrap();
        assert_eq!(
            (
                stamp.ups.as_str(),
                stamp.failsafe_charge_pct,
                stamp.failsafe_runtime_secs,
                stamp.offdelay_secs
            ),
            ("apc", 10, 180, 20)
        );
        assert_eq!(
            stamp.shutdowncmd,
            "/usr/local/bin/rackscreen power-final || /sbin/shutdown -h +0"
        );
        assert!(stamp.runs_power_final());
        assert_eq!(mode_of(&setup.state_dir.join(NUT_STAMP_FILE)), 0o600);
        assert!(sh.called(&format!(
            "chown -h silke:silke {}",
            setup.state_dir.join(NUT_STAMP_FILE).display()
        )));

        // the restart fails: the old stamp is gone, no new one is written
        let sh = FakeShell::new();
        sh.respond(
            "systemctl restart",
            crate::shell::Output::fail(1, "Job failed"),
        );
        let setup = NutSetup {
            failsafe_runtime_secs: 240,
            ..again(&sh, root.path())
        };
        assert!(setup.run(&mut |_| {}).is_err());
        assert_eq!(NutStamp::load(&setup.state_dir).unwrap(), None);
        // a rerun finds the files already edited, but restarts and stamps
        let sh = FakeShell::new();
        let setup = NutSetup {
            failsafe_runtime_secs: 240,
            ..again(&sh, root.path())
        };
        let mut lines = Vec::new();
        setup.run(&mut |l| lines.push(l)).unwrap();
        assert!(
            lines.contains(&"ups.conf: already set".to_string()),
            "{lines:?}"
        );
        setup.run(&mut |_| {}).unwrap();
        assert!(sh.called("systemctl restart"));
        assert_eq!(
            NutStamp::load(&setup.state_dir)
                .unwrap()
                .unwrap()
                .failsafe_runtime_secs,
            240
        );
    }

    #[test]
    fn a_second_nut_setup_at_the_same_time_fails_fast() {
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        let held = std::fs::File::create(&setup.lock).unwrap();
        let _held = nix::fcntl::Flock::lock(held, nix::fcntl::FlockArg::LockExclusiveNonblock)
            .map_err(|(_, e)| e)
            .unwrap();
        let err = setup.run(&mut |_| {}).unwrap_err();
        assert!(
            format!("{err:#}").contains("another nut-setup is running"),
            "{err:#}"
        );
        assert_eq!(
            std::fs::read_to_string(setup.nut_dir.join("ups.conf")).unwrap(),
            UPS
        );
        assert!(!sh.called("systemctl"));
        drop(_held);
        setup.run(&mut |_| {}).unwrap();
    }

    #[test]
    fn nut_files_are_replaced_whole_and_keep_their_mode() {
        use std::os::unix::fs::MetadataExt;
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        let ups = setup.nut_dir.join("ups.conf");
        std::fs::set_permissions(&ups, std::fs::Permissions::from_mode(0o640)).unwrap();
        let before = std::fs::metadata(&ups).unwrap().ino();
        setup.run(&mut |_| {}).unwrap();
        let after = std::fs::metadata(&ups).unwrap();
        // a new inode: written next to it and renamed over, never truncated in place
        assert_ne!(after.ino(), before);
        assert_eq!(after.mode() & 0o777, 0o640);
        assert!(std::fs::read_to_string(&ups)
            .unwrap()
            .contains("offdelay = 20"));
        let left: Vec<_> = std::fs::read_dir(&setup.nut_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn a_symlinked_nut_file_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let sh = FakeShell::new();
        let setup = fixture(&sh, root.path());
        let target = root.path().join("elsewhere");
        std::fs::write(&target, UPS).unwrap();
        let ups = setup.nut_dir.join("ups.conf");
        std::fs::remove_file(&ups).unwrap();
        std::os::unix::fs::symlink(&target, &ups).unwrap();
        let err = setup.run(&mut |_| {}).unwrap_err();
        assert!(format!("{err:#}").contains("symlink"), "{err:#}");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), UPS);
    }

    #[test]
    fn run_writes_files_once_and_keeps_passwords() {
        let root = tempfile::tempdir().unwrap();
        let nut = root.path().join("nut");
        let state = root.path().join("state");
        std::fs::create_dir_all(&nut).unwrap();
        std::fs::write(nut.join("upsd.users"), USERS).unwrap();
        std::fs::write(nut.join("upsmon.conf"), UPSMON).unwrap();
        std::fs::write(nut.join("ups.conf"), UPS).unwrap();
        let sh = FakeShell::new();
        let setup = NutSetup {
            sh: &sh,
            nut_dir: nut.clone(),
            state_dir: state.clone(),
            lock: root.path().join("nut-setup.lock"),
            user: "silke".into(),
            binary: "/usr/local/bin/rackscreen".into(),
            ups: "apc".into(),
            failsafe_charge_pct: 10,
            failsafe_runtime_secs: 180,
            offdelay_secs: 20,
        };
        let mut lines = Vec::new();
        setup.run(&mut |l| lines.push(l)).unwrap();
        let secrets: rackscreen_app::power_files::NutSecrets =
            serde_json::from_slice(&std::fs::read(state.join("nut.json")).unwrap()).unwrap();
        let users = std::fs::read_to_string(nut.join("upsd.users")).unwrap();
        assert!(users.contains(&format!("password = {}", secrets.rackscreen_password)));
        assert!(users.contains("upsmon secondary"));
        let ups = std::fs::read_to_string(nut.join("ups.conf")).unwrap();
        assert!(ups.contains("override.battery.charge.low = 10"));
        assert!(ups.contains("override.battery.runtime.low = 180"));
        assert!(nut.join("ups.conf.rackscreen.bak").exists());
        assert!(sh.called("chown -h silke:silke"));
        let upsmon = std::fs::read_to_string(nut.join("upsmon.conf")).unwrap();
        for want in [
            "SHUTDOWNCMD \"/usr/local/bin/rackscreen power-final || /sbin/shutdown -h +0\"",
            "HOSTSYNC 15",
            "FINALDELAY 5",
        ] {
            assert!(upsmon.lines().any(|l| l == want), "{want}: {upsmon}");
        }
        assert!(
            sh.called("systemctl restart nut-driver.target nut-server.service nut-monitor.service")
        );

        // a second run keeps the passwords and the first backup
        std::fs::write(nut.join("ups.conf.rackscreen.bak"), "first").unwrap();
        setup.run(&mut |_| {}).unwrap();
        let again: rackscreen_app::power_files::NutSecrets =
            serde_json::from_slice(&std::fs::read(state.join("nut.json")).unwrap()).unwrap();
        assert_eq!(again, secrets);
        assert_eq!(
            std::fs::read_to_string(nut.join("ups.conf.rackscreen.bak")).unwrap(),
            "first"
        );
    }
}
