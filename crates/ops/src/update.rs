//! Self-update: read the GitHub releases API, download the aarch64 binary and swap it in.
//!
//! The binary is only installed when its minisign signature verifies against
//! [`UPDATE_PUBLIC_KEY`], the key compiled into this build. The `.sha256` asset
//! comes from the same release as the binary, so it only ever caught a broken
//! download; the signature is what proves the binary was built by our CI.
//!
//! The pure halves (`parse_release`, `is_newer`, `update_key`, `check_signature`,
//! `platform_ok`, `decide_check`) are tested without a network; the effects go through
//! `reqwest::blocking` and the `Shell`/`Paths` seams the rest of the setup crate uses.

use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc::{self, Sender};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use minisign_verify::{PublicKey, Signature};

use crate::paths::{service_user, Paths};
use crate::shell::{RealShell, Shell};
use crate::systemd::Systemd;

pub const LATEST_URL: &str = "https://api.github.com/repos/silkepilon/RackScreen/releases/latest";
pub const ASSET: &str = "rackscreen-aarch64";
pub const SIG_ASSET: &str = "rackscreen-aarch64.minisig";

/// The minisign public key the release binaries are signed with: the base64
/// line of `minisign.pub` (it starts with `RW`). The CI release job signs with
/// the matching secret key and refuses to publish while this is the placeholder.
///
/// PLACEHOLDER: replace the string below with the real public key. As long as
/// it is the placeholder, `rackscreen update` refuses every update (it never
/// touches the installed binary); install.sh still works.
pub const UPDATE_PUBLIC_KEY: &str = "RWRifE8yC342y7LrwTogiWExGmVRMRyD/j0GdRvKSnrjjfCN1s1mJEcW";

/// What the placeholder starts with, so a build without a real key is caught.
const PLACEHOLDER: &str = "PLACEHOLDER";

/// A `.minisig` file is a few hundred bytes; anything much larger is not one.
const MAX_SIG_BYTES: usize = 4096;

/// What the background check on the menu knows about the latest release.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdateInfo {
    pub latest: String,
    pub newer: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Release {
    pub tag: String,
    pub version: (u64, u64, u64),
    pub asset_url: String,
    pub asset_size: u64,
    pub sig_url: Option<String>,
}

/// `v1.2.3`, `1.2.3` and `1.2.3-rc1` all parse; anything else is None.
pub fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let s = s.trim().trim_start_matches(['v', 'V']);
    let core = s.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// True only when `latest` is strictly greater; unparseable input is never "newer".
pub fn is_newer(current: &str, latest: &str) -> bool {
    match (parse_version(current), parse_version(latest)) {
        (Some(c), Some(l)) => l > c,
        _ => false,
    }
}

pub fn parse_release(json: &str) -> Result<Release> {
    let v: serde_json::Value = serde_json::from_str(json).context("parse release json")?;
    let tag = v["tag_name"]
        .as_str()
        .context("release json has no tag_name")?
        .to_string();
    let version = parse_version(&tag).with_context(|| format!("tag {tag} is not a version"))?;
    let empty = Vec::new();
    let assets = v["assets"].as_array().unwrap_or(&empty);
    let find = |name: &str| assets.iter().find(|a| a["name"].as_str() == Some(name));
    let url = |a: &serde_json::Value| {
        a["browser_download_url"]
            .as_str()
            .map(std::string::ToString::to_string)
    };
    let bin = find(ASSET).with_context(|| format!("release {tag} has no {ASSET} asset"))?;
    Ok(Release {
        tag,
        version,
        asset_url: url(bin).context("asset has no browser_download_url")?,
        asset_size: bin["size"].as_u64().unwrap_or(0),
        sig_url: find(SIG_ASSET).and_then(url),
    })
}

/// The key that update signatures must verify against. `b64` is
/// [`UPDATE_PUBLIC_KEY`] outside the tests; the placeholder is refused.
pub fn update_key(b64: &str) -> Result<PublicKey> {
    let b64 = b64.trim();
    if b64.starts_with(PLACEHOLDER) {
        bail!(
            "this build has no update signing key, so updates cannot be verified; \
             update skipped (re-run the install.sh one-liner to upgrade by hand)"
        );
    }
    PublicKey::from_base64(b64)
        .map_err(|e| anyhow!("the built-in update signing key is invalid: {e}"))
}

/// The value of `key:` in a minisign trusted comment (tab-separated `key:value` fields).
fn comment_field<'a>(comment: &'a str, key: &str) -> Option<&'a str> {
    comment
        .split('\t')
        .find_map(|f| f.strip_prefix(key)?.strip_prefix(':'))
}

/// Parse a `.minisig` file and check, before anything is downloaded, that it
/// was made with `key` for the binary of release `tag`. The trusted comment is
/// covered by the signature, so once [`verify_file`] passes, `file` and
/// `version` are authentic too: an old signed binary cannot be passed off as a
/// newer release.
pub fn check_signature(text: &str, key: &PublicKey, tag: &str) -> Result<Signature> {
    if text.len() > MAX_SIG_BYTES {
        bail!("{SIG_ASSET} is larger than {MAX_SIG_BYTES} bytes");
    }
    let sig = Signature::decode(text)
        .map_err(|e| anyhow!("{SIG_ASSET} is not a minisign signature: {e}"))?;
    // Fails early on a signature from another key or in the legacy mode.
    key.verify_stream(&sig)
        .map_err(|e| anyhow!("{SIG_ASSET} does not match the update signing key: {e}"))?;
    check_trusted_comment(sig.trusted_comment(), tag)?;
    Ok(sig)
}

/// The trusted comment CI signs with is `file:rackscreen-aarch64<TAB>version:<tag>`.
fn check_trusted_comment(comment: &str, tag: &str) -> Result<()> {
    if comment_field(comment, "file") != Some(ASSET) {
        bail!("{SIG_ASSET} is not for {ASSET} (trusted comment: {comment:?})");
    }
    match comment_field(comment, "version") {
        Some(v) if v == tag => Ok(()),
        Some(v) => bail!("{SIG_ASSET} is for {v}, not {tag}"),
        None => bail!("{SIG_ASSET} names no version (trusted comment: {comment:?})"),
    }
}

/// Verify the minisign signature over the whole file at `path`.
pub fn verify_file(path: &Path, key: &PublicKey, sig: &Signature) -> Result<()> {
    let mut file = std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
    let mut verifier = key
        .verify_stream(sig)
        .map_err(|e| anyhow!("signature: {e}"))?;
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .with_context(|| format!("read {}", path.display()))?;
        if n == 0 {
            break;
        }
        verifier.update(&buf[..n]);
    }
    verifier
        .finalize()
        .map_err(|_| anyhow!("signature does not verify, download discarded"))
}

/// Only aarch64 machines with the binary already in place can self-update; everything else
/// gets pointed at the install one-liner.
pub fn platform_ok(arch: &str, binary_present: bool) -> Result<String> {
    if arch != "aarch64" {
        bail!("releases only ship an aarch64 binary, this machine is {arch}; build from source");
    }
    if !binary_present {
        bail!("/usr/local/bin/rackscreen is not installed; run the install.sh one-liner first");
    }
    Ok("aarch64, /usr/local/bin/rackscreen".to_string())
}

/// The line and exit code for `rackscreen update --check`: 0 up to date, 1 update, 2 unknown.
pub fn decide_check(current: &str, latest: Option<&str>) -> (String, i32) {
    match latest.and_then(|l| parse_version(l).map(|_| l)) {
        None => (format!("current v{current}, latest unknown, unknown"), 2),
        Some(l) => {
            let l = format!("v{}", l.trim().trim_start_matches(['v', 'V']));
            if is_newer(current, &l) {
                (
                    format!("current v{current}, latest {l}, update available"),
                    1,
                )
            } else {
                (format!("current v{current}, latest {l}, up to date"), 0)
            }
        }
    }
}

fn human_size(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.0} kB", bytes as f64 / 1024.0)
    }
}

fn client(timeout: Duration) -> Result<reqwest::blocking::Client> {
    // Same one-shot provider install as `rackscreen_sources::http`; a second call is a no-op.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    reqwest::blocking::Client::builder()
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(10))
        .user_agent(concat!("rackscreen/", env!("CARGO_PKG_VERSION")))
        .build()
        .context("build http client")
}

pub fn fetch_latest() -> Result<Release> {
    let resp = client(Duration::from_secs(10))?
        .get(LATEST_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .context("github releases api")?;
    let status = resp.status();
    let body = resp.text().context("read github response")?;
    if !status.is_success() {
        bail!("github api returned {status}");
    }
    parse_release(&body)
}

pub fn fetch_text(url: &str) -> Result<String> {
    let resp = client(Duration::from_secs(10))?
        .get(url)
        .send()
        .with_context(|| format!("get {url}"))?;
    let status = resp.status();
    let body = resp.text().with_context(|| format!("read {url}"))?;
    if !status.is_success() {
        bail!("{url} returned {status}");
    }
    Ok(body)
}

/// Stream `url` into `dest`, reporting `(downloaded, total)` as it goes.
pub fn download(url: &str, dest: &Path, progress: &mut dyn FnMut(u64, u64)) -> Result<()> {
    let mut resp = client(Duration::from_secs(600))?
        .get(url)
        .send()
        .with_context(|| format!("get {url}"))?;
    if !resp.status().is_success() {
        bail!("{url} returned {}", resp.status());
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file =
        std::fs::File::create(dest).with_context(|| format!("create {}", dest.display()))?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut done = 0u64;
    loop {
        let n = resp.read(&mut buf).context("read download")?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .with_context(|| format!("write {}", dest.display()))?;
        done += n as u64;
        progress(done, total);
    }
    file.sync_all()
        .with_context(|| format!("flush {}", dest.display()))?;
    Ok(())
}

/// `chmod 755` then an atomic rename over the running binary (allowed on Linux).
pub fn install_new_binary(tmp: &Path, dest: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(tmp, std::fs::Permissions::from_mode(0o755))
        .with_context(|| format!("chmod {}", tmp.display()))?;
    std::fs::rename(tmp, dest)
        .with_context(|| format!("rename {} to {}", tmp.display(), dest.display()))?;
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StepId {
    Check,
    Platform,
    Signature,
    Download,
    Verify,
    Install,
    SpiTune,
    Restart,
}

impl StepId {
    pub const ALL: [StepId; 8] = [
        StepId::Check,
        StepId::Platform,
        StepId::Signature,
        StepId::Download,
        StepId::Verify,
        StepId::Install,
        StepId::SpiTune,
        StepId::Restart,
    ];

    pub fn title(self) -> &'static str {
        match self {
            StepId::Check => "Check the latest release",
            StepId::Platform => "Check platform",
            StepId::Signature => "Check the release signature",
            StepId::Download => "Download rackscreen-aarch64",
            StepId::Verify => "Verify the signature",
            StepId::Install => "Install to /usr/local/bin/rackscreen",
            StepId::SpiTune => "Poll SPI1 instead of an interrupt per FIFO fill",
            StepId::Restart => "Restart the service",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Done(String),
    Skipped(String),
    Warn(String),
    Failed(String),
}

#[derive(Clone, Debug)]
pub enum Event {
    Started(StepId),
    Progress {
        done: u64,
        total: u64,
    },
    Finished(StepId, Outcome),
    /// `installed: None` with `ok: true` means "was already up to date".
    Complete {
        installed: Option<String>,
        ok: bool,
    },
}

pub struct Updater {
    pub sh: Arc<dyn Shell>,
    pub paths: Paths,
    pub user: String,
    pub current: String,
}

impl Updater {
    pub fn system(current: &str) -> Updater {
        Updater {
            sh: Arc::new(RealShell),
            paths: Paths::system(),
            user: service_user(),
            current: current.to_string(),
        }
    }

    /// `uname -m`, falling back to the arch this binary was built for.
    pub fn arch(&self) -> String {
        match self.sh.run("uname", &["-m"]) {
            Ok(o) if o.success() && !o.stdout.trim().is_empty() => o.stdout.trim().to_string(),
            _ => std::env::consts::ARCH.to_string(),
        }
    }

    /// Run every step in order, reporting on `events`. Blocks; call from a worker thread.
    pub fn run(&self, events: Sender<Event>) {
        match self.try_run(&events) {
            Ok(installed) => {
                let _ = events.send(Event::Complete {
                    installed,
                    ok: true,
                });
            }
            Err(_) => {
                let _ = events.send(Event::Complete {
                    installed: None,
                    ok: false,
                });
            }
        }
    }

    fn try_run(&self, events: &Sender<Event>) -> Result<Option<String>> {
        let _ = events.send(Event::Started(StepId::Check));
        let release = report(events, StepId::Check, fetch_latest().map(|r| (r, None)))?;
        if !is_newer(&self.current, &release.tag) {
            let _ = events.send(Event::Finished(
                StepId::Check,
                Outcome::Skipped(format!("already up to date (v{})", self.current)),
            ));
            return Ok(None);
        }
        let _ = events.send(Event::Finished(
            StepId::Check,
            Outcome::Done(format!("v{} → {}", self.current, release.tag)),
        ));

        let _ = events.send(Event::Started(StepId::Platform));
        let arch = self.arch();
        report(
            events,
            StepId::Platform,
            platform_ok(&arch, self.paths.binary().exists()).map(|n| ((), Some(n))),
        )?;

        // The signature before the binary: a release that cannot be verified
        // is not downloaded at all, and the installed binary stays as it is.
        let _ = events.send(Event::Started(StepId::Signature));
        let (key, sig) = report(
            events,
            StepId::Signature,
            release_signature(&release, UPDATE_PUBLIC_KEY)
                .map(|ks| (ks, Some(format!("signed for {}", release.tag)))),
        )?;

        let dest = self.paths.binary();
        let tmp = dest.with_file_name("rackscreen.new");
        let _ = events.send(Event::Started(StepId::Download));
        let size = release.asset_size;
        let mut progress = |done: u64, total: u64| {
            let _ = events.send(Event::Progress {
                done,
                total: if total > 0 { total } else { size },
            });
        };
        let downloaded = download(&release.asset_url, &tmp, &mut progress).map(|()| {
            let n = std::fs::metadata(&tmp).map_or(size, |m| m.len());
            ((), Some(human_size(n)))
        });
        self.report_or_clean(events, StepId::Download, &tmp, downloaded)?;

        // Any failure drops rackscreen.new; the running binary is never touched.
        let _ = events.send(Event::Started(StepId::Verify));
        self.report_or_clean(
            events,
            StepId::Verify,
            &tmp,
            verify_file(&tmp, &key, &sig).map(|()| ((), Some("minisign signature valid".into()))),
        )?;

        let _ = events.send(Event::Started(StepId::Install));
        self.report_or_clean(
            events,
            StepId::Install,
            &tmp,
            install_new_binary(&tmp, &dest).map(|()| ((), Some(dest.display().to_string()))),
        )?;

        // Before the restart, so the panels reopen with the driver polling.
        // Not fatal: the panels work without it, only SPI1 is slower.
        let _ = events.send(Event::Started(StepId::SpiTune));
        let tuned = match crate::spi_tune::ensure(&self.paths) {
            Ok(t) => Outcome::Done(t.describe()),
            Err(e) => Outcome::Warn(format!("{e:#}")),
        };
        let _ = events.send(Event::Finished(StepId::SpiTune, tuned));

        let _ = events.send(Event::Started(StepId::Restart));
        let sd = Systemd::new(self.sh.as_ref(), &self.user);
        let outcome = if sd.is_active().unwrap_or(false) {
            match sd.restart() {
                Ok(()) => Outcome::Done(format!("{} restarted", sd.unit())),
                // The new binary is already in place, so a failed restart is not fatal.
                Err(e) => Outcome::Warn(format!("restart failed: {e:#}")),
            }
        } else {
            Outcome::Skipped("service not running".into())
        };
        let _ = events.send(Event::Finished(StepId::Restart, outcome));
        Ok(Some(release.tag))
    }

    /// Report a step and, when it failed, drop the half-written temp file.
    fn report_or_clean<T>(
        &self,
        events: &Sender<Event>,
        id: StepId,
        tmp: &Path,
        r: Result<(T, Option<String>)>,
    ) -> Result<T> {
        if r.is_err() {
            let _ = std::fs::remove_file(tmp);
        }
        report(events, id, r)
    }
}

/// The update key and the release's signature, checked for `release.tag`.
/// Every way this can fail (placeholder key, no `.minisig` asset, a signature
/// from another key or for another version) skips the update.
fn release_signature(release: &Release, key_b64: &str) -> Result<(PublicKey, Signature)> {
    let key = update_key(key_b64)?;
    let url = release.sig_url.as_deref().with_context(|| {
        format!(
            "release {} has no {SIG_ASSET}, so it cannot be verified; update skipped",
            release.tag
        )
    })?;
    let text = fetch_text(url)?;
    let sig = check_signature(&text, &key, &release.tag)?;
    Ok((key, sig))
}

/// Send `Finished` for a step; `None` as the note means the caller reports it itself.
fn report<T>(events: &Sender<Event>, id: StepId, r: Result<(T, Option<String>)>) -> Result<T> {
    match r {
        Ok((v, note)) => {
            if let Some(n) = note {
                let _ = events.send(Event::Finished(id, Outcome::Done(n)));
            }
            Ok(v)
        }
        Err(e) => {
            let _ = events.send(Event::Finished(id, Outcome::Failed(format!("{e:#}"))));
            Err(e)
        }
    }
}

/// `rackscreen update --check`: print one line, return the exit code.
pub fn check_and_print(current: &str) -> i32 {
    let latest = fetch_latest().ok().map(|r| r.tag);
    let (line, code) = decide_check(current, latest.as_deref());
    println!("{line}");
    code
}

/// `rackscreen update`: steps 1-6 with plain stdout lines. Returns the exit code.
pub fn run_cli(current: &str) -> i32 {
    let (tx, rx) = mpsc::channel();
    let updater = Updater::system(current);
    let worker = std::thread::Builder::new()
        .name("update".into())
        .spawn(move || updater.run(tx))
        .expect("spawn updater");
    let mut code = 1;
    let mut last_pct = u64::MAX;
    for ev in rx {
        match ev {
            Event::Started(id) => println!(".. {}", id.title()),
            Event::Progress { done, total } => {
                let pct = (done * 100).checked_div(total).unwrap_or(0);
                if pct / 10 != last_pct / 10 {
                    last_pct = pct;
                    println!("   {pct} %");
                }
            }
            Event::Finished(_, Outcome::Done(n)) => println!("ok   {n}"),
            Event::Finished(_, Outcome::Skipped(n)) => println!("skip {n}"),
            Event::Finished(_, Outcome::Warn(n)) => println!("warn {n}"),
            Event::Finished(_, Outcome::Failed(n)) => println!("FAIL {n}"),
            Event::Complete { installed, ok } => {
                code = match (ok, &installed) {
                    (true, Some(tag)) => {
                        println!("updated to {tag}");
                        0
                    }
                    (true, None) => 0,
                    (false, _) => {
                        println!("update failed");
                        1
                    }
                };
            }
        }
    }
    let _ = worker.join();
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = r#"{
      "tag_name": "v0.3.1",
      "name": "v0.3.1",
      "assets": [
        {"name": "install.sh", "browser_download_url": "https://example/install.sh", "size": 100},
        {"name": "rackscreen-aarch64", "browser_download_url": "https://example/rackscreen-aarch64", "size": 12345678},
        {"name": "rackscreen-aarch64.sha256", "browser_download_url": "https://example/rackscreen-aarch64.sha256", "size": 90},
        {"name": "rackscreen-aarch64.minisig", "browser_download_url": "https://example/rackscreen-aarch64.minisig", "size": 330}
      ]
    }"#;

    #[test]
    fn parses_a_release_with_the_binary_and_its_signature() {
        let r = parse_release(FIXTURE).unwrap();
        assert_eq!(r.tag, "v0.3.1");
        assert_eq!(r.version, (0, 3, 1));
        assert_eq!(r.asset_url, "https://example/rackscreen-aarch64");
        assert_eq!(r.asset_size, 12_345_678);
        assert_eq!(
            r.sig_url.as_deref(),
            Some("https://example/rackscreen-aarch64.minisig")
        );
    }

    #[test]
    fn a_release_without_a_signature_parses_but_is_never_installed() {
        let json = FIXTURE.replace("rackscreen-aarch64.minisig", "notes.txt");
        let r = parse_release(&json).unwrap();
        assert_eq!(r.sig_url, None);
        // Refused before anything is fetched.
        let e = err(release_signature(&r, TEST_KEY));
        assert!(e.contains("has no rackscreen-aarch64.minisig"), "{e}");
        assert!(e.contains("update skipped"), "{e}");
    }

    #[test]
    fn release_without_the_binary_fails() {
        let json = r#"{"tag_name":"v9.9.9","assets":[]}"#;
        assert!(parse_release(json).is_err());
        assert!(parse_release("not json").is_err());
        assert!(parse_release(r#"{"tag_name":"nightly","assets":[]}"#).is_err());
    }

    #[test]
    fn is_newer_only_for_strictly_greater_versions() {
        assert!(is_newer("0.3.0", "v0.3.1"));
        assert!(is_newer("0.3.0", "1.0.0"));
        assert!(!is_newer("0.3.0", "v0.3.0"));
        assert!(!is_newer("0.3.0", "0.2.9"));
        assert!(!is_newer("0.3.0", "banana"));
        assert!(!is_newer("banana", "0.4.0"));
        assert_eq!(parse_version("v1.2.3-rc1"), Some((1, 2, 3)));
        assert_eq!(parse_version("1.2"), None);
        assert_eq!(parse_version("1.2.3.4"), None);
    }

    // The test vector of the minisign-verify crate: a pre-hashed signature
    // of the four bytes `test`, trusted comment `timestamp:…<TAB>file:test`.
    const TEST_KEY: &str = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";
    const TEST_SIG: &str = "untrusted comment: signature from minisign secret key
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=
trusted comment: timestamp:1556193335\tfile:test
y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg==";
    /// A well-formed key with another key id.
    const OTHER_KEY: &str = "RWQBAQEBAQEBAQICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC";

    /// The error of `r`; `Signature` has no `Debug`, so no `unwrap_err`.
    fn err<T>(r: Result<T>) -> String {
        match r {
            Ok(_) => panic!("expected an error"),
            Err(e) => e.to_string(),
        }
    }

    #[test]
    fn the_placeholder_key_refuses_every_update() {
        let e = update_key("PLACEHOLDER-replace-with-the-minisign-public-key")
            .unwrap_err()
            .to_string();
        assert!(e.contains("no update signing key"), "{e}");
        assert!(e.contains("update skipped"), "{e}");
        let r = parse_release(FIXTURE).unwrap();
        // Refused before the signature (or the binary) is fetched.
        let e = err(release_signature(&r, "PLACEHOLDER"));
        assert!(e.contains("no update signing key"), "{e}");
        assert!(update_key("not a key").is_err());
        assert!(update_key(TEST_KEY).is_ok());
    }

    #[test]
    fn the_built_in_key_is_the_placeholder_or_a_valid_key() {
        if !UPDATE_PUBLIC_KEY.starts_with(PLACEHOLDER) {
            update_key(UPDATE_PUBLIC_KEY).expect("UPDATE_PUBLIC_KEY is a minisign public key");
        }
    }

    #[test]
    fn a_signature_from_another_key_or_for_another_file_is_refused() {
        let key = update_key(OTHER_KEY).unwrap();
        let e = err(check_signature(TEST_SIG, &key, "v0.3.1"));
        assert!(e.contains("does not match the update signing key"), "{e}");
        // The right key, but the trusted comment names another file.
        let key = update_key(TEST_KEY).unwrap();
        let e = err(check_signature(TEST_SIG, &key, "v0.3.1"));
        assert!(e.contains("is not for rackscreen-aarch64"), "{e}");
        assert!(check_signature("garbage", &key, "v0.3.1").is_err());
        let huge = "x".repeat(MAX_SIG_BYTES + 1);
        assert!(check_signature(&huge, &key, "v0.3.1").is_err());
    }

    #[test]
    fn the_trusted_comment_must_name_the_binary_and_the_release() {
        let ok = "timestamp:1\tfile:rackscreen-aarch64\tversion:v0.24.0";
        assert!(check_trusted_comment(ok, "v0.24.0").is_ok());
        let e = check_trusted_comment(ok, "v0.25.0")
            .unwrap_err()
            .to_string();
        assert!(e.contains("is for v0.24.0, not v0.25.0"), "{e}");
        let e = check_trusted_comment("file:rackscreen-aarch64", "v0.24.0")
            .unwrap_err()
            .to_string();
        assert!(e.contains("names no version"), "{e}");
        assert!(check_trusted_comment("file:other\tversion:v0.24.0", "v0.24.0").is_err());
        // A field is matched whole: `versions:` is not `version:`.
        assert!(
            check_trusted_comment("file:rackscreen-aarch64\tversions:v0.24.0", "v0.24.0").is_err()
        );
    }

    #[test]
    fn verify_file_checks_the_whole_download() {
        let key = update_key(TEST_KEY).unwrap();
        let sig = Signature::decode(TEST_SIG).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("blob");
        std::fs::write(&f, b"test").unwrap();
        verify_file(&f, &key, &sig).unwrap();
        std::fs::write(&f, b"Test").unwrap();
        let e = verify_file(&f, &key, &sig).unwrap_err().to_string();
        assert!(e.contains("does not verify"), "{e}");
        std::fs::write(&f, b"test\n").unwrap();
        assert!(verify_file(&f, &key, &sig).is_err());
        assert!(verify_file(&dir.path().join("missing"), &key, &sig).is_err());
    }

    #[test]
    fn platform_check_rejects_other_arches_and_missing_installs() {
        assert!(platform_ok("aarch64", true).is_ok());
        let e = platform_ok("x86_64", true).unwrap_err().to_string();
        assert!(e.contains("aarch64 binary"), "{e}");
        assert!(e.contains("build from source"), "{e}");
        let e = platform_ok("aarch64", false).unwrap_err().to_string();
        assert!(e.contains("not installed"), "{e}");
        assert!(e.contains("install.sh"), "{e}");
    }

    #[test]
    fn check_decision_lines_and_exit_codes() {
        assert_eq!(
            decide_check("0.3.0", Some("v0.3.1")),
            ("current v0.3.0, latest v0.3.1, update available".into(), 1)
        );
        assert_eq!(
            decide_check("0.3.0", Some("0.3.0")),
            ("current v0.3.0, latest v0.3.0, up to date".into(), 0)
        );
        assert_eq!(
            decide_check("0.3.0", Some("0.2.0")),
            ("current v0.3.0, latest v0.2.0, up to date".into(), 0)
        );
        assert_eq!(
            decide_check("0.3.0", None),
            ("current v0.3.0, latest unknown, unknown".into(), 2)
        );
        assert_eq!(decide_check("0.3.0", Some("nightly")).1, 2);
    }

    #[test]
    fn install_new_binary_sets_the_mode_and_renames() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let tmp = dir.path().join("rackscreen.new");
        let dest = dir.path().join("rackscreen");
        std::fs::write(&tmp, b"binary").unwrap();
        install_new_binary(&tmp, &dest).unwrap();
        assert!(!tmp.exists());
        let mode = std::fs::metadata(&dest).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o755);
    }

    #[test]
    fn human_sizes_read_sensibly() {
        assert_eq!(human_size(12_345_678), "11.8 MB");
        assert_eq!(human_size(2048), "2 kB");
    }
}
