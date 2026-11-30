//! `rackscreen nut-setup`: NUT users, upsmon and ups.conf settings for the UPS shutdown. Root; idempotent.

use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use rackscreen_app::power_files::{NutSecrets, NUT_FILE, NUT_USER, SECONDARY_USER};

use crate::shell::Shell;

fn is_header(t: &str) -> Option<&str> {
    t.strip_prefix('[')?.strip_suffix(']')
}

/// Replace `[name]` and its body (up to the next section) in an INI-like
/// file such as `upsd.users`, or append it. Body lines are tab-indented.
pub fn set_section(text: &str, name: &str, body: &[String]) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut skipping = false;
    let mut done = false;
    let block = |out: &mut Vec<String>| {
        out.push(format!("[{name}]"));
        out.extend(body.iter().map(|b| format!("\t{b}")));
    };
    for line in text.lines() {
        if let Some(h) = is_header(line.trim()) {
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
        }
    }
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

pub struct NutSetup<'a> {
    pub sh: &'a dyn Shell,
    /// `/etc/nut`
    pub nut_dir: PathBuf,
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

impl NutSetup<'_> {
    fn own(&self, path: &std::path::Path, mode: u32) -> Result<()> {
        let p = path.to_string_lossy().to_string();
        self.sh
            .check("chown", &[&format!("{0}:{0}", self.user), &p])?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
            .with_context(|| format!("chmod {p}"))
    }

    fn edit(
        &self,
        name: &str,
        out: &mut dyn FnMut(String),
        f: impl FnOnce(&str) -> Result<String>,
    ) -> Result<()> {
        let path = self.nut_dir.join(name);
        let text =
            std::fs::read_to_string(&path).with_context(|| format!("read {}", path.display()))?;
        let new = f(&text)?;
        if new == text {
            out(format!("{name}: already set"));
            return Ok(());
        }
        let bak = self.nut_dir.join(format!("{name}.rackscreen.bak"));
        if !bak.exists() {
            std::fs::write(&bak, &text).with_context(|| format!("write {}", bak.display()))?;
        }
        // write in place: the file keeps its owner (root:nut) and mode
        std::fs::write(&path, new).with_context(|| format!("write {}", path.display()))?;
        out(format!("{name}: updated (backup {name}.rackscreen.bak)"));
        Ok(())
    }

    pub fn run(&self, out: &mut dyn FnMut(String)) -> Result<()> {
        std::fs::create_dir_all(&self.state_dir)
            .with_context(|| format!("create {}", self.state_dir.display()))?;
        self.own(&self.state_dir, 0o750)?;

        let secrets = match NutSecrets::load(&self.state_dir)? {
            Some(s) => s,
            None => NutSecrets {
                rackscreen_password: random_password()?,
                secondary_password: random_password()?,
            },
        };
        let file = self.state_dir.join(NUT_FILE);
        std::fs::write(&file, serde_json::to_vec_pretty(&secrets)?)
            .with_context(|| format!("write {}", file.display()))?;
        self.own(&file, 0o600)?;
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
            let t = set_directive(&t, "HOSTSYNC", "15");
            Ok(set_directive(&t, "FINALDELAY", "5"))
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
        assert!(sh.called("chown silke:silke"));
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
