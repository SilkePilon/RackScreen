//! `PATCH /api/config`: set some dotted paths of the stored config, all of
//! them or none. Pure; `config_api` loads, checks, saves and applies.

use rackscreen_app::config::Config;
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::config_api::{get_path, merge_secrets, SECRET_PATHS};
use crate::ApiError;

/// `{"set": {"screens.0.cycle_secs": 20}, "expect": {"screens.0.cycle_secs": 15}}`
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PatchBody {
    pub set: Map<String, Value>,
    /// What the client thinks is stored; when it is not, nothing is set.
    #[serde(default)]
    pub expect: Map<String, Value>,
}

fn unknown(path: &str) -> ApiError {
    ApiError::bad_request(format!("unknown setting: {path}"))
}

/// Set `path` in `v`. A key may be new (a field left out of the JSON when it
/// is empty), but what it is in must exist; so must a place in a list.
fn set_path(v: &mut Value, path: &str, to: Value) -> Result<(), ApiError> {
    let (parent, key) = match path.rsplit_once('.') {
        Some((p, k)) => (p.split('.').try_fold(v, step), k),
        None => (Some(v), path),
    };
    match parent {
        Some(Value::Object(o)) => {
            // `merge_secrets` would make a block of it again, all defaults.
            // Another block may be one that can be left out: serde knows.
            let left_out = to.is_null() && !has_secret(path);
            if o.get(key).is_some_and(Value::is_object) && !to.is_object() && !left_out {
                return Err(ApiError::bad_request(format!("{path} must be a block")));
            }
            o.insert(key.to_string(), to);
            Ok(())
        }
        Some(list @ Value::Array(_)) => {
            *step(list, key).ok_or_else(|| unknown(path))? = to;
            Ok(())
        }
        _ => Err(unknown(path)),
    }
}

fn has_secret(block: &str) -> bool {
    SECRET_PATHS.iter().any(|s| {
        s.strip_prefix(block)
            .is_some_and(|rest| rest.starts_with('.'))
    })
}

fn step<'a>(v: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    match v {
        Value::Object(o) => o.get_mut(key),
        Value::Array(a) => a.get_mut(key.parse::<usize>().ok()?),
        _ => None,
    }
}

/// `stored` with the paths of `set` changed, not validated yet. Secrets
/// follow the rule of the whole config: `null` keeps, `""` clears.
pub fn patched(stored: &Config, set: Map<String, Value>) -> Result<Config, ApiError> {
    let before = crate::config_api::to_json(stored)?;
    let mut json = before.clone();
    // sorted, so a block comes before the paths in it
    let mut set: Vec<(String, Value)> = set.into_iter().collect();
    set.sort_by(|a, b| a.0.cmp(&b.0));
    for (path, to) in set {
        set_path(&mut json, &path, to)?;
    }
    merge_secrets(&mut json, &before);
    let mut ignored = None;
    let cfg = serde_ignored::deserialize(json, |path| {
        ignored.get_or_insert_with(|| path.to_string());
    })
    .map_err(|e| ApiError::bad_request(format!("config: {e}")))?;
    match ignored {
        Some(path) => Err(unknown(&path)),
        None => Ok(cfg),
    }
}

/// The first path of `expect` whose value in `masked` (the config as the
/// client sees it) is another one.
pub fn unexpected<'a>(masked: &Value, expect: &'a Map<String, Value>) -> Option<&'a str> {
    expect
        .iter()
        .find(|(path, want)| !same(get_path(masked, path).unwrap_or(&Value::Null), want))
        .map(|(path, _)| path.as_str())
}

/// Equal for the config: 25 is 25.0, the `f32` nearest to 0.3 is 0.3, and a
/// field that is left out when empty is the same as an empty one.
fn same(a: &Value, b: &Value) -> bool {
    let empty = |v: &Value| match v {
        Value::Null => true,
        Value::String(s) => s.is_empty(),
        Value::Array(a) => a.is_empty(),
        _ => false,
    };
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            x == y
                || (x.is_f64() || y.is_f64())
                    && x.as_f64().map(|n| n as f32) == y.as_f64().map(|n| n as f32)
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            let get = |o: &Map<String, Value>, k: &String| o.get(k).cloned().unwrap_or(Value::Null);
            x.keys()
                .chain(y.keys())
                .all(|k| same(&get(x, k), &get(y, k)))
        }
        _ => a == b || empty(a) && empty(b),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_app::config::RoleEntry;
    use serde_json::json;

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    fn stored() -> Config {
        let mut c = Config::default();
        c.github.token = "old".into();
        c
    }

    #[test]
    fn sets_fields_places_and_whole_blocks() {
        let c = patched(
            &stored(),
            map(json!({
                "shows.every_mins": 20,
                "screens.1.roles": ["moon", {"role": "iss", "secs": 30}],
                "screens.0.roles.0": "weather",
                "gifs": [{"name": "cat", "url": "https://example.com/cat.gif"}],
                "power.mode": "off",
                "github": {"enabled": true},
            })),
        )
        .unwrap();
        let mut want = stored();
        want.shows.every_mins = 20;
        want.screens[1].roles = vec![
            "moon".into(),
            RoleEntry {
                role: "iss".into(),
                secs: Some(30),
            },
        ];
        want.screens[0].roles[0] = "weather".into();
        want.gifs = c.gifs.clone();
        want.power.mode = c.power.mode;
        want.github.enabled = true;
        assert_eq!(c, want, "and nothing else, the token included");
        assert_eq!(c.gifs[0].name, "cat");
        assert_ne!(c.power.mode, stored().power.mode);
    }

    #[test]
    fn only_a_block_that_can_be_left_out_takes_null() {
        let mut c = stored();
        c.transitions.shows = Some(Default::default());
        let set = |path: &str| patched(&c, map(json!({ path: null })));
        assert_eq!(set("transitions.shows").unwrap().transitions.shows, None);
        for path in ["github", "web", "media", "shows", "transitions"] {
            let e = set(path).unwrap_err();
            assert_eq!(e.0, axum::http::StatusCode::BAD_REQUEST, "{path}");
        }
    }

    #[test]
    fn secrets_are_kept_cleared_and_set() {
        let token = |v: Value| {
            patched(&stored(), map(json!({ "github.token": v })))
                .unwrap()
                .github
                .token
        };
        assert_eq!(token(Value::Null), "old");
        assert_eq!(token(json!("")), "");
        assert_eq!(token(json!("new")), "new");
    }

    #[test]
    fn unknown_paths_and_bad_values_are_errors() {
        for (path, value) in [
            ("nope", json!(1)),
            ("shows.nope", json!(1)),
            ("nope.every_mins", json!(1)),
            ("shows.every_mins.x", json!(1)),
            ("screens.4.cycle_secs", json!(20)),
            ("screens.x.cycle_secs", json!(20)),
            ("screens.0.nope", json!(1)),
            ("screens.0.roles", json!([{"role": "cpu", "nope": 1}])),
            ("", json!(1)),
        ] {
            let e = patched(&stored(), map(json!({ path: value }))).unwrap_err();
            assert_eq!(e.0, axum::http::StatusCode::BAD_REQUEST, "{path}");
            assert!(e.1.contains("unknown setting"), "{path}: {}", e.1);
        }
        let e = patched(&stored(), map(json!({"shows.every_mins": "often"}))).unwrap_err();
        assert!(e.1.contains("often"), "{}", e.1);
    }

    #[test]
    fn expect_compares_like_a_config() {
        let mut c = stored();
        c.display.brightness = 0.3;
        c.location.lat = Some(52.0);
        let (masked, _) = crate::config_api::masked(&c).unwrap();
        let off = |expect: Value| unexpected(&masked, &map(expect)).map(str::to_string);
        assert_eq!(
            off(json!({
                "display.brightness": 0.3,
                "location.lat": 52,
                "gifs": [],
                "location.lon": null,
                "github.token": null,
                "screens.0.roles": masked["screens"][0]["roles"],
            })),
            None
        );
        assert_eq!(off(json!({"location.lat": 52.5})).unwrap(), "location.lat");
        assert_eq!(off(json!({"display.fps": 61})).unwrap(), "display.fps");
        assert_eq!(
            off(json!({"screens.0.roles": []})).unwrap(),
            "screens.0.roles"
        );
    }
}
