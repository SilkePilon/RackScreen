//! `/api/power*`: the power controller's status, the power log, setup
//! snippets, the manual actions, the ServiceAccount token and nut-setup.

use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::Json;
use rackscreen_app::config::Config;
use rackscreen_app::power::Command;
use rackscreen_app::power_files::{
    nut_setup_done, read_log, NutSecrets, SECONDARY_USER, TOKEN_FILE,
};
use rackscreen_core::power::machine::Manual;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{ApiError, ApiResult, AppState};

const NO_CONTROLLER: &str = "the power controller is not running (simulator or fake source)";

/// Why a power change is refused while `web.password` is empty.
pub const NEEDS_PASSWORD: &str =
    "Set a web password first (System → Web access): these controls can power off every machine on the UPS.";

/// Anything that can stop the apps, power machines off, or hand out the
/// NUT password needs a password guarding the UI. Cancel never does.
fn require_password(state: &AppState) -> Result<(), ApiError> {
    if state.login_required() {
        Ok(())
    } else {
        Err(ApiError(
            axum::http::StatusCode::FORBIDDEN,
            NEEDS_PASSWORD.into(),
        ))
    }
}
pub(crate) const NUT_SETUP_TIMEOUT: Duration = Duration::from_secs(60);
const ACTION_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_TOKEN_LEN: usize = 8192;

pub const MANIFEST: &str = r#"# RackScreen UPS shutdown: commit this to your GitOps repo.
apiVersion: v1
kind: ServiceAccount
metadata:
  name: rackscreen-power
  namespace: kube-system
---
apiVersion: v1
kind: Secret
metadata:
  name: rackscreen-power-token
  namespace: kube-system
  annotations:
    kubernetes.io/service-account.name: rackscreen-power
type: kubernetes.io/service-account-token
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: rackscreen-power
rules:
  - apiGroups: ["apps"]
    resources: ["deployments", "statefulsets"]
    verbs: ["get", "list", "patch"]
  - apiGroups: ["batch"]
    resources: ["cronjobs"]
    verbs: ["get", "list", "patch"]
  - apiGroups: [""]
    resources: ["nodes"]
    verbs: ["get", "list", "patch"]
  - apiGroups: [""]
    resources: ["pods", "persistentvolumes", "persistentvolumeclaims"]
    verbs: ["get", "list"]
  - apiGroups: ["longhorn.io"]
    resources: ["volumes"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: rackscreen-power
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: rackscreen-power
subjects:
  - kind: ServiceAccount
    name: rackscreen-power
    namespace: kube-system
# Token for the Power page:
#   kubectl -n kube-system get secret rackscreen-power-token -o jsonpath='{.data.token}' | base64 -d
"#;

pub async fn get_power(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
    let s = state
        .hub
        .power_status()
        .ok_or_else(|| ApiError::unavailable(NO_CONTROLLER))?;
    Ok(Json(
        serde_json::to_value(s).map_err(|e| ApiError::internal(e.to_string()))?,
    ))
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    limit: Option<usize>,
}

pub async fn history(
    State(state): State<Arc<AppState>>,
    Query(q): Query<HistoryQuery>,
) -> ApiResult<Value> {
    let limit = q.limit.unwrap_or(300).clamp(1, 2000);
    let mut entries =
        read_log(&state.power_dir, limit).map_err(|e| ApiError::internal(format!("{e:#}")))?;
    entries.reverse();
    Ok(Json(json!({ "entries": entries })))
}

/// `v` when it is a plain host or UPS name, else `placeholder`: config
/// values end up in shell snippets the user pastes.
fn snippet_value<'a>(v: &'a str, placeholder: &'a str) -> &'a str {
    let plain = !v.is_empty()
        && v.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'));
    if plain {
        v
    } else {
        placeholder
    }
}

fn upsmon_lines(ups: &str, host: &str, password: &str) -> String {
    format!(
        "MONITOR {ups}@{host} 1 {SECONDARY_USER} {password} secondary\n\
         SHUTDOWNCMD \"/sbin/shutdown -h +0\"\n"
    )
}

fn node_steps(install: &str, conf_dir: &str, upsmon: &str) -> String {
    format!(
        "{install}\n\
         echo 'MODE=netclient' | sudo tee {conf_dir}/nut.conf\n\
         sudo tee -a {conf_dir}/upsmon.conf <<'EOF'\n{upsmon}EOF\n\
         sudo systemctl enable --now nut-monitor\n"
    )
}

pub async fn setup(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
    let cfg = Config::load_or_default(&state.hub.config_path)
        .map_err(|e| ApiError::internal(format!("{e:#}")))?;
    let secrets =
        NutSecrets::load(&state.power_dir).map_err(|e| ApiError::internal(format!("{e:#}")))?;
    let p = &cfg.power;
    let ups = snippet_value(&p.nut.ups, "<ups-name>");
    let lan = snippet_value(&p.lan_address, "<pi-address>");
    let tailnet = snippet_value(&p.tailnet_address, "<pi-tailscale-address>");
    let password_set = state.login_required();
    // the secondary password lets any machine log in to upsd: not without a web password
    let pw = secrets
        .as_ref()
        .filter(|_| password_set)
        .map(|s| s.secondary_password.clone());
    let upsmon = pw.as_deref().map(|pw| upsmon_lines(ups, lan, pw));
    Ok(Json(json!({
        "nut_setup": nut_setup_done(&state.power_dir),
        "password_set": password_set,
        "ups": p.nut.ups,
        "lan_address": p.lan_address,
        "tailnet_address": p.tailnet_address,
        "user": SECONDARY_USER,
        "password": pw,
        "upsmon_conf": upsmon,
        "fedora": upsmon.as_deref().map(|u| node_steps("sudo dnf install -y nut-client", "/etc/ups", u)),
        "debian": upsmon.as_deref().map(|u| node_steps("sudo apt install -y nut-client", "/etc/nut", u)),
        "truenas": pw.as_ref().map(|pw| json!({
            "identifier": ups,
            "mode": "Secondary (Slave)",
            "remote_host": tailnet,
            "port": p.nut.port,
            "user": SECONDARY_USER,
            "password": pw,
            "shutdown_mode": "UPS reaches low battery",
        })),
        "manifest": MANIFEST,
    })))
}

#[derive(Deserialize)]
pub struct ActionBody {
    action: String,
    #[serde(default)]
    confirm: String,
}

pub async fn action(
    State(state): State<Arc<AppState>>,
    Json(b): Json<ActionBody>,
) -> ApiResult<Value> {
    let m = match b.action.as_str() {
        "dry-run" => Manual::DryRun,
        "app-stop-test" => Manual::AppStopTest,
        "shutdown-now" => Manual::ShutdownNow,
        "cancel" => Manual::Cancel,
        "restore" => Manual::Restore,
        _ => return Err(ApiError::bad_request("unknown action")),
    };
    if m != Manual::Cancel {
        require_password(&state)?;
    }
    if matches!(m, Manual::ShutdownNow | Manual::AppStopTest) && b.confirm.trim() != "shutdown" {
        return Err(ApiError::bad_request("type shutdown to confirm"));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    if !state.hub.power_send(Command::Manual(m, tx)) {
        return Err(ApiError::unavailable(NO_CONTROLLER));
    }
    match tokio::time::timeout(ACTION_TIMEOUT, rx).await {
        Ok(Ok(Ok(()))) => Ok(Json(json!({ "ok": true }))),
        Ok(Ok(Err(why))) => Err(ApiError::conflict(why)),
        _ => Err(ApiError::unavailable("the power controller did not answer")),
    }
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

/// Writes `token` to `dir/power-token` through a 0600 temp file and a
/// rename, so the file is never readable by others, even for a moment.
fn write_token(dir: &Path, token: &str) -> std::io::Result<()> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o750)
        .create(dir)?;
    // one temp file per call: two requests at once never share one
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!("{TOKEN_FILE}.{}.{n}.tmp", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let written = (|| {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)?;
        f.write_all(token.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, dir.join(TOKEN_FILE))
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

pub async fn token(
    State(state): State<Arc<AppState>>,
    Json(b): Json<TokenBody>,
) -> ApiResult<Value> {
    require_password(&state)?;
    let t = b.token.trim();
    // a ServiceAccount token is a JWT: printable ASCII, no spaces
    if t.is_empty() || t.len() > MAX_TOKEN_LEN || !t.chars().all(|c| c.is_ascii_graphic()) {
        return Err(ApiError::bad_request(
            "paste the ServiceAccount token (one line, no spaces)",
        ));
    }
    write_token(&state.power_dir, t)
        .map_err(|e| ApiError::internal(format!("cannot save the token: {e}")))?;
    state.hub.power_send(Command::Reload);
    Ok(Json(json!({ "ok": true })))
}

/// Runs `cmd` while holding `lock`, then `on_exit` once it exits. The lock
/// and `on_exit` go with the child, not with the request: when the wait
/// runs out the child keeps the lock until it exits, so a second run cannot
/// start next to one still going, and `on_exit` still runs when it is done.
async fn run_locked(
    lock: Arc<tokio::sync::Mutex<()>>,
    mut cmd: tokio::process::Command,
    timeout: Duration,
    on_exit: impl FnOnce() + Send + 'static,
) -> Result<std::process::Output, ApiError> {
    let held = lock
        .try_lock_owned()
        .map_err(|_| ApiError::conflict("nut-setup is already running"))?;
    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(false)
        .spawn()
        .map_err(|e| ApiError::internal(format!("cannot run sudo: {e}")))?;
    let run = tokio::spawn(async move {
        let out = child.wait_with_output().await;
        on_exit();
        drop(held);
        out
    });
    match tokio::time::timeout(timeout, run).await {
        Err(_) => Err(ApiError::unavailable(format!(
            "nut-setup is still running after {} s; the checklist updates when it finishes",
            timeout.as_secs()
        ))),
        Ok(Err(e)) => Err(ApiError::internal(format!("nut-setup: {e}"))),
        Ok(Ok(r)) => r.map_err(|e| ApiError::internal(format!("cannot run sudo: {e}"))),
    }
}

pub async fn nut_setup(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
    require_password(&state)?;
    let (program, args, timeout) = &state.nut_setup_cmd;
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args);
    // what nut-setup changed (if anything) is read again once it exits,
    // also when this request stopped waiting for it
    let hub = state.hub.clone();
    let reload = move || {
        hub.power_send(Command::Reload);
    };
    let out = run_locked(state.nut_setup_lock.clone(), cmd, *timeout, reload).await?;
    let mut log: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(String::from)
        .collect();
    log.extend(
        String::from_utf8_lossy(&out.stderr)
            .lines()
            .map(String::from),
    );
    let ok = out.status.success();
    if !ok && log.iter().any(|l| l.contains("a password is required")) {
        log.push("sudo refused: run `sudo rackscreen install` once on the Pi".into());
    }
    Ok(Json(json!({ "ok": ok, "log": log })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippets_never_carry_shell_syntax_from_the_config() {
        assert_eq!(snippet_value("192.168.0.21", "<x>"), "192.168.0.21");
        assert_eq!(snippet_value("fd7a::1", "<x>"), "fd7a::1");
        assert_eq!(snippet_value("", "<x>"), "<x>");
        assert_eq!(snippet_value("a\nEOF\nrm -rf /", "<x>"), "<x>");
        assert_eq!(snippet_value("$(id)", "<x>"), "<x>");
    }

    #[tokio::test]
    async fn the_nut_setup_lock_is_held_until_the_child_exits() {
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        let mut cmd = tokio::process::Command::new("sleep");
        cmd.arg("0.5");
        let r = run_locked(lock.clone(), cmd, Duration::from_millis(50), || {}).await;
        assert_eq!(
            r.unwrap_err().0,
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        );
        // the request gave up; the child still runs and holds the lock
        assert!(lock.try_lock().is_err());
        let again = run_locked(
            lock.clone(),
            tokio::process::Command::new("true"),
            Duration::from_secs(5),
            || {},
        )
        .await;
        assert_eq!(again.unwrap_err().0, axum::http::StatusCode::CONFLICT);
        tokio::time::timeout(Duration::from_secs(5), async {
            while lock.try_lock().is_err() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the lock is free once the child exited");
        let mut echo = tokio::process::Command::new("echo");
        echo.arg("done");
        let out = run_locked(lock.clone(), echo, Duration::from_secs(5), || {})
            .await
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), "done\n");
    }

    #[test]
    fn concurrent_token_writes_do_not_trip_over_each_other() {
        let dir = tempfile::tempdir().unwrap();
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let dir = dir.path().to_path_buf();
                std::thread::spawn(move || {
                    (0..50)
                        .map(|j| write_token(&dir, &format!("t{i}.{j}")))
                        .filter(|r| r.is_err())
                        .count()
                })
            })
            .collect();
        let failed: usize = threads.into_iter().map(|t| t.join().unwrap()).sum();
        assert_eq!(failed, 0);
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "no temp file left behind");
    }

    #[test]
    fn a_new_token_replaces_the_old_one_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TOKEN_FILE);
        std::fs::write(&path, "old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        write_token(dir.path(), "new").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new");
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "no temp file left behind");
    }
}
