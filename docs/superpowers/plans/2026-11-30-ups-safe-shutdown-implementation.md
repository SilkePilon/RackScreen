# UPS Safe Shutdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When mains fails for longer than the UPS can carry, RackScreen stops the cluster's apps cleanly, raises NUT FSD so every machine on the UPS powers itself off, lets the UPS power-cycle, and puts the apps back after boot; with a Power page and a four-panel outage view.

**Architecture:** NUT does the power-offs (`upsmon` secondaries on the 7 nodes and TrueNAS, primary on the RackScreen Pi). A long-lived power controller in the RackScreen process (its own thread, outside the monitor that restarts on every config save) reads `upsd` on localhost, runs a pure state machine (`core::power::machine`), executes its actions (k8s scale-down via a dedicated ServiceAccount, FSD) and publishes a `PowerStatus` through the `Hub`. The render loop turns that into panel takeovers; the web crate exposes it on `/api/power*`. Root-only bits live in two subcommands: `rackscreen nut-setup` (sudoers, from the web UI) and `rackscreen power-final` (NUT's `SHUTDOWNCMD`).

**Tech Stack:** Rust workspace (tokio, kube 4.2 / k8s-openapi 0.28, serde, axum 0.8), React + TypeScript + TanStack Query web UI, NUT 2.8 network protocol.

**Spec:** `docs/superpowers/specs/2026-11-30-ups-safe-shutdown-design.md`

## Global Constraints

- New config block `power:` with the exact defaults of spec section 9; `mode` defaults to `dry`; the block is skipped when serialising a default config (same pattern as `portwatch`).
- Two config fields not in the spec's section 9 list are added: `power.lan_address` (default `""`, the Pi address the k3s nodes use, e.g. `192.168.0.21`) and `power.tailnet_address` (default `""`, the Pi address TrueNAS uses, e.g. `100.125.40.71`). Task 6 adds them to the spec too.
- State directory for everything power-related: `/var/lib/rackscreen` (created by `nut-setup`, owned by the service user, mode 0750). Files: `nut.json` (0600), `power-token` (0600), `power-restore.json`, `power-log.jsonl`, `power-hosts.json`.
- NUT: UPS name from `power.nut.ups` (default `apc`), `upsd` at `power.nut.host:power.nut.port` (default `127.0.0.1:3493`). RackScreen's NUT user is `rackscreen` (`actions = FSD`), the secondaries' user is `secondary` (`upsmon secondary`). RackScreen never sends `LOGIN` (it must not count as a client).
- `argocd` is never in the scale plan; its `argocd-application-controller` StatefulSet is paused first and resumed last.
- Default keep list: `kube-system, longhorn-system, tailscale, kured, external-secrets, pihole`.
- NAS-writer CSI drivers: `smb.csi.k8s.io`, `nfs.csi.k8s.io`, plus inline `nfs` volumes.
- Panel copy and look: P2 style (Outfit, no gradients, no icons above numbers), existing icons only: `ms-battery_charging_full`, `ms-timer`, `ms-deployed_code`, `ms-bolt`.
- No new crates beyond: `serde` (workspace) in `rackscreen-core`, `secrecy` (same major as kube's, see Task 5) in `rackscreen-sources`.
- Version bump to `0.22.0` in Task 12 only.
- Commit messages: conventional (`feat:`, `fix:`, `docs:`, `chore:`), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Run the whole workspace test suite with `cargo test --workspace` and clippy with `cargo clippy --workspace --all-targets -- -D warnings` at the end of every Rust task; the web UI with `cd web && npm run typecheck && npm run lint && npm run build` at the end of every web task.

## File structure

| File | Responsibility |
|---|---|
| `crates/core/src/power/mod.rs` | `Mode`, `UpsReading`, `Triggers`, `Settings`, recommendations, warnings (pure) |
| `crates/core/src/power/machine.rs` | outage state machine, `PowerView`, `Progress` (pure) |
| `crates/core/src/power/plan.rs` | cluster snapshot types, stop plan, restore file (pure) |
| `crates/sources/src/nut.rs` | NUT network protocol client |
| `crates/sources/src/k8s_power.rs` | `Cluster` trait, kube implementation, stop / wait / restore steps |
| `crates/app/src/config.rs` | `PowerCfg` and validation |
| `crates/app/src/power.rs` | power controller thread, log file, measured numbers, hub handle |
| `crates/app/src/hub.rs` | power handle storage and accessors |
| `crates/ops/src/nut_setup.rs` | `rackscreen nut-setup` |
| `crates/ops/src/power_final.rs` | `rackscreen power-final` |
| `crates/core/src/p2/roles/outage.rs` | the four outage panel screens |
| `crates/core/src/{event,model,scene_model}.rs`, `crates/app/src/runloop.rs` | takeover wiring, NUT-fed `ups` role |
| `crates/web/src/power.rs` | `/api/power*` |
| `web/src/pages/power.tsx`, `web/src/lib/power.ts`, `web/src/mock/power.ts` | Power page, its API types, mock |

---
### Task 1: Core power types, triggers, recommendations

**Files:**
- Modify: `crates/core/Cargo.toml` (add `serde`)
- Modify: `crates/core/src/lib.rs` (add `pub mod power;`)
- Create: `crates/core/src/power/mod.rs`
- Create: `crates/core/src/power/machine.rs` (empty module stub, filled in Task 2)
- Create: `crates/core/src/power/plan.rs` (empty module stub, filled in Task 3)

**Interfaces:**
- Produces: `rackscreen_core::power::{Mode, UpsReading, Triggers, Trigger, Settings, Measured, Discharge, Recs, Warning, full_runtime, recommend, warnings, DEFAULT_APP_STOP_SECS, DEFAULT_HOSTS_OFF_SECS, PI_OFF_SECS}`.
- `UpsReading::from_vars(&[(String, String)]) -> UpsReading`, `UpsReading::load_w(&self) -> f32`.
- `Triggers::fired(&self, &UpsReading, on_battery_for: f64) -> Option<Trigger>`; `Triggers::next(&self, &UpsReading, on_battery_for: f64, full_runtime: Option<u32>) -> Option<(Trigger, u32)>`.
- `recommend(&Measured, &UpsReading, failsafe_runtime_secs: u32) -> Recs`; `warnings(&Recs, &UpsReading, failsafe_runtime_secs: u32, missing: &[String]) -> Vec<Warning>`.

- [ ] **Step 1: Add serde to core and the module skeleton**

`crates/core/Cargo.toml`, under `[dependencies]`:

```toml
serde = { workspace = true }
```

(Check the root `Cargo.toml` `[workspace.dependencies]` has `serde` with the `derive` feature; it does, `crates/app` uses `serde.workspace = true` with `#[derive(Serialize, Deserialize)]`.)

`crates/core/src/lib.rs`: add `pub mod power;` in alphabetical order (after `pub mod portwatch;`).

`crates/core/src/power/machine.rs` and `crates/core/src/power/plan.rs`: create each with one line:

```rust
//! Filled in by a later task.
```

- [ ] **Step 2: Write the failing tests**

Create `crates/core/src/power/mod.rs` with only the test module first:

```rust
//! UPS safe shutdown: settings, UPS readings, trigger rules and the
//! recommendations the web UI shows. Pure; `app::power` does the I/O.

pub mod machine;
pub mod plan;

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn reading(on_battery: bool, charge: f32, runtime: u32, load: f32) -> UpsReading {
        UpsReading {
            on_battery,
            charge_pct: Some(charge),
            runtime_secs: Some(runtime),
            load_pct: load,
            nominal_w: 900.0,
            offdelay_secs: 20,
            ..UpsReading::default()
        }
    }

    #[test]
    fn reading_from_upsd_vars() {
        let r = UpsReading::from_vars(&vars(&[
            ("ups.status", "OB LB FSD"),
            ("battery.charge", "36"),
            ("battery.runtime", "522"),
            ("ups.load", "7"),
            ("input.voltage", "221.0"),
            ("ups.realpower.nominal", "900"),
            ("ups.delay.shutdown", "20"),
        ]));
        assert!(r.on_battery && r.low_battery && r.fsd && !r.charging);
        assert_eq!(r.charge_pct, Some(36.0));
        assert_eq!(r.runtime_secs, Some(522));
        assert_eq!(r.load_pct, 7.0);
        assert_eq!(r.input_v, 221.0);
        assert_eq!(r.offdelay_secs, 20);
        assert!((r.load_w() - 63.0).abs() < 0.01);

        let online = UpsReading::from_vars(&vars(&[("ups.status", "OL CHRG")]));
        assert!(!online.on_battery && online.charging);
        assert_eq!(online.charge_pct, None);
        assert_eq!(online.runtime_secs, None);
        // the APC default when the UPS does not say
        assert_eq!(online.offdelay_secs, 20);
    }

    #[test]
    fn triggers_fire_in_order_and_only_on_battery() {
        let t = Triggers {
            runtime_left_secs: Some(360),
            on_battery_secs: Some(600),
            charge_pct: Some(50.0),
        };
        assert_eq!(t.fired(&reading(false, 10.0, 10, 7.0), 9999.0), None);
        assert_eq!(
            t.fired(&reading(true, 40.0, 300, 7.0), 700.0),
            Some(Trigger::RuntimeLeft)
        );
        assert_eq!(
            t.fired(&reading(true, 40.0, 900, 7.0), 700.0),
            Some(Trigger::OnBattery)
        );
        assert_eq!(
            t.fired(&reading(true, 40.0, 900, 7.0), 10.0),
            Some(Trigger::Charge)
        );
        assert_eq!(t.fired(&reading(true, 80.0, 900, 7.0), 10.0), None);
        // an unknown runtime or charge never fires its rule
        let mut r = reading(true, 80.0, 900, 7.0);
        r.runtime_secs = None;
        r.charge_pct = None;
        assert_eq!(t.fired(&r, 10.0), None);
        let off = Triggers {
            runtime_left_secs: None,
            on_battery_secs: None,
            charge_pct: None,
        };
        assert_eq!(off.fired(&reading(true, 1.0, 1, 7.0), 9999.0), None);
    }

    #[test]
    fn next_trigger_is_the_soonest() {
        let t = Triggers {
            runtime_left_secs: Some(360),
            on_battery_secs: Some(600),
            charge_pct: Some(30.0),
        };
        // runtime 900 -> 540 s; battery 600-100 -> 500 s; charge (40-30)% of 1450 -> 145 s
        assert_eq!(
            t.next(&reading(true, 40.0, 900, 7.0), 100.0, Some(1450)),
            Some((Trigger::Charge, 145))
        );
        // without a full runtime the charge rule has no estimate
        assert_eq!(
            t.next(&reading(true, 40.0, 900, 7.0), 100.0, None),
            Some((Trigger::OnBattery, 500))
        );
        assert_eq!(
            t.next(&reading(true, 40.0, 900, 7.0), 600.0, None),
            Some((Trigger::OnBattery, 0))
        );
    }

    #[test]
    fn recommendations_from_defaults() {
        let ups = reading(false, 36.0, 522, 7.0);
        let r = recommend(&Measured::default(), &ups, 180);
        // 120 + 90 + 20 + 30
        assert_eq!(r.shutdown_needs_secs, 260);
        // 390 rounded up to 420; 180 + 60 = 240 is lower
        assert_eq!(r.runtime_left_secs, 420);
        // 522 / 0.36
        assert_eq!(r.full_runtime_secs, Some(1450));
        // half of 1450 = 725 -> 720, capped at 600
        assert_eq!(r.on_battery_secs, 600);
        // 420 / 1450 = 29 % + 10
        assert!((r.charge_pct - 38.97).abs() < 0.1, "{}", r.charge_pct);
        // 90 + 30 + 20
        assert_eq!(r.failsafe_runtime_secs, 140);
    }

    #[test]
    fn recommendations_use_measurements() {
        let ups = reading(true, 50.0, 600, 10.0); // 90 W
        let m = Measured {
            app_stop_secs: Some(200),
            hosts_off_secs: Some(150),
            discharge: vec![
                Discharge { load_w: 400.0, pct_per_min: 20.0 },
                Discharge { load_w: 95.0, pct_per_min: 5.0 },
            ],
        };
        let r = recommend(&m, &ups, 600);
        assert_eq!(r.shutdown_needs_secs, 400);
        // 600 rounded is 600, but failsafe 600 + 60 wins
        assert_eq!(r.runtime_left_secs, 660);
        // the 95 W measurement is within 20 % of 90 W: 100 / 5 = 20 min
        assert_eq!(r.full_runtime_secs, Some(1200));
        assert_eq!(r.on_battery_secs, 600);
        assert_eq!(r.failsafe_runtime_secs, 200);
        // no full runtime at all: fixed fallbacks
        let mut blind = ups.clone();
        blind.charge_pct = None;
        let r = recommend(&Measured::default(), &blind, 180);
        assert_eq!(r.full_runtime_secs, None);
        assert_eq!(r.on_battery_secs, 600);
        assert_eq!(r.charge_pct, 50.0);
    }

    #[test]
    fn warnings_list() {
        let mut ups = reading(true, 36.0, 200, 7.0);
        ups.charging = true;
        let r = recommend(&Measured::default(), &ups, 120);
        let w = warnings(&r, &ups, 120, &["truenas-scale".to_string()]);
        assert_eq!(
            w,
            vec![
                Warning::NotEnoughRuntime { needs_secs: 260, have_secs: 200 },
                Warning::Charging { pct: 36.0 },
                Warning::HostsMissing { names: vec!["truenas-scale".into()] },
                Warning::FailsafeShort { failsafe_secs: 120, needs_secs: 140 },
            ]
        );
        let calm = reading(false, 100.0, 1500, 7.0);
        let r = recommend(&Measured::default(), &calm, 180);
        assert!(warnings(&r, &calm, 180, &[]).is_empty());
    }
}
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cargo test -p rackscreen-core power::tests`
Expected: compile errors (`UpsReading`, `Triggers`, … not found).

- [ ] **Step 4: Implement**

Insert above the test module in `crates/core/src/power/mod.rs`:

```rust
use serde::{Deserialize, Serialize};

/// `power.mode`: `dry` runs everything except the actions.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Off,
    #[default]
    Dry,
    Armed,
}

/// One reading of the UPS from `upsd` (`LIST VAR`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct UpsReading {
    pub on_battery: bool,
    pub low_battery: bool,
    pub fsd: bool,
    pub charging: bool,
    pub charge_pct: Option<f32>,
    pub runtime_secs: Option<u32>,
    pub load_pct: f32,
    pub input_v: f32,
    /// `ups.realpower.nominal` in W; 0 when unknown.
    pub nominal_w: f32,
    /// `ups.delay.shutdown`: how long the UPS waits before cutting output.
    pub offdelay_secs: u32,
}

/// APC's default off-delay when the UPS does not report one.
pub const DEFAULT_OFFDELAY_SECS: u32 = 20;

impl UpsReading {
    pub fn from_vars(vars: &[(String, String)]) -> UpsReading {
        let get = |k: &str| vars.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        let num = |k: &str| get(k).and_then(|v| v.trim().parse::<f32>().ok());
        let status: Vec<&str> = get("ups.status").unwrap_or("").split_whitespace().collect();
        let flag = |f: &str| status.contains(&f);
        UpsReading {
            on_battery: flag("OB"),
            low_battery: flag("LB"),
            fsd: flag("FSD"),
            charging: flag("CHRG"),
            charge_pct: num("battery.charge"),
            runtime_secs: num("battery.runtime").map(|v| v.max(0.0) as u32),
            load_pct: num("ups.load").unwrap_or(0.0),
            input_v: num("input.voltage").unwrap_or(0.0),
            nominal_w: num("ups.realpower.nominal").unwrap_or(0.0),
            offdelay_secs: num("ups.delay.shutdown")
                .map(|v| v.max(0.0) as u32)
                .unwrap_or(DEFAULT_OFFDELAY_SECS),
        }
    }

    pub fn load_w(&self) -> f32 {
        self.load_pct / 100.0 * self.nominal_w
    }
}

/// Which rule started a shutdown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    RuntimeLeft,
    OnBattery,
    Charge,
    /// A button on the web UI.
    Manual,
}

/// The enabled trigger rules; `None` is switched off.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Triggers {
    pub runtime_left_secs: Option<u32>,
    pub on_battery_secs: Option<u32>,
    pub charge_pct: Option<f32>,
}

impl Triggers {
    /// The first rule that holds, checked in the order runtime, time on
    /// battery, charge. Only on battery; an unknown value never fires.
    pub fn fired(&self, ups: &UpsReading, on_battery_for: f64) -> Option<Trigger> {
        if !ups.on_battery {
            return None;
        }
        if let (Some(limit), Some(have)) = (self.runtime_left_secs, ups.runtime_secs) {
            if have < limit {
                return Some(Trigger::RuntimeLeft);
            }
        }
        if let Some(limit) = self.on_battery_secs {
            if on_battery_for >= limit as f64 {
                return Some(Trigger::OnBattery);
            }
        }
        if let (Some(limit), Some(have)) = (self.charge_pct, ups.charge_pct) {
            if have < limit {
                return Some(Trigger::Charge);
            }
        }
        None
    }

    /// The rule expected to fire first and the seconds until it does. The
    /// charge rule needs `full_runtime` (seconds a full battery lasts now).
    pub fn next(
        &self,
        ups: &UpsReading,
        on_battery_for: f64,
        full_runtime: Option<u32>,
    ) -> Option<(Trigger, u32)> {
        let mut best: Option<(Trigger, u32)> = None;
        let mut offer = |t: Trigger, secs: u32| {
            if best.is_none_or(|(_, b)| secs < b) {
                best = Some((t, secs));
            }
        };
        if let (Some(limit), Some(have)) = (self.runtime_left_secs, ups.runtime_secs) {
            offer(Trigger::RuntimeLeft, have.saturating_sub(limit));
        }
        if let Some(limit) = self.on_battery_secs {
            offer(
                Trigger::OnBattery,
                (limit as f64 - on_battery_for).max(0.0) as u32,
            );
        }
        if let (Some(limit), Some(have), Some(full)) =
            (self.charge_pct, ups.charge_pct, full_runtime)
        {
            let frac = ((have - limit).max(0.0) / 100.0) as f64;
            offer(Trigger::Charge, (frac * full as f64).round() as u32);
        }
        best
    }
}

/// What the state machine needs from `power:`.
#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub mode: Mode,
    pub triggers: Triggers,
    pub takeover_delay_secs: u32,
    pub app_stop_timeout_secs: u32,
    pub volume_detach_timeout_secs: u32,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            mode: Mode::Dry,
            triggers: Triggers {
                runtime_left_secs: Some(360),
                on_battery_secs: Some(600),
                charge_pct: None,
            },
            takeover_delay_secs: 5,
            app_stop_timeout_secs: 180,
            volume_detach_timeout_secs: 120,
        }
    }
}

/// Charge lost per minute at one load, from a real outage.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Discharge {
    pub load_w: f32,
    pub pct_per_min: f32,
}

/// Numbers measured on earlier runs; `None` until measured.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Measured {
    pub app_stop_secs: Option<u32>,
    pub hosts_off_secs: Option<u32>,
    /// Oldest first.
    pub discharge: Vec<Discharge>,
}

pub const DEFAULT_APP_STOP_SECS: u32 = 120;
pub const DEFAULT_HOSTS_OFF_SECS: u32 = 90;
/// The RackScreen Pi's own power-off.
pub const PI_OFF_SECS: u32 = 30;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Recs {
    pub shutdown_needs_secs: u32,
    pub runtime_left_secs: u32,
    pub on_battery_secs: u32,
    pub charge_pct: f32,
    pub failsafe_runtime_secs: u32,
    pub full_runtime_secs: Option<u32>,
}

fn ceil_min(secs: u32) -> u32 {
    secs.div_ceil(60) * 60
}

/// Seconds a full battery lasts at the current load: the newest measured
/// discharge within ±20 % of the load, else the UPS's runtime scaled up from
/// its charge.
pub fn full_runtime(m: &Measured, ups: &UpsReading) -> Option<u32> {
    let w = ups.load_w();
    if w > 0.0 {
        if let Some(d) = m
            .discharge
            .iter()
            .rev()
            .find(|d| d.pct_per_min > 0.0 && (d.load_w - w).abs() <= 0.2 * w)
        {
            return Some((100.0 / d.pct_per_min * 60.0).round() as u32);
        }
    }
    match (ups.runtime_secs, ups.charge_pct) {
        (Some(r), Some(c)) if c > 0.0 => Some((r as f32 / (c / 100.0)).round() as u32),
        _ => None,
    }
}

pub fn recommend(m: &Measured, ups: &UpsReading, failsafe_runtime_secs: u32) -> Recs {
    let app = m.app_stop_secs.unwrap_or(DEFAULT_APP_STOP_SECS);
    let hosts = m.hosts_off_secs.unwrap_or(DEFAULT_HOSTS_OFF_SECS);
    let needs = app + hosts + ups.offdelay_secs + PI_OFF_SECS;
    let runtime_left = ceil_min(needs * 3 / 2).max(failsafe_runtime_secs + 60);
    let full = full_runtime(m, ups);
    let on_battery = match full {
        Some(f) => (f / 2 / 60 * 60).clamp(60, 600),
        None => 600,
    };
    let charge = match full {
        Some(f) if f > 0 => (runtime_left as f32 / f as f32 * 100.0 + 10.0).clamp(5.0, 95.0),
        _ => 50.0,
    };
    Recs {
        shutdown_needs_secs: needs,
        runtime_left_secs: runtime_left,
        on_battery_secs: on_battery,
        charge_pct: charge,
        failsafe_runtime_secs: hosts + PI_OFF_SECS + ups.offdelay_secs,
        full_runtime_secs: full,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Warning {
    /// The UPS has less runtime now than a shutdown needs.
    NotEnoughRuntime { needs_secs: u32, have_secs: u32 },
    Charging { pct: f32 },
    HostsMissing { names: Vec<String> },
    /// The low-battery failsafe fires later than the hosts need to power off.
    FailsafeShort { failsafe_secs: u32, needs_secs: u32 },
}

pub fn warnings(
    recs: &Recs,
    ups: &UpsReading,
    failsafe_runtime_secs: u32,
    missing: &[String],
) -> Vec<Warning> {
    let mut out = Vec::new();
    if let Some(have) = ups.runtime_secs {
        if have < recs.shutdown_needs_secs {
            out.push(Warning::NotEnoughRuntime {
                needs_secs: recs.shutdown_needs_secs,
                have_secs: have,
            });
        }
    }
    if let Some(pct) = ups.charge_pct {
        if ups.charging && pct < 90.0 {
            out.push(Warning::Charging { pct });
        }
    }
    if !missing.is_empty() {
        out.push(Warning::HostsMissing {
            names: missing.to_vec(),
        });
    }
    if failsafe_runtime_secs < recs.failsafe_runtime_secs {
        out.push(Warning::FailsafeShort {
            failsafe_secs: failsafe_runtime_secs,
            needs_secs: recs.failsafe_runtime_secs,
        });
    }
    out
}
```

Note `Option::is_none_or` needs Rust 1.82+; the toolchain is `stable`, so it is available.

- [ ] **Step 5: Run the tests**

Run: `cargo test -p rackscreen-core power::tests`
Expected: 6 passed.

- [ ] **Step 6: Workspace checks and commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
Expected: all pass.

```bash
git add crates/core/Cargo.toml crates/core/src/lib.rs crates/core/src/power
git commit -m "feat: core power types, triggers and recommendations

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 2: Outage state machine

**Files:**
- Modify: `crates/core/src/power/machine.rs` (replace the stub)

**Interfaces:**
- Consumes (Task 1): `Mode`, `Settings`, `Trigger`, `Triggers::{fired, next}`, `UpsReading`.
- Produces: `rackscreen_core::power::machine::{Machine, State, RunKind, Input, Manual, Action, Progress, Stage, PowerView, POWER_BACK_SECS}`.
- `Machine::new(Settings) -> Machine`, `state(&self) -> &State`, `settings(&self) -> &Settings`, `set_settings(&mut self, Settings)`, `ups(&self) -> Option<&UpsReading>`, `on_battery_for(&self, now: f64) -> f64`, `allowed(&self, Manual) -> Result<(), &'static str>`, `step(&mut self, now: f64, Input) -> Vec<Action>`, `view(&self, now: f64, Progress, full_runtime: Option<u32>) -> Option<PowerView>`.
- `now` is seconds on any monotonic clock (the controller uses seconds since it started).

Rules (spec section 2):
- `OB` edge: remember `on_battery_since`; `Idle` becomes `OnBattery` unless `mode == Off`.
- Triggers are checked after every input while `OnBattery`, `Restoring` (abort the restore first) or `RestoreFailed`. `armed` starts a `Real` run, `dry` a `Dry` run.
- `StoppingApps` → (`StepDone`) → `WaitingVolumes` → (`StepDone`) → `Fsd`. `Real` emits `Fsd { dry: false }` and stays in `Fsd` forever. `Dry` emits `Fsd { dry: true }`: an outage-triggered dry run stays in `Fsd` until mains returns, a manual dry run goes straight to `Idle`. `AppStopTest` goes to `Restoring` instead of FSD.
- Timeouts: `app_stop_timeout_secs` in `StoppingApps` → `AbortStep`, then straight to the FSD step (volumes skipped). `volume_detach_timeout_secs` in `WaitingVolumes` → `AbortStep`, then the FSD step.
- Mains-return edge (`OB` → not `OB`) during an outage-triggered `StoppingApps`/`WaitingVolumes`: `AbortStep`; `Real` → `Restoring` + `Restore`, `Dry` → `Idle`. During `Fsd`: `Real` ignores it, `Dry` → `Idle`. Manual runs (trigger `Manual`) are not cancelled by mains.
- `PowerBack` view for `POWER_BACK_SECS` (10) after a mains-return edge if the takeover was showing, unless a run is still going.
- `view` is `None` in `Idle` (outside power-back), in `RestoreFailed`, and in `OnBattery` with `mode == Off`. `takeover` is true for `OnBattery` after `takeover_delay_secs`, every run state except an `AppStopTest`, and `PowerBack`; `Restoring` has `takeover: false` (the model shows it on panel 3 only).

- [ ] **Step 1: Write the failing tests**

Put this at the bottom of `crates/core/src/power/machine.rs` (after replacing the stub line with the module doc `//! The outage state machine (spec section 2). Pure: inputs in, actions out.`):

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::power::{Mode, Settings, Trigger, Triggers, UpsReading};

    fn settings(mode: Mode) -> Settings {
        Settings {
            mode,
            triggers: Triggers {
                runtime_left_secs: Some(360),
                on_battery_secs: Some(600),
                charge_pct: None,
            },
            takeover_delay_secs: 5,
            app_stop_timeout_secs: 180,
            volume_detach_timeout_secs: 120,
        }
    }

    fn ups(on_battery: bool, runtime: u32) -> Input {
        Input::Ups(UpsReading {
            on_battery,
            charge_pct: Some(50.0),
            runtime_secs: Some(runtime),
            load_pct: 7.0,
            nominal_w: 900.0,
            offdelay_secs: 20,
            ..UpsReading::default()
        })
    }

    /// The actions without the log lines.
    fn acts(v: Vec<Action>) -> Vec<Action> {
        v.into_iter().filter(|a| !matches!(a, Action::Log(_))).collect()
    }

    fn done(m: &mut Machine, now: f64) -> Vec<Action> {
        acts(m.step(now, Input::StepDone { ok: true, error: None }))
    }

    #[test]
    fn on_battery_then_takeover_after_the_delay() {
        let mut m = Machine::new(settings(Mode::Armed));
        assert_eq!(acts(m.step(0.0, ups(false, 1500))), vec![]);
        assert_eq!(m.view(0.0, Progress::default(), None), None);
        assert_eq!(acts(m.step(10.0, ups(true, 1500))), vec![]);
        assert_eq!(m.state(), &State::OnBattery { since: 10.0 });
        let v = m.view(12.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::OnBattery, false));
        let v = m.view(15.0, Progress::default(), None).unwrap();
        assert!(v.takeover);
        // runtime 1500 - 360 = 1140 s, battery 600 - 5 = 595 s
        assert_eq!(v.next, Some((Trigger::OnBattery, 595)));
    }

    #[test]
    fn armed_run_goes_to_fsd_and_stays() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 1500));
        assert_eq!(
            acts(m.step(2.0, ups(true, 300))),
            vec![Action::StopApps { dry: false }]
        );
        assert!(matches!(
            m.state(),
            State::StoppingApps { kind: RunKind::Real, trigger: Trigger::RuntimeLeft, .. }
        ));
        assert_eq!(done(&mut m, 40.0), vec![Action::WaitVolumes { dry: false }]);
        assert_eq!(done(&mut m, 60.0), vec![Action::Fsd { dry: false }]);
        assert!(matches!(m.state(), State::Fsd { kind: RunKind::Real, .. }));
        // no way back once FSD is out
        assert_eq!(acts(m.step(70.0, ups(false, 1500))), vec![]);
        assert!(matches!(m.state(), State::Fsd { .. }));
        assert_eq!(
            m.allowed(Manual::Cancel),
            Err("FSD was sent; there is no way back")
        );
    }

    #[test]
    fn dry_run_from_an_outage_waits_for_mains_then_shows_power_back() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(true, 1500));
        assert_eq!(
            acts(m.step(601.0, Input::Tick)),
            vec![Action::StopApps { dry: true }]
        );
        assert_eq!(done(&mut m, 602.0), vec![Action::WaitVolumes { dry: true }]);
        assert_eq!(done(&mut m, 603.0), vec![Action::Fsd { dry: true }]);
        assert!(matches!(m.state(), State::Fsd { kind: RunKind::Dry, .. }));
        let v = m.view(604.0, Progress::default(), None).unwrap();
        assert!(v.dry && v.takeover);
        assert_eq!(acts(m.step(700.0, ups(false, 1500))), vec![]);
        assert_eq!(m.state(), &State::Idle);
        let v = m.view(705.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::PowerBack, true));
        assert_eq!(m.view(711.0, Progress::default(), None), None);
    }

    #[test]
    fn mains_back_before_fsd_cancels_and_restores() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 1500));
        m.step(1.0, ups(true, 100));
        assert_eq!(
            acts(m.step(20.0, ups(false, 1500))),
            vec![Action::AbortStep, Action::Restore]
        );
        assert!(matches!(m.state(), State::Restoring { .. }));
        // power back is shown for 10 s even though a restore runs
        let v = m.view(25.0, Progress::default(), None).unwrap();
        assert_eq!(v.stage, Stage::PowerBack);
        let v = m.view(31.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::Restoring, false));
        assert_eq!(done(&mut m, 90.0), vec![]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn timeouts_go_on_to_fsd() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        assert_eq!(acts(m.step(179.0, Input::Tick)), vec![]);
        assert_eq!(
            acts(m.step(180.0, Input::Tick)),
            vec![Action::AbortStep, Action::Fsd { dry: false }]
        );

        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        done(&mut m, 10.0);
        assert!(matches!(m.state(), State::WaitingVolumes { .. }));
        assert_eq!(
            acts(m.step(130.0, Input::Tick)),
            vec![Action::AbortStep, Action::Fsd { dry: false }]
        );
    }

    #[test]
    fn app_stop_test_restores_without_fsd() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(true, 1500));
        assert_eq!(m.allowed(Manual::AppStopTest), Err("not while on battery"));
        m.step(1.0, ups(false, 1500));
        assert_eq!(m.allowed(Manual::AppStopTest), Ok(()));
        assert_eq!(
            acts(m.step(2.0, Input::Manual(Manual::AppStopTest))),
            vec![Action::StopApps { dry: false }]
        );
        // the test does not take the panels over
        assert!(!m.view(3.0, Progress::default(), None).unwrap().takeover);
        assert_eq!(done(&mut m, 30.0), vec![Action::WaitVolumes { dry: false }]);
        assert_eq!(done(&mut m, 40.0), vec![Action::Restore]);
        assert_eq!(done(&mut m, 80.0), vec![]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn cancel_and_shutdown_now_rules() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(false, 1500));
        assert_eq!(m.allowed(Manual::Cancel), Err("nothing to cancel"));
        assert_eq!(
            m.allowed(Manual::ShutdownNow),
            Err("arm the shutdown first (power.mode: armed)")
        );
        m.set_settings(settings(Mode::Armed));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::ShutdownNow))),
            vec![Action::StopApps { dry: false }]
        );
        assert_eq!(m.allowed(Manual::ShutdownNow), Err("a run is already going"));
        // mains is on: a manual run is not cancelled by a mains reading
        assert_eq!(acts(m.step(2.0, ups(false, 1500))), vec![]);
        assert_eq!(
            acts(m.step(3.0, Input::Manual(Manual::Cancel))),
            vec![Action::AbortStep, Action::Restore]
        );
    }

    #[test]
    fn manual_dry_run_takes_over_and_ends_idle() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::DryRun))),
            vec![Action::StopApps { dry: true }]
        );
        assert!(m.view(1.0, Progress::default(), None).unwrap().takeover);
        done(&mut m, 2.0);
        assert_eq!(done(&mut m, 3.0), vec![Action::Fsd { dry: true }]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn mode_off_ignores_outages() {
        let mut m = Machine::new(settings(Mode::Off));
        assert_eq!(acts(m.step(0.0, ups(true, 10))), vec![]);
        assert_eq!(m.state(), &State::Idle);
        assert_eq!(m.view(100.0, Progress::default(), None), None);
    }

    #[test]
    fn second_outage_during_a_restore_starts_a_new_run() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(acts(m.step(0.0, Input::PendingRestore)), vec![Action::Restore]);
        m.step(5.0, ups(true, 1500));
        assert!(matches!(m.state(), State::Restoring { .. }));
        assert_eq!(
            acts(m.step(6.0, ups(true, 100))),
            vec![Action::AbortStep, Action::StopApps { dry: false }]
        );
    }

    #[test]
    fn failed_restore_waits_for_the_button() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        m.step(0.0, Input::PendingRestore);
        let a = m.step(
            50.0,
            Input::StepDone {
                ok: false,
                error: Some("scale plane/Deployment/web: forbidden".into()),
            },
        );
        assert_eq!(acts(a), vec![]);
        assert_eq!(
            m.state(),
            &State::RestoreFailed {
                error: "scale plane/Deployment/web: forbidden".into()
            }
        );
        assert_eq!(m.view(51.0, Progress::default(), None), None);
        assert_eq!(
            acts(m.step(60.0, Input::Manual(Manual::Restore))),
            vec![Action::Restore]
        );
    }
}
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cargo test -p rackscreen-core power::machine`
Expected: compile errors (`Machine` not found).

- [ ] **Step 3: Implement**

Insert between the module doc and the test module:

```rust
use serde::{Deserialize, Serialize};

use super::{Mode, Settings, Trigger, UpsReading};

/// How long "Power back" stays on the panels.
pub const POWER_BACK_SECS: f64 = 10.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunKind {
    Real,
    Dry,
    /// Stop the apps and put them back; never FSD.
    AppStopTest,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum State {
    #[default]
    Idle,
    OnBattery { since: f64 },
    StoppingApps { kind: RunKind, trigger: Trigger, started: f64 },
    WaitingVolumes { kind: RunKind, trigger: Trigger, started: f64 },
    /// FSD sent (in a dry run: would have been).
    Fsd { kind: RunKind, trigger: Trigger, at: f64 },
    Restoring { started: f64 },
    RestoreFailed { error: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Manual {
    ShutdownNow,
    DryRun,
    AppStopTest,
    Cancel,
    Restore,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Ups(UpsReading),
    Tick,
    /// The running step (stop apps, wait volumes, restore) finished.
    StepDone { ok: bool, error: Option<String> },
    Manual(Manual),
    /// The process started with a restore file on disk.
    PendingRestore,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    StopApps { dry: bool },
    WaitVolumes { dry: bool },
    /// Stop the running step without waiting for it.
    AbortStep,
    Fsd { dry: bool },
    Restore,
    Log(String),
}

/// Counts the controller fills in for the view.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    pub apps_stopped: u32,
    pub apps_total: u32,
    pub volumes_left: u32,
    pub hosts_up: u32,
    pub hosts_expected: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    OnBattery,
    StoppingApps,
    WaitingVolumes,
    Fsd,
    PowerBack,
    Restoring,
}

/// What the panels and the web UI show about an outage.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PowerView {
    pub stage: Stage,
    /// All panels show the outage view.
    pub takeover: bool,
    pub dry: bool,
    pub ups: UpsReading,
    pub next: Option<(Trigger, u32)>,
    pub trigger: Option<Trigger>,
    pub progress: Progress,
    pub full_runtime_secs: Option<u32>,
}

pub struct Machine {
    state: State,
    settings: Settings,
    ups: Option<UpsReading>,
    on_battery_since: Option<f64>,
    power_back_until: Option<f64>,
}

impl Machine {
    pub fn new(settings: Settings) -> Machine {
        Machine {
            state: State::Idle,
            settings,
            ups: None,
            on_battery_since: None,
            power_back_until: None,
        }
    }

    pub fn state(&self) -> &State {
        &self.state
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    pub fn set_settings(&mut self, settings: Settings) {
        self.settings = settings;
    }

    pub fn ups(&self) -> Option<&UpsReading> {
        self.ups.as_ref()
    }

    pub fn on_battery_for(&self, now: f64) -> f64 {
        self.on_battery_since.map(|s| now - s).unwrap_or(0.0)
    }

    fn on_battery(&self) -> bool {
        self.ups.as_ref().is_some_and(|u| u.on_battery)
    }

    fn run_kind(&self) -> RunKind {
        if self.settings.mode == Mode::Armed {
            RunKind::Real
        } else {
            RunKind::Dry
        }
    }

    /// Whether the panels show the outage view at `now`.
    fn takeover_shown(&self, now: f64) -> bool {
        match &self.state {
            State::OnBattery { since } => now - since >= self.settings.takeover_delay_secs as f64,
            State::StoppingApps { kind, .. } | State::WaitingVolumes { kind, .. } => {
                *kind != RunKind::AppStopTest
            }
            State::Fsd { .. } => true,
            _ => false,
        }
    }

    pub fn allowed(&self, m: Manual) -> Result<(), &'static str> {
        let idle = matches!(self.state, State::Idle | State::OnBattery { .. });
        match m {
            Manual::ShutdownNow if self.settings.mode != Mode::Armed => {
                Err("arm the shutdown first (power.mode: armed)")
            }
            Manual::ShutdownNow | Manual::DryRun if idle => Ok(()),
            Manual::ShutdownNow | Manual::DryRun => Err("a run is already going"),
            Manual::AppStopTest if self.on_battery() => Err("not while on battery"),
            Manual::AppStopTest if self.state == State::Idle => Ok(()),
            Manual::AppStopTest => Err("a run is already going"),
            Manual::Cancel => match self.state {
                State::StoppingApps { .. } | State::WaitingVolumes { .. } => Ok(()),
                State::Fsd { .. } => Err("FSD was sent; there is no way back"),
                _ => Err("nothing to cancel"),
            },
            Manual::Restore => match self.state {
                State::Idle | State::RestoreFailed { .. } => Ok(()),
                _ => Err("not while a run is going"),
            },
        }
    }

    pub fn step(&mut self, now: f64, input: Input) -> Vec<Action> {
        let mut out = Vec::new();
        match input {
            Input::Ups(r) => {
                let was_on = self.on_battery();
                let on = r.on_battery;
                if on && !was_on {
                    self.on_battery_since = Some(now);
                    out.push(Action::Log("on battery".into()));
                }
                if !on && was_on {
                    if self.takeover_shown(now) {
                        self.power_back_until = Some(now + POWER_BACK_SECS);
                    }
                    self.on_battery_since = None;
                    out.push(Action::Log("mains back".into()));
                    self.ups = Some(r.clone());
                    self.mains_back(now, &mut out);
                }
                self.ups = Some(r);
            }
            Input::Tick => self.timeouts(now, &mut out),
            Input::StepDone { ok, error } => self.step_done(now, ok, error, &mut out),
            Input::Manual(m) => match self.allowed(m) {
                Ok(()) => self.manual(now, m, &mut out),
                Err(why) => out.push(Action::Log(format!("refused {m:?}: {why}"))),
            },
            Input::PendingRestore => {
                if matches!(self.state, State::Idle | State::OnBattery { .. }) {
                    self.state = State::Restoring { started: now };
                    out.push(Action::Log("restore pending from before the shutdown".into()));
                    out.push(Action::Restore);
                }
            }
        }
        self.settle(now, &mut out);
        out
    }

    fn start(&mut self, now: f64, kind: RunKind, trigger: Trigger, out: &mut Vec<Action>) {
        self.state = State::StoppingApps {
            kind,
            trigger,
            started: now,
        };
        out.push(Action::Log(format!("shutdown started: {trigger:?} ({kind:?})")));
        out.push(Action::StopApps {
            dry: kind == RunKind::Dry,
        });
    }

    /// The FSD step: what each kind of run does once the apps are down.
    fn finish(&mut self, now: f64, kind: RunKind, trigger: Trigger, out: &mut Vec<Action>) {
        match kind {
            RunKind::Real => {
                self.state = State::Fsd {
                    kind,
                    trigger,
                    at: now,
                };
                out.push(Action::Log("sending FSD".into()));
                out.push(Action::Fsd { dry: false });
            }
            RunKind::Dry => {
                out.push(Action::Log("dry run: would send FSD now".into()));
                out.push(Action::Fsd { dry: true });
                self.state = if trigger == Trigger::Manual {
                    State::Idle
                } else {
                    State::Fsd {
                        kind,
                        trigger,
                        at: now,
                    }
                };
            }
            RunKind::AppStopTest => {
                self.state = State::Restoring { started: now };
                out.push(Action::Restore);
            }
        }
    }

    fn mains_back(&mut self, now: f64, out: &mut Vec<Action>) {
        match self.state.clone() {
            State::OnBattery { .. } => self.state = State::Idle,
            State::StoppingApps { kind, trigger, .. } | State::WaitingVolumes { kind, trigger, .. }
                if trigger != Trigger::Manual =>
            {
                out.push(Action::AbortStep);
                out.push(Action::Log("cancelled: mains back before FSD".into()));
                if kind == RunKind::Real {
                    self.state = State::Restoring { started: now };
                    out.push(Action::Restore);
                } else {
                    self.state = State::Idle;
                }
            }
            State::Fsd {
                kind: RunKind::Dry, ..
            } => self.state = State::Idle,
            _ => {}
        }
    }

    fn timeouts(&mut self, now: f64, out: &mut Vec<Action>) {
        match self.state.clone() {
            State::StoppingApps {
                kind,
                trigger,
                started,
            } if now - started >= self.settings.app_stop_timeout_secs as f64 => {
                out.push(Action::AbortStep);
                out.push(Action::Log("stopping apps timed out; going on".into()));
                self.finish(now, kind, trigger, out);
            }
            State::WaitingVolumes {
                kind,
                trigger,
                started,
            } if now - started >= self.settings.volume_detach_timeout_secs as f64 => {
                out.push(Action::AbortStep);
                out.push(Action::Log("volumes still attached; going on".into()));
                self.finish(now, kind, trigger, out);
            }
            _ => {}
        }
    }

    fn step_done(&mut self, now: f64, ok: bool, error: Option<String>, out: &mut Vec<Action>) {
        if let Some(e) = &error {
            out.push(Action::Log(format!("step failed: {e}")));
        }
        match self.state.clone() {
            State::StoppingApps { kind, trigger, .. } => {
                self.state = State::WaitingVolumes {
                    kind,
                    trigger,
                    started: now,
                };
                out.push(Action::WaitVolumes {
                    dry: kind == RunKind::Dry,
                });
            }
            State::WaitingVolumes { kind, trigger, .. } => self.finish(now, kind, trigger, out),
            State::Restoring { .. } => {
                if ok {
                    out.push(Action::Log("restore done".into()));
                    self.state = State::Idle;
                } else {
                    self.state = State::RestoreFailed {
                        error: error.unwrap_or_else(|| "restore failed".into()),
                    };
                }
            }
            _ => {}
        }
    }

    fn manual(&mut self, now: f64, m: Manual, out: &mut Vec<Action>) {
        match m {
            Manual::ShutdownNow => self.start(now, RunKind::Real, Trigger::Manual, out),
            Manual::DryRun => self.start(now, RunKind::Dry, Trigger::Manual, out),
            Manual::AppStopTest => self.start(now, RunKind::AppStopTest, Trigger::Manual, out),
            Manual::Cancel => {
                let kind = match self.state {
                    State::StoppingApps { kind, .. } | State::WaitingVolumes { kind, .. } => kind,
                    _ => return,
                };
                out.push(Action::AbortStep);
                out.push(Action::Log("cancelled from the web UI".into()));
                if kind == RunKind::Dry {
                    self.state = State::Idle;
                } else {
                    self.state = State::Restoring { started: now };
                    out.push(Action::Restore);
                }
            }
            Manual::Restore => {
                self.state = State::Restoring { started: now };
                out.push(Action::Restore);
            }
        }
    }

    /// Automatic moves after every input: enter `OnBattery`, fire triggers.
    fn settle(&mut self, now: f64, out: &mut Vec<Action>) {
        if self.settings.mode == Mode::Off {
            if matches!(self.state, State::OnBattery { .. }) {
                self.state = State::Idle;
            }
            return;
        }
        if self.state == State::Idle && self.on_battery() {
            self.state = State::OnBattery {
                since: self.on_battery_since.unwrap_or(now),
            };
        }
        let fired = match (&self.ups, self.on_battery_since) {
            (Some(u), Some(since)) => self.settings.triggers.fired(u, now - since),
            _ => None,
        };
        let Some(trigger) = fired else { return };
        match self.state {
            State::OnBattery { .. } | State::RestoreFailed { .. } => {
                self.start(now, self.run_kind(), trigger, out)
            }
            State::Restoring { .. } => {
                out.push(Action::AbortStep);
                self.start(now, self.run_kind(), trigger, out);
            }
            _ => {}
        }
    }

    pub fn view(&self, now: f64, progress: Progress, full_runtime: Option<u32>) -> Option<PowerView> {
        let ups = self.ups.clone().unwrap_or_default();
        let next = self
            .on_battery_since
            .and_then(|s| self.settings.triggers.next(&ups, now - s, full_runtime));
        let running = matches!(
            self.state,
            State::StoppingApps { .. } | State::WaitingVolumes { .. } | State::Fsd { .. }
        );
        let make = |stage, takeover, dry, trigger| {
            Some(PowerView {
                stage,
                takeover,
                dry,
                ups: ups.clone(),
                next,
                trigger,
                progress,
                full_runtime_secs: full_runtime,
            })
        };
        if !running && self.power_back_until.is_some_and(|t| now < t) {
            return make(Stage::PowerBack, true, false, None);
        }
        let takeover = self.takeover_shown(now);
        match &self.state {
            State::Idle | State::RestoreFailed { .. } => None,
            State::OnBattery { .. } if self.settings.mode == Mode::Off => None,
            State::OnBattery { .. } => make(
                Stage::OnBattery,
                takeover,
                self.settings.mode == Mode::Dry,
                None,
            ),
            State::StoppingApps { kind, trigger, .. } => make(
                Stage::StoppingApps,
                takeover,
                *kind == RunKind::Dry,
                Some(*trigger),
            ),
            State::WaitingVolumes { kind, trigger, .. } => make(
                Stage::WaitingVolumes,
                takeover,
                *kind == RunKind::Dry,
                Some(*trigger),
            ),
            State::Fsd { kind, trigger, .. } => {
                make(Stage::Fsd, true, *kind == RunKind::Dry, Some(*trigger))
            }
            State::Restoring { .. } => make(Stage::Restoring, false, false, None),
        }
    }
}
```

- [ ] **Step 4: Run the tests**

Run: `cargo test -p rackscreen-core power::machine`
Expected: 11 passed. If `mains_back_before_fsd_cancels_and_restores` fails on the `PowerBack` check: the takeover flag must be read *before* `on_battery_since` is cleared and before the state changes (as in the `Input::Ups` arm above).

- [ ] **Step 5: Workspace checks and commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`

```bash
git add crates/core/src/power/machine.rs
git commit -m "feat: outage state machine

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 3: Stop plan and restore file

**Files:**
- Modify: `crates/core/src/power/plan.rs` (replace the stub)

**Interfaces:**
- Produces: `rackscreen_core::power::plan::{Kind, WorkloadRef, Workload, CronJobInfo, NodeInfo, ClusterSnapshot, PlanRules, StopPlan, Saved, RestoreFile, plan, valid_pattern, NAS_DRIVERS, ARGOCD_NAMESPACE, ARGOCD_CONTROLLER}`.
- `WorkloadRef::key(&self) -> String` gives `"ns/Deployment/name"` / `"ns/StatefulSet/name"` (the pattern format of `power.order` and `power.exclude`).
- `plan(&ClusterSnapshot, &PlanRules) -> StopPlan`; `StopPlan::total(&self) -> u32`; `StopPlan::preview(&self) -> [Vec<String>; 3]`.
- `RestoreFile::record(&mut self, &ClusterSnapshot, &StopPlan)`; `RestoreFile::is_empty(&self) -> bool`; `RestoreFile::restore_order(&self) -> Vec<Saved>` (group 2, then 1, then 0).
- `valid_pattern(&str) -> bool`.

Rules (spec section 2 step 3):
- Never in the plan: namespace `argocd` (its controller is `StopPlan::argocd`), `keep_namespaces`, anything matching `exclude`, workloads already at 0 replicas.
- Group: `last` patterns win, then `first` patterns, then NAS writers (any claim whose bound PV uses a NAS driver, or an inline NFS volume) go to first, everything else middle. Sorted by key inside a group.
- CronJobs to suspend: not suspended yet, namespace not kept, not `argocd`.
- Nodes to cordon: the ones not already unschedulable.
- `record` keeps whatever the file already holds (a second outage during a restore must not save zeros).

- [ ] **Step 1: Write the failing tests**

Replace the stub with the doc line `//! Which workloads a shutdown stops, in which order, and the file that puts them back.` followed by:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn wl(ns: &str, kind: Kind, name: &str, replicas: i32, claims: &[&str]) -> Workload {
        Workload {
            id: WorkloadRef {
                namespace: ns.into(),
                kind,
                name: name.into(),
            },
            replicas,
            selector: format!("app={name}"),
            claims: claims.iter().map(|c| c.to_string()).collect(),
            inline_nfs: false,
        }
    }

    fn snapshot() -> ClusterSnapshot {
        let mut claim_drivers = HashMap::new();
        claim_drivers.insert(
            ("arr-stack".to_string(), "media".to_string()),
            "smb.csi.k8s.io".to_string(),
        );
        claim_drivers.insert(
            ("plane".to_string(), "db-data".to_string()),
            "driver.longhorn.io".to_string(),
        );
        ClusterSnapshot {
            workloads: vec![
                wl("arr-stack", Kind::Deployment, "sonarr", 1, &["media"]),
                wl("plane", Kind::StatefulSet, "db", 1, &["db-data"]),
                wl("plane", Kind::Deployment, "web", 2, &[]),
                wl("monitoring", Kind::Deployment, "prometheus", 1, &[]),
                wl("pihole", Kind::Deployment, "pihole", 1, &[]),
                wl("n8n", Kind::Deployment, "n8n", 0, &[]),
                wl("twenty", Kind::Deployment, "server", 1, &[]),
                wl("argocd", Kind::StatefulSet, "argocd-application-controller", 1, &[]),
                wl("argocd", Kind::Deployment, "argocd-server", 1, &[]),
            ],
            claim_drivers,
            cronjobs: vec![
                CronJobInfo { namespace: "plane".into(), name: "backup".into(), suspended: false },
                CronJobInfo { namespace: "kube-system".into(), name: "x".into(), suspended: false },
                CronJobInfo { namespace: "n8n".into(), name: "y".into(), suspended: true },
            ],
            nodes: vec![
                NodeInfo { name: "a".into(), ip: "192.168.0.9".into(), ready: true, unschedulable: false },
                NodeInfo { name: "b".into(), ip: "192.168.0.98".into(), ready: true, unschedulable: true },
            ],
        }
    }

    fn rules() -> PlanRules {
        PlanRules {
            keep_namespaces: vec!["pihole".into(), "kube-system".into()],
            first: vec![],
            last: vec!["plane/StatefulSet/db".into()],
            exclude: vec!["twenty/*".into()],
        }
    }

    #[test]
    fn groups_keep_exclude_and_argocd() {
        let p = plan(&snapshot(), &rules());
        assert_eq!(
            p.preview(),
            [
                vec!["arr-stack/Deployment/sonarr".to_string()],
                vec![
                    "monitoring/Deployment/prometheus".to_string(),
                    "plane/Deployment/web".to_string()
                ],
                vec!["plane/StatefulSet/db".to_string()],
            ]
        );
        assert_eq!(p.total(), 4);
        assert_eq!(
            p.argocd.as_ref().map(|w| w.key()),
            Some("argocd/StatefulSet/argocd-application-controller".to_string())
        );
        assert_eq!(p.cronjobs, vec![("plane".to_string(), "backup".to_string())]);
        assert_eq!(p.cordon, vec!["a".to_string()]);
    }

    #[test]
    fn first_pattern_and_inline_nfs() {
        let mut s = snapshot();
        s.workloads[6].inline_nfs = true; // twenty/server, but excluded
        s.workloads[3].inline_nfs = true; // monitoring/prometheus
        let mut r = rules();
        r.first = vec!["plane/*".into()];
        let p = plan(&s, &r);
        assert_eq!(
            p.preview()[0],
            vec![
                "arr-stack/Deployment/sonarr".to_string(),
                "monitoring/Deployment/prometheus".to_string(),
                "plane/Deployment/web".to_string(),
            ]
        );
        // last wins over first
        assert_eq!(p.preview()[2], vec!["plane/StatefulSet/db".to_string()]);
    }

    #[test]
    fn restore_file_keeps_the_first_counts() {
        let s = snapshot();
        let p = plan(&s, &rules());
        let mut f = RestoreFile::default();
        assert!(f.is_empty());
        f.record(&s, &p);
        assert_eq!(f.workloads.len(), 4);
        assert_eq!(f.argocd.as_ref().map(|a| a.replicas), Some(1));
        assert_eq!(f.cordoned, vec!["a".to_string()]);

        // a second outage mid-restore: web came back at 1 of 2 replicas
        let mut s2 = s.clone();
        s2.workloads[2].replicas = 1;
        s2.workloads[7].replicas = 0; // argocd still paused
        s2.nodes[0].unschedulable = true;
        let p2 = plan(&s2, &rules());
        f.record(&s2, &p2);
        let web = f
            .workloads
            .iter()
            .find(|w| w.id.name == "web")
            .unwrap();
        assert_eq!(web.replicas, 2);
        assert_eq!(f.argocd.as_ref().map(|a| a.replicas), Some(1));
        assert_eq!(f.cordoned, vec!["a".to_string()]);

        let order: Vec<String> = f.restore_order().iter().map(|w| w.id.key()).collect();
        assert_eq!(order[0], "plane/StatefulSet/db");
        assert_eq!(order[3], "arr-stack/Deployment/sonarr");

        let json = serde_json::to_string(&f).unwrap();
        let back: RestoreFile = serde_json::from_str(&json).unwrap();
        assert_eq!(back, f);
    }

    #[test]
    fn patterns() {
        for ok in ["plane/*", "plane/Deployment/web", "arr-stack/StatefulSet/db-0"] {
            assert!(valid_pattern(ok), "{ok}");
        }
        for bad in ["plane", "plane/Pod/x", "/Deployment/x", "plane/Deployment/", "a/b/c/d", "*"] {
            assert!(!valid_pattern(bad), "{bad}");
        }
    }
}
```

`serde_json` is used only in tests: add it to `crates/core/Cargo.toml` under `[dev-dependencies]` as `serde_json = { workspace = true }` (create the section if it is missing).

- [ ] **Step 2: Run the tests to see them fail**

Run: `cargo test -p rackscreen-core power::plan`
Expected: compile errors.

- [ ] **Step 3: Implement**

Insert between the doc line and the test module:

```rust
use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// PV CSI drivers (and the inline volume type) that put data on the NAS.
pub const NAS_DRIVERS: [&str; 3] = ["smb.csi.k8s.io", "nfs.csi.k8s.io", "nfs"];
pub const ARGOCD_NAMESPACE: &str = "argocd";
pub const ARGOCD_CONTROLLER: &str = "argocd-application-controller";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Kind {
    Deployment,
    StatefulSet,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct WorkloadRef {
    pub namespace: String,
    pub kind: Kind,
    pub name: String,
}

impl WorkloadRef {
    pub fn key(&self) -> String {
        format!("{}/{:?}/{}", self.namespace, self.kind, self.name)
    }

    fn matches(&self, pattern: &str) -> bool {
        pattern == self.key() || pattern == format!("{}/*", self.namespace)
    }
}

/// `ns/*` or `ns/Deployment/name` or `ns/StatefulSet/name`.
pub fn valid_pattern(p: &str) -> bool {
    let parts: Vec<&str> = p.split('/').collect();
    match parts.as_slice() {
        [ns, "*"] => !ns.is_empty(),
        [ns, kind, name] => {
            !ns.is_empty() && !name.is_empty() && matches!(*kind, "Deployment" | "StatefulSet")
        }
        _ => false,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Workload {
    pub id: WorkloadRef,
    pub replicas: i32,
    /// `spec.selector.matchLabels` as `a=b,c=d`.
    pub selector: String,
    /// PVC names the pod template mounts.
    pub claims: Vec<String>,
    pub inline_nfs: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CronJobInfo {
    pub namespace: String,
    pub name: String,
    pub suspended: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NodeInfo {
    pub name: String,
    /// `InternalIP`.
    pub ip: String,
    pub ready: bool,
    pub unschedulable: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ClusterSnapshot {
    pub workloads: Vec<Workload>,
    /// (namespace, claim) → the bound PV's CSI driver, or `nfs`.
    pub claim_drivers: HashMap<(String, String), String>,
    pub cronjobs: Vec<CronJobInfo>,
    pub nodes: Vec<NodeInfo>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PlanRules {
    pub keep_namespaces: Vec<String>,
    pub first: Vec<String>,
    pub last: Vec<String>,
    pub exclude: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct StopPlan {
    /// first, middle, last.
    pub groups: [Vec<WorkloadRef>; 3],
    pub cronjobs: Vec<(String, String)>,
    pub cordon: Vec<String>,
    pub argocd: Option<WorkloadRef>,
}

impl StopPlan {
    pub fn total(&self) -> u32 {
        self.groups.iter().map(|g| g.len() as u32).sum()
    }

    pub fn preview(&self) -> [Vec<String>; 3] {
        self.groups
            .clone()
            .map(|g| g.iter().map(WorkloadRef::key).collect())
    }
}

fn nas_writer(w: &Workload, drivers: &HashMap<(String, String), String>) -> bool {
    w.inline_nfs
        || w.claims.iter().any(|c| {
            drivers
                .get(&(w.id.namespace.clone(), c.clone()))
                .is_some_and(|d| NAS_DRIVERS.contains(&d.as_str()))
        })
}

pub fn plan(snap: &ClusterSnapshot, rules: &PlanRules) -> StopPlan {
    let mut out = StopPlan::default();
    for w in &snap.workloads {
        if w.id.namespace == ARGOCD_NAMESPACE {
            if w.id.kind == Kind::StatefulSet && w.id.name == ARGOCD_CONTROLLER {
                out.argocd = Some(w.id.clone());
            }
            continue;
        }
        if rules.keep_namespaces.contains(&w.id.namespace)
            || rules.exclude.iter().any(|p| w.id.matches(p))
            || w.replicas <= 0
        {
            continue;
        }
        let group = if rules.last.iter().any(|p| w.id.matches(p)) {
            2
        } else if rules.first.iter().any(|p| w.id.matches(p))
            || nas_writer(w, &snap.claim_drivers)
        {
            0
        } else {
            1
        };
        out.groups[group].push(w.id.clone());
    }
    for g in &mut out.groups {
        g.sort_by_key(WorkloadRef::key);
    }
    out.cronjobs = snap
        .cronjobs
        .iter()
        .filter(|c| {
            !c.suspended
                && c.namespace != ARGOCD_NAMESPACE
                && !rules.keep_namespaces.contains(&c.namespace)
        })
        .map(|c| (c.namespace.clone(), c.name.clone()))
        .collect();
    out.cordon = snap
        .nodes
        .iter()
        .filter(|n| !n.unschedulable)
        .map(|n| n.name.clone())
        .collect();
    out
}

/// One workload's count before the shutdown.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    pub id: WorkloadRef,
    pub replicas: i32,
    /// 0 first, 1 middle, 2 last (restored in reverse).
    pub group: u8,
}

/// `power-restore.json`: what a restore puts back.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreFile {
    pub workloads: Vec<Saved>,
    /// CronJobs this shutdown suspended.
    pub cronjobs: Vec<(String, String)>,
    /// Nodes this shutdown cordoned.
    pub cordoned: Vec<String>,
    pub argocd: Option<Saved>,
}

impl RestoreFile {
    pub fn is_empty(&self) -> bool {
        self.workloads.is_empty()
            && self.cronjobs.is_empty()
            && self.cordoned.is_empty()
            && self.argocd.is_none()
    }

    /// Save the originals of everything `plan` touches; entries already in
    /// the file are kept as they are.
    pub fn record(&mut self, snap: &ClusterSnapshot, plan: &StopPlan) {
        let replicas = |id: &WorkloadRef| {
            snap.workloads
                .iter()
                .find(|w| &w.id == id)
                .map(|w| w.replicas)
                .unwrap_or(0)
        };
        for (group, ids) in plan.groups.iter().enumerate() {
            for id in ids {
                if self.workloads.iter().any(|s| &s.id == id) {
                    continue;
                }
                self.workloads.push(Saved {
                    id: id.clone(),
                    replicas: replicas(id),
                    group: group as u8,
                });
            }
        }
        if self.argocd.is_none() {
            if let Some(id) = &plan.argocd {
                let n = replicas(id);
                if n > 0 {
                    self.argocd = Some(Saved {
                        id: id.clone(),
                        replicas: n,
                        group: 0,
                    });
                }
            }
        }
        for c in &plan.cronjobs {
            if !self.cronjobs.contains(c) {
                self.cronjobs.push(c.clone());
            }
        }
        for n in &plan.cordon {
            if !self.cordoned.contains(n) {
                self.cordoned.push(n.clone());
            }
        }
    }

    /// Last group first, then by key.
    pub fn restore_order(&self) -> Vec<Saved> {
        let mut v = self.workloads.clone();
        v.sort_by(|a, b| b.group.cmp(&a.group).then_with(|| a.id.key().cmp(&b.id.key())));
        v
    }
}
```

- [ ] **Step 4: Run the tests**

Run: `cargo test -p rackscreen-core power::plan`
Expected: 4 passed.

- [ ] **Step 5: Workspace checks and commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`

```bash
git add crates/core/Cargo.toml crates/core/src/power/plan.rs
git commit -m "feat: shutdown stop plan and restore file

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 4: NUT network client

**Files:**
- Create: `crates/sources/src/nut.rs`
- Modify: `crates/sources/src/lib.rs` (add `pub mod nut;` in alphabetical order, after `pub mod mem;`)

**Interfaces:**
- Produces: `rackscreen_sources::nut::{NutClient, parse_var, parse_client}`.
- `NutClient::connect(host: &str, port: u16) -> Result<NutClient>`; `vars(&mut self, ups: &str) -> Result<Vec<(String, String)>>`; `clients(&mut self, ups: &str) -> Result<Vec<String>>` (client IPs); `fsd(&mut self, ups: &str, user: &str, password: &str) -> Result<()>`.
- Every read has a 5 s timeout; a dead connection is an error and the caller reconnects.

Protocol reference (NUT 2.8 `docs/net-protocol.txt`):
- `LIST VAR apc` → `BEGIN LIST VAR apc`, lines `VAR apc battery.charge "36"`, `END LIST VAR apc`.
- `LIST CLIENT apc` → `BEGIN LIST CLIENT apc`, lines `CLIENT apc 192.168.0.9`, `END LIST CLIENT apc`.
- `USERNAME x` → `OK`; `PASSWORD y` → `OK`; `FSD apc` → `OK FSD-SET`; failures are `ERR <CODE>` (e.g. `ERR ACCESS-DENIED`, `ERR UNKNOWN-UPS`).

- [ ] **Step 1: Write the failing tests**

Create `crates/sources/src/nut.rs` with:

```rust
//! NUT network protocol (`upsd`, TCP 3493): read the UPS variables, list
//! the logged-in `upsmon` clients, raise FSD. RackScreen never sends
//! `LOGIN`, so it is not counted as a client.

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    /// A one-connection upsd: each received line gets the scripted reply
    /// (or `ERR UNKNOWN-COMMAND`); every received line is recorded.
    async fn fake_upsd(script: Vec<(&'static str, Vec<&'static str>)>) -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        tokio::spawn(async move {
            let (s, _) = listener.accept().await.unwrap();
            let (r, mut w) = s.into_split();
            let mut lines = BufReader::new(r).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                seen2.lock().unwrap().push(line.clone());
                let reply = script
                    .iter()
                    .find(|(want, _)| *want == line)
                    .map(|(_, r)| r.clone())
                    .unwrap_or_else(|| vec!["ERR UNKNOWN-COMMAND"]);
                for l in reply {
                    w.write_all(format!("{l}\n").as_bytes()).await.unwrap();
                }
            }
        });
        (port, seen)
    }

    #[test]
    fn parse_lines() {
        assert_eq!(
            parse_var(r#"VAR apc battery.charge "36""#, "apc"),
            Some(("battery.charge".to_string(), "36".to_string()))
        );
        assert_eq!(
            parse_var(r#"VAR apc device.mfr "American \"Power\" C\\o""#, "apc"),
            Some(("device.mfr".to_string(), r#"American "Power" C\o"#.to_string()))
        );
        assert_eq!(parse_var(r#"VAR other battery.charge "36""#, "apc"), None);
        assert_eq!(parse_var("garbage", "apc"), None);
        assert_eq!(
            parse_client("CLIENT apc 192.168.0.9", "apc"),
            Some("192.168.0.9".to_string())
        );
        assert_eq!(parse_client("CLIENT other 1.2.3.4", "apc"), None);
    }

    #[tokio::test]
    async fn vars_and_clients() {
        let (port, _) = fake_upsd(vec![
            (
                "LIST VAR apc",
                vec![
                    "BEGIN LIST VAR apc",
                    r#"VAR apc battery.charge "36""#,
                    r#"VAR apc ups.status "OB DISCHRG""#,
                    "END LIST VAR apc",
                ],
            ),
            (
                "LIST CLIENT apc",
                vec![
                    "BEGIN LIST CLIENT apc",
                    "CLIENT apc 127.0.0.1",
                    "CLIENT apc 192.168.0.9",
                    "END LIST CLIENT apc",
                ],
            ),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let v = c.vars("apc").await.unwrap();
        assert_eq!(v.len(), 2);
        assert_eq!(v[1], ("ups.status".to_string(), "OB DISCHRG".to_string()));
        assert_eq!(
            c.clients("apc").await.unwrap(),
            vec!["127.0.0.1".to_string(), "192.168.0.9".to_string()]
        );
    }

    #[tokio::test]
    async fn list_error_is_reported() {
        let (port, _) = fake_upsd(vec![("LIST VAR nope", vec!["ERR UNKNOWN-UPS"])]).await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let e = c.vars("nope").await.unwrap_err().to_string();
        assert!(e.contains("UNKNOWN-UPS"), "{e}");
    }

    #[tokio::test]
    async fn fsd_sends_credentials_then_fsd() {
        let (port, seen) = fake_upsd(vec![
            ("USERNAME rackscreen", vec!["OK"]),
            ("PASSWORD s3cret", vec!["OK"]),
            ("FSD apc", vec!["OK FSD-SET"]),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        c.fsd("apc", "rackscreen", "s3cret").await.unwrap();
        assert_eq!(
            *seen.lock().unwrap(),
            vec!["USERNAME rackscreen", "PASSWORD s3cret", "FSD apc"]
        );
    }

    #[tokio::test]
    async fn fsd_refused() {
        let (port, _) = fake_upsd(vec![
            ("USERNAME rackscreen", vec!["OK"]),
            ("PASSWORD wrong", vec!["OK"]),
            ("FSD apc", vec!["ERR ACCESS-DENIED"]),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let e = c.fsd("apc", "rackscreen", "wrong").await.unwrap_err().to_string();
        assert!(e.contains("ACCESS-DENIED"), "{e}");
    }

    #[tokio::test]
    async fn closed_connection_is_an_error() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (s, _) = listener.accept().await.unwrap();
            drop(s);
        });
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        assert!(c.vars("apc").await.is_err());
    }
}
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cargo test -p rackscreen-sources nut::`
Expected: compile errors (`NutClient`, `parse_var` not found).

- [ ] **Step 3: Implement**

Insert above the test module:

```rust
use std::time::Duration;

use anyhow::{bail, Context, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const TIMEOUT: Duration = Duration::from_secs(5);
/// A UPS has ~60 variables; refuse anything absurd.
const MAX_LIST: usize = 2000;

pub struct NutClient {
    stream: BufReader<TcpStream>,
}

/// `VAR <ups> <name> "<value>"` → (name, value).
pub fn parse_var(line: &str, ups: &str) -> Option<(String, String)> {
    let rest = line.strip_prefix("VAR ")?.strip_prefix(ups)?.strip_prefix(' ')?;
    let (name, quoted) = rest.split_once(' ')?;
    Some((name.to_string(), unquote(quoted)?))
}

/// `CLIENT <ups> <address>` → address.
pub fn parse_client(line: &str, ups: &str) -> Option<String> {
    let addr = line
        .strip_prefix("CLIENT ")?
        .strip_prefix(ups)?
        .strip_prefix(' ')?
        .trim();
    (!addr.is_empty()).then(|| addr.to_string())
}

fn unquote(s: &str) -> Option<String> {
    let inner = s.strip_prefix('"')?.strip_suffix('"')?;
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            out.push(chars.next()?);
        } else {
            out.push(c);
        }
    }
    Some(out)
}

impl NutClient {
    pub async fn connect(host: &str, port: u16) -> Result<NutClient> {
        let s = tokio::time::timeout(TIMEOUT, TcpStream::connect((host, port)))
            .await
            .context("upsd: connect timed out")?
            .with_context(|| format!("upsd: connect {host}:{port}"))?;
        Ok(NutClient {
            stream: BufReader::new(s),
        })
    }

    async fn send(&mut self, line: &str) -> Result<()> {
        self.stream
            .get_mut()
            .write_all(format!("{line}\n").as_bytes())
            .await
            .context("upsd: write")
    }

    async fn read_line(&mut self) -> Result<String> {
        let mut buf = String::new();
        let n = tokio::time::timeout(TIMEOUT, self.stream.read_line(&mut buf))
            .await
            .context("upsd did not answer")?
            .context("upsd: read")?;
        if n == 0 {
            bail!("upsd closed the connection");
        }
        Ok(buf.trim_end_matches(['\r', '\n']).to_string())
    }

    async fn list(&mut self, what: &str) -> Result<Vec<String>> {
        self.send(&format!("LIST {what}")).await?;
        let first = self.read_line().await?;
        if let Some(err) = first.strip_prefix("ERR ") {
            bail!("LIST {what}: {err}");
        }
        if first != format!("BEGIN LIST {what}") {
            bail!("LIST {what}: unexpected answer {first:?}");
        }
        let end = format!("END LIST {what}");
        let mut out = Vec::new();
        loop {
            let l = self.read_line().await?;
            if l == end {
                return Ok(out);
            }
            out.push(l);
            if out.len() > MAX_LIST {
                bail!("LIST {what}: too long");
            }
        }
    }

    pub async fn vars(&mut self, ups: &str) -> Result<Vec<(String, String)>> {
        Ok(self
            .list(&format!("VAR {ups}"))
            .await?
            .iter()
            .filter_map(|l| parse_var(l, ups))
            .collect())
    }

    pub async fn clients(&mut self, ups: &str) -> Result<Vec<String>> {
        Ok(self
            .list(&format!("CLIENT {ups}"))
            .await?
            .iter()
            .filter_map(|l| parse_client(l, ups))
            .collect())
    }

    /// Log in as `user` (who needs `actions = FSD` in `upsd.users`) and set
    /// the forced-shutdown flag. Every `upsmon` watching `ups` then shuts
    /// its machine down.
    pub async fn fsd(&mut self, ups: &str, user: &str, password: &str) -> Result<()> {
        for (what, line) in [
            ("USERNAME", format!("USERNAME {user}")),
            ("PASSWORD", format!("PASSWORD {password}")),
            ("FSD", format!("FSD {ups}")),
        ] {
            self.send(&line).await?;
            let reply = self.read_line().await?;
            if !reply.starts_with("OK") {
                bail!("{what}: {reply}");
            }
        }
        Ok(())
    }
}
```

- [ ] **Step 4: Run the tests**

Run: `cargo test -p rackscreen-sources nut::`
Expected: 5 passed (`tokio` already has `net` and `io-util` in `crates/sources/Cargo.toml`; tests use `macros` and `rt-multi-thread` from its dev-dependencies).

- [ ] **Step 5: Workspace checks and commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`

```bash
git add crates/sources/src/nut.rs crates/sources/src/lib.rs
git commit -m "feat: NUT network client (vars, clients, FSD)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Kubernetes steps (stop apps, wait volumes, restore)

**Files:**
- Create: `crates/sources/src/k8s_power.rs`
- Modify: `crates/sources/src/lib.rs` (add `pub mod k8s_power;` after `pub mod k8s;`)

**Interfaces:**
- Consumes (Task 3): `plan::{plan, ClusterSnapshot, CronJobInfo, Kind, NodeInfo, PlanRules, RestoreFile, Workload, WorkloadRef}`.
- Produces:
  - `trait Cluster: Send + Sync + 'static` with `snapshot`, `scale(&WorkloadRef, i32)`, `cordon(&str, bool)`, `suspend_cronjob(&str, &str, bool)`, `pods_running(&str /*ns*/, &str /*selector*/) -> u32`, `attached_volumes(&[String] /*keep ns*/) -> u32`, `can_i(&[Check]) -> Vec<(Check, bool)>` (all `async`, returning `Result`).
  - `struct Check { verb: &'static str, group: &'static str, resource: &'static str }` and `const CHECKS: &[Check]`.
  - `KubeCluster::new(Client) -> KubeCluster` (real), `make_power_client(kubeconfig: &Path, token: &str) -> Result<Client>`.
  - `StepProgress { apps_stopped: u32, apps_total: u32, volumes_left: u32 }` sent on a `tokio::sync::watch::Sender<StepProgress>`.
  - `async fn stop_apps<C: Cluster>(c: &C, rules: &PlanRules, restore_path: &Path, dry: bool, progress: &watch::Sender<StepProgress>, log: &(dyn Fn(String) + Send + Sync)) -> Result<()>`
  - `async fn wait_volumes<C: Cluster>(c: &C, keep: &[String], dry: bool, progress: &watch::Sender<StepProgress>, log: &(dyn Fn(String) + Send + Sync)) -> Result<()>`
  - `async fn restore<C: Cluster>(c: &C, restore_path: &Path, ready_timeout: Duration, extra_ready: &(dyn Fn() -> bool + Send + Sync), progress: &watch::Sender<StepProgress>, log: &(dyn Fn(String) + Send + Sync)) -> Result<()>`
  - `load_restore(path: &Path) -> Result<Option<RestoreFile>>`, `save_restore(path: &Path, f: &RestoreFile) -> Result<()>`.
- Poll interval for waits: `POLL = 2 s` (restore readiness: 5 s). Steps have no timeout of their own: the state machine aborts them.

Notes:
- Scaling uses a merge patch of `spec.replicas` on the Deployment/StatefulSet (not the `/scale` subresource), so the ClusterRole needs `patch` on `deployments` and `statefulsets`.
- Longhorn volumes: `longhorn.io/v1beta2` `volumes` in `longhorn-system`; attached = `status.state == "attached"`; a volume counts unless `status.kubernetesStatus.namespace` is in the keep list.
- `make_power_client` reads the existing kubeconfig for the server and CA and replaces the user with the ServiceAccount token: `cfg.auth_info = AuthInfo { token: Some(token.to_owned().into()), ..Default::default() }` (`kube::config::AuthInfo`; `token` is a `secrecy::SecretString`, `From<String>`).

- [ ] **Step 1: Write the failing tests**

Create `crates/sources/src/k8s_power.rs` with the doc line `//! The Kubernetes side of a UPS shutdown: stop apps, wait for Longhorn, put everything back.` and this test module:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::power::plan::{CronJobInfo, Kind, NodeInfo, Workload, WorkloadRef};
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// Pods vanish as soon as their workload is at 0; volumes detach after
    /// `volumes_after` reads.
    #[derive(Default)]
    struct Fake {
        snap: Mutex<ClusterSnapshot>,
        calls: Mutex<Vec<String>>,
        volume_reads: Mutex<u32>,
        volumes_after: u32,
        fail_scale: Option<String>,
    }

    impl Fake {
        fn new() -> Fake {
            let w = |ns: &str, kind, name: &str, n| Workload {
                id: WorkloadRef { namespace: ns.into(), kind, name: name.into() },
                replicas: n,
                selector: format!("app={name}"),
                claims: vec![],
                inline_nfs: name == "sonarr",
            };
            Fake {
                snap: Mutex::new(ClusterSnapshot {
                    workloads: vec![
                        w("arr-stack", Kind::Deployment, "sonarr", 1),
                        w("plane", Kind::Deployment, "web", 2),
                        w("argocd", Kind::StatefulSet, "argocd-application-controller", 1),
                    ],
                    claim_drivers: HashMap::new(),
                    cronjobs: vec![CronJobInfo {
                        namespace: "plane".into(),
                        name: "backup".into(),
                        suspended: false,
                    }],
                    nodes: vec![NodeInfo {
                        name: "a".into(),
                        ip: "192.168.0.9".into(),
                        ready: true,
                        unschedulable: false,
                    }],
                }),
                volumes_after: 2,
                ..Fake::default()
            }
        }
        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Cluster for Fake {
        async fn snapshot(&self) -> Result<ClusterSnapshot> {
            Ok(self.snap.lock().unwrap().clone())
        }
        async fn scale(&self, w: &WorkloadRef, replicas: i32) -> Result<()> {
            if self.fail_scale.as_deref() == Some(w.name.as_str()) {
                anyhow::bail!("forbidden");
            }
            self.calls.lock().unwrap().push(format!("scale {} {replicas}", w.key()));
            let mut s = self.snap.lock().unwrap();
            if let Some(x) = s.workloads.iter_mut().find(|x| &x.id == w) {
                x.replicas = replicas;
            }
            Ok(())
        }
        async fn cordon(&self, node: &str, on: bool) -> Result<()> {
            self.calls.lock().unwrap().push(format!("cordon {node} {on}"));
            Ok(())
        }
        async fn suspend_cronjob(&self, ns: &str, name: &str, on: bool) -> Result<()> {
            self.calls.lock().unwrap().push(format!("suspend {ns}/{name} {on}"));
            Ok(())
        }
        async fn pods_running(&self, ns: &str, selector: &str) -> Result<u32> {
            let s = self.snap.lock().unwrap();
            Ok(s.workloads
                .iter()
                .filter(|w| w.id.namespace == ns && w.selector == selector)
                .map(|w| w.replicas.max(0) as u32)
                .sum())
        }
        async fn attached_volumes(&self, _keep: &[String]) -> Result<u32> {
            let mut n = self.volume_reads.lock().unwrap();
            *n += 1;
            Ok(if *n > self.volumes_after { 0 } else { 3 })
        }
        async fn can_i(&self, checks: &[Check]) -> Result<Vec<(Check, bool)>> {
            Ok(checks.iter().map(|c| (*c, true)).collect())
        }
    }

    fn rules() -> PlanRules {
        PlanRules {
            keep_namespaces: vec!["kube-system".into()],
            ..PlanRules::default()
        }
    }

    fn quiet() -> impl Fn(String) + Send + Sync {
        |_l: String| {}
    }

    #[tokio::test(start_paused = true)]
    async fn stop_then_restore_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let c = Fake::new();
        let (tx, rx) = tokio::sync::watch::channel(StepProgress::default());

        stop_apps(&c, &rules(), &path, false, &tx, &quiet()).await.unwrap();
        assert_eq!(
            c.calls(),
            vec![
                "scale argocd/StatefulSet/argocd-application-controller 0",
                "cordon a true",
                "suspend plane/backup true",
                "scale arr-stack/Deployment/sonarr 0",
                "scale plane/Deployment/web 0",
            ]
        );
        assert_eq!(*rx.borrow(), StepProgress { apps_stopped: 2, apps_total: 2, volumes_left: 0 });
        let saved = load_restore(&path).unwrap().unwrap();
        assert_eq!(saved.workloads.len(), 2);

        wait_volumes(&c, &[], false, &tx, &quiet()).await.unwrap();
        assert_eq!(rx.borrow().volumes_left, 0);

        c.calls.lock().unwrap().clear();
        restore(&c, &path, Duration::from_secs(60), &|| true, &tx, &quiet())
            .await
            .unwrap();
        assert_eq!(
            c.calls(),
            vec![
                "scale plane/Deployment/web 2",
                "scale arr-stack/Deployment/sonarr 1",
                "suspend plane/backup false",
                "cordon a false",
                "scale argocd/StatefulSet/argocd-application-controller 1",
            ]
        );
        assert!(!path.exists(), "a full restore deletes the file");
    }

    #[tokio::test(start_paused = true)]
    async fn dry_run_touches_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let c = Fake::new();
        let (tx, rx) = tokio::sync::watch::channel(StepProgress::default());
        let lines = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
        let l2 = lines.clone();
        let log = move |l: String| l2.lock().unwrap().push(l);
        stop_apps(&c, &rules(), &path, true, &tx, &log).await.unwrap();
        wait_volumes(&c, &[], true, &tx, &log).await.unwrap();
        assert!(c.calls().is_empty());
        assert!(!path.exists());
        assert_eq!(rx.borrow().apps_total, 2);
        let text = lines.lock().unwrap().join("\n");
        assert!(text.contains("would scale arr-stack/Deployment/sonarr to 0"), "{text}");
        assert!(text.contains("would pause argocd"), "{text}");
    }

    #[tokio::test(start_paused = true)]
    async fn failed_restore_keeps_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let mut c = Fake::new();
        let (tx, _rx) = tokio::sync::watch::channel(StepProgress::default());
        stop_apps(&c, &rules(), &path, false, &tx, &quiet()).await.unwrap();
        c.fail_scale = Some("web".into());
        let e = restore(&c, &path, Duration::from_secs(60), &|| true, &tx, &quiet())
            .await
            .unwrap_err()
            .to_string();
        assert!(e.contains("plane/Deployment/web"), "{e}");
        assert!(path.exists());
    }

    #[tokio::test(start_paused = true)]
    async fn restore_waits_for_ready_then_gives_up_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let c = Fake::new();
        let (tx, _rx) = tokio::sync::watch::channel(StepProgress::default());
        stop_apps(&c, &rules(), &path, false, &tx, &quiet()).await.unwrap();
        let start = tokio::time::Instant::now();
        // the NAS never answers: the wait ends at the timeout and restores anyway
        restore(&c, &path, Duration::from_secs(30), &|| false, &tx, &quiet())
            .await
            .unwrap();
        assert!(start.elapsed() >= Duration::from_secs(30));
        assert!(!path.exists());
    }
}
```

`tempfile` is already a dev-dependency of `rackscreen-sources`; `tokio`'s `test-util` feature (needed for `start_paused`) is in its dev-dependencies too.

- [ ] **Step 2: Run the tests to see them fail**

Run: `cargo test -p rackscreen-sources k8s_power::`
Expected: compile errors.

- [ ] **Step 3: Implement the trait, the steps and the file helpers**

Insert above the test module:

```rust
use std::future::Future;
use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result};
use rackscreen_core::power::plan::{plan, ClusterSnapshot, PlanRules, RestoreFile, WorkloadRef};
use tokio::sync::watch;

const POLL: Duration = Duration::from_secs(2);
const READY_POLL: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StepProgress {
    pub apps_stopped: u32,
    pub apps_total: u32,
    pub volumes_left: u32,
}

/// One permission the ServiceAccount needs (`SelfSubjectAccessReview`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Check {
    pub verb: &'static str,
    pub group: &'static str,
    pub resource: &'static str,
}

const fn check(verb: &'static str, group: &'static str, resource: &'static str) -> Check {
    Check { verb, group, resource }
}

pub const CHECKS: &[Check] = &[
    check("list", "apps", "deployments"),
    check("patch", "apps", "deployments"),
    check("list", "apps", "statefulsets"),
    check("patch", "apps", "statefulsets"),
    check("list", "batch", "cronjobs"),
    check("patch", "batch", "cronjobs"),
    check("list", "", "nodes"),
    check("patch", "", "nodes"),
    check("list", "", "pods"),
    check("list", "", "persistentvolumes"),
    check("list", "", "persistentvolumeclaims"),
    check("list", "longhorn.io", "volumes"),
];

pub trait Cluster: Send + Sync + 'static {
    fn snapshot(&self) -> impl Future<Output = Result<ClusterSnapshot>> + Send;
    fn scale(&self, w: &WorkloadRef, replicas: i32) -> impl Future<Output = Result<()>> + Send;
    fn cordon(&self, node: &str, on: bool) -> impl Future<Output = Result<()>> + Send;
    fn suspend_cronjob(&self, ns: &str, name: &str, on: bool)
        -> impl Future<Output = Result<()>> + Send;
    fn pods_running(&self, ns: &str, selector: &str) -> impl Future<Output = Result<u32>> + Send;
    fn attached_volumes(&self, keep: &[String]) -> impl Future<Output = Result<u32>> + Send;
    fn can_i(&self, checks: &[Check]) -> impl Future<Output = Result<Vec<(Check, bool)>>> + Send;
}

pub fn load_restore(path: &Path) -> Result<Option<RestoreFile>> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(
            serde_json::from_slice(&b).with_context(|| format!("parse {}", path.display()))?,
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("read {}", path.display())),
    }
}

/// Written to a temp file and renamed, so a power cut mid-write leaves the
/// old file.
pub fn save_restore(path: &Path, f: &RestoreFile) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(f)?)
        .with_context(|| format!("write {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("rename to {}", path.display()))
}

type Log<'a> = &'a (dyn Fn(String) + Send + Sync);

pub async fn stop_apps<C: Cluster>(
    c: &C,
    rules: &PlanRules,
    restore_path: &Path,
    dry: bool,
    progress: &watch::Sender<StepProgress>,
    log: Log<'_>,
) -> Result<()> {
    let snap = c.snapshot().await.context("read the cluster")?;
    let p = plan(&snap, rules);
    progress.send_modify(|s| {
        s.apps_total = p.total();
        s.apps_stopped = 0;
    });
    if dry {
        if let Some(a) = &p.argocd {
            log(format!("would pause argocd ({})", a.key()));
        }
        for n in &p.cordon {
            log(format!("would cordon {n}"));
        }
        for (ns, name) in &p.cronjobs {
            log(format!("would suspend cronjob {ns}/{name}"));
        }
        for (i, g) in p.groups.iter().enumerate() {
            for w in g {
                log(format!("would scale {} to 0 (group {})", w.key(), i + 1));
            }
        }
        return Ok(());
    }
    // originals first: a cut during the steps below still restores
    let mut file = load_restore(restore_path)?.unwrap_or_default();
    file.record(&snap, &p);
    save_restore(restore_path, &file)?;

    if let Some(a) = &p.argocd {
        if let Err(e) = c.scale(a, 0).await {
            log(format!("pause argocd: {e:#}"));
        }
    }
    for n in &p.cordon {
        if let Err(e) = c.cordon(n, true).await {
            log(format!("cordon {n}: {e:#}"));
        }
    }
    for (ns, name) in &p.cronjobs {
        if let Err(e) = c.suspend_cronjob(ns, name, true).await {
            log(format!("suspend {ns}/{name}: {e:#}"));
        }
    }
    let selector = |id: &WorkloadRef| {
        snap.workloads
            .iter()
            .find(|w| &w.id == id)
            .map(|w| w.selector.clone())
            .unwrap_or_default()
    };
    for group in &p.groups {
        for w in group {
            if let Err(e) = c.scale(w, 0).await {
                log(format!("scale {} to 0: {e:#}", w.key()));
            }
        }
        // the next group starts when this one's pods are gone
        let mut left: Vec<&WorkloadRef> = group.iter().collect();
        while !left.is_empty() {
            let mut still = Vec::new();
            for w in left {
                let sel = selector(w);
                // a workload without a selector cannot be watched: count it as gone
                if !sel.is_empty() && c.pods_running(&w.namespace, &sel).await.unwrap_or(1) > 0 {
                    still.push(w);
                } else {
                    progress.send_modify(|s| s.apps_stopped += 1);
                }
            }
            left = still;
            if !left.is_empty() {
                tokio::time::sleep(POLL).await;
            }
        }
    }
    log(format!("{} apps stopped", p.total()));
    Ok(())
}

pub async fn wait_volumes<C: Cluster>(
    c: &C,
    keep: &[String],
    dry: bool,
    progress: &watch::Sender<StepProgress>,
    log: Log<'_>,
) -> Result<()> {
    loop {
        let n = c.attached_volumes(keep).await.context("read Longhorn volumes")?;
        progress.send_modify(|s| s.volumes_left = n);
        if dry {
            log(format!("{n} Longhorn volumes attached now"));
            return Ok(());
        }
        if n == 0 {
            log("all Longhorn volumes detached".into());
            return Ok(());
        }
        tokio::time::sleep(POLL).await;
    }
}

pub async fn restore<C: Cluster>(
    c: &C,
    restore_path: &Path,
    ready_timeout: Duration,
    extra_ready: &(dyn Fn() -> bool + Send + Sync),
    progress: &watch::Sender<StepProgress>,
    log: Log<'_>,
) -> Result<()> {
    let Some(file) = load_restore(restore_path)? else {
        log("nothing to restore".into());
        return Ok(());
    };
    let deadline = tokio::time::Instant::now() + ready_timeout;
    loop {
        let nodes_ready = c
            .snapshot()
            .await
            .map(|s| !s.nodes.is_empty() && s.nodes.iter().all(|n| n.ready))
            .unwrap_or(false);
        if nodes_ready && extra_ready() {
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            log("not every node or host is back; restoring anyway".into());
            break;
        }
        tokio::time::sleep(READY_POLL).await;
    }
    let order = file.restore_order();
    progress.send_modify(|s| {
        s.apps_total = order.len() as u32;
        s.apps_stopped = 0;
    });
    let mut errors = Vec::new();
    for s in &order {
        match c.scale(&s.id, s.replicas).await {
            Ok(()) => progress.send_modify(|p| p.apps_stopped += 1),
            Err(e) => errors.push(format!("scale {} to {}: {e:#}", s.id.key(), s.replicas)),
        }
    }
    for (ns, name) in &file.cronjobs {
        if let Err(e) = c.suspend_cronjob(ns, name, false).await {
            errors.push(format!("resume cronjob {ns}/{name}: {e:#}"));
        }
    }
    for n in &file.cordoned {
        if let Err(e) = c.cordon(n, false).await {
            errors.push(format!("uncordon {n}: {e:#}"));
        }
    }
    if let Some(a) = &file.argocd {
        if let Err(e) = c.scale(&a.id, a.replicas).await {
            errors.push(format!("resume argocd: {e:#}"));
        }
    }
    if errors.is_empty() {
        std::fs::remove_file(restore_path)
            .with_context(|| format!("remove {}", restore_path.display()))?;
        log(format!("restored {} apps", order.len()));
        Ok(())
    } else {
        anyhow::bail!(errors.join("; "))
    }
}
```

`apps_stopped` doubles as "apps restored" during a restore (the view shows it as N/M under "Restoring apps").

- [ ] **Step 4: Run the tests**

Run: `cargo test -p rackscreen-sources k8s_power::`
Expected: 4 passed.

- [ ] **Step 5: Implement `KubeCluster` and `make_power_client`**

Append above the test module:

```rust
use k8s_openapi::api::apps::v1::{Deployment, StatefulSet};
use k8s_openapi::api::authorization::v1::{
    ResourceAttributes, SelfSubjectAccessReview, SelfSubjectAccessReviewSpec,
};
use k8s_openapi::api::batch::v1::CronJob;
use k8s_openapi::api::core::v1::{
    Node, PersistentVolume, PersistentVolumeClaim, Pod, PodTemplateSpec,
};
use k8s_openapi::apimachinery::pkg::apis::meta::v1::LabelSelector;
use kube::api::{ApiResource, DynamicObject, GroupVersionKind, ListParams, Patch, PatchParams, PostParams};
use kube::config::{AuthInfo, KubeConfigOptions, Kubeconfig};
use kube::{Api, Client, Config};
use rackscreen_core::power::plan::{CronJobInfo, Kind, NodeInfo, Workload};
use serde_json::json;

/// A client with the existing kubeconfig's server and CA, authenticated as
/// the `rackscreen-power` ServiceAccount.
pub async fn make_power_client(kubeconfig: &Path, token: &str) -> Result<Client> {
    let kc = Kubeconfig::read_from(kubeconfig)
        .with_context(|| format!("read {}", kubeconfig.display()))?;
    let mut cfg = Config::from_custom_kubeconfig(kc, &KubeConfigOptions::default())
        .await
        .context("kubeconfig")?;
    cfg.auth_info = AuthInfo {
        token: Some(token.trim().to_owned().into()),
        ..Default::default()
    };
    Client::try_from(cfg).context("client")
}

pub struct KubeCluster {
    client: Client,
}

impl KubeCluster {
    pub fn new(client: Client) -> KubeCluster {
        KubeCluster { client }
    }
}

fn selector_string(sel: Option<&LabelSelector>) -> String {
    let mut v: Vec<String> = sel
        .and_then(|s| s.match_labels.as_ref())
        .map(|m| m.iter().map(|(k, v)| format!("{k}={v}")).collect())
        .unwrap_or_default();
    v.sort();
    v.join(",")
}

fn template_volumes(t: &PodTemplateSpec) -> (Vec<String>, bool) {
    let vols = t
        .spec
        .as_ref()
        .and_then(|s| s.volumes.as_ref())
        .cloned()
        .unwrap_or_default();
    let claims = vols
        .iter()
        .filter_map(|v| v.persistent_volume_claim.as_ref().map(|c| c.claim_name.clone()))
        .collect();
    let nfs = vols.iter().any(|v| v.nfs.is_some());
    (claims, nfs)
}

fn workload(ns: Option<String>, name: Option<String>, kind: Kind, replicas: Option<i32>, sel: Option<&LabelSelector>, t: &PodTemplateSpec) -> Option<Workload> {
    let (claims, inline_nfs) = template_volumes(t);
    Some(Workload {
        id: WorkloadRef { namespace: ns?, kind, name: name? },
        replicas: replicas.unwrap_or(1),
        selector: selector_string(sel),
        claims,
        inline_nfs,
    })
}

fn longhorn_volumes() -> ApiResource {
    ApiResource::from_gvk_with_plural(
        &GroupVersionKind::gvk("longhorn.io", "v1beta2", "Volume"),
        "volumes",
    )
}

impl Cluster for KubeCluster {
    async fn snapshot(&self) -> Result<ClusterSnapshot> {
        let lp = ListParams::default();
        let mut out = ClusterSnapshot::default();
        for d in Api::<Deployment>::all(self.client.clone()).list(&lp).await?.items {
            let spec = d.spec.unwrap_or_default();
            out.workloads.extend(workload(
                d.metadata.namespace, d.metadata.name, Kind::Deployment,
                spec.replicas, Some(&spec.selector), &spec.template,
            ));
        }
        for s in Api::<StatefulSet>::all(self.client.clone()).list(&lp).await?.items {
            let spec = s.spec.unwrap_or_default();
            out.workloads.extend(workload(
                s.metadata.namespace, s.metadata.name, Kind::StatefulSet,
                spec.replicas, Some(&spec.selector), &spec.template,
            ));
        }
        let pvs = Api::<PersistentVolume>::all(self.client.clone()).list(&lp).await?.items;
        let driver_of = |pv_name: &str| {
            pvs.iter()
                .find(|p| p.metadata.name.as_deref() == Some(pv_name))
                .and_then(|p| p.spec.as_ref())
                .and_then(|s| {
                    s.csi.as_ref().map(|c| c.driver.clone())
                        .or_else(|| s.nfs.as_ref().map(|_| "nfs".to_string()))
                })
        };
        for c in Api::<PersistentVolumeClaim>::all(self.client.clone()).list(&lp).await?.items {
            let (Some(ns), Some(name)) = (c.metadata.namespace, c.metadata.name) else { continue };
            if let Some(d) = c.spec.and_then(|s| s.volume_name).and_then(|v| driver_of(&v)) {
                out.claim_drivers.insert((ns, name), d);
            }
        }
        for j in Api::<CronJob>::all(self.client.clone()).list(&lp).await?.items {
            let (Some(namespace), Some(name)) = (j.metadata.namespace, j.metadata.name) else { continue };
            out.cronjobs.push(CronJobInfo {
                namespace,
                name,
                suspended: j.spec.and_then(|s| s.suspend).unwrap_or(false),
            });
        }
        for n in Api::<Node>::all(self.client.clone()).list(&lp).await?.items {
            let st = n.status.unwrap_or_default();
            out.nodes.push(NodeInfo {
                name: n.metadata.name.unwrap_or_default(),
                ip: st.addresses.unwrap_or_default().into_iter()
                    .find(|a| a.type_ == "InternalIP").map(|a| a.address).unwrap_or_default(),
                ready: st.conditions.unwrap_or_default().iter()
                    .any(|c| c.type_ == "Ready" && c.status == "True"),
                unschedulable: n.spec.and_then(|s| s.unschedulable).unwrap_or(false),
            });
        }
        Ok(out)
    }

    async fn scale(&self, w: &WorkloadRef, replicas: i32) -> Result<()> {
        let patch = Patch::Merge(json!({ "spec": { "replicas": replicas } }));
        let pp = PatchParams::default();
        match w.kind {
            Kind::Deployment => {
                Api::<Deployment>::namespaced(self.client.clone(), &w.namespace)
                    .patch(&w.name, &pp, &patch).await?;
            }
            Kind::StatefulSet => {
                Api::<StatefulSet>::namespaced(self.client.clone(), &w.namespace)
                    .patch(&w.name, &pp, &patch).await?;
            }
        }
        Ok(())
    }

    async fn cordon(&self, node: &str, on: bool) -> Result<()> {
        Api::<Node>::all(self.client.clone())
            .patch(node, &PatchParams::default(), &Patch::Merge(json!({ "spec": { "unschedulable": on } })))
            .await?;
        Ok(())
    }

    async fn suspend_cronjob(&self, ns: &str, name: &str, on: bool) -> Result<()> {
        Api::<CronJob>::namespaced(self.client.clone(), ns)
            .patch(name, &PatchParams::default(), &Patch::Merge(json!({ "spec": { "suspend": on } })))
            .await?;
        Ok(())
    }

    async fn pods_running(&self, ns: &str, selector: &str) -> Result<u32> {
        let pods = Api::<Pod>::namespaced(self.client.clone(), ns)
            .list(&ListParams::default().labels(selector))
            .await?;
        Ok(pods.items.len() as u32)
    }

    async fn attached_volumes(&self, keep: &[String]) -> Result<u32> {
        let api: Api<DynamicObject> =
            Api::namespaced_with(self.client.clone(), "longhorn-system", &longhorn_volumes());
        let vols = api.list(&ListParams::default()).await?;
        Ok(vols
            .items
            .iter()
            .filter(|v| v.data["status"]["state"].as_str() == Some("attached"))
            .filter(|v| {
                let ns = v.data["status"]["kubernetesStatus"]["namespace"].as_str().unwrap_or("");
                !keep.iter().any(|k| k == ns)
            })
            .count() as u32)
    }

    async fn can_i(&self, checks: &[Check]) -> Result<Vec<(Check, bool)>> {
        let api = Api::<SelfSubjectAccessReview>::all(self.client.clone());
        let mut out = Vec::new();
        for c in checks {
            let review = SelfSubjectAccessReview {
                spec: SelfSubjectAccessReviewSpec {
                    resource_attributes: Some(ResourceAttributes {
                        verb: Some(c.verb.into()),
                        group: Some(c.group.into()),
                        resource: Some(c.resource.into()),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                ..Default::default()
            };
            let r = api.create(&PostParams::default(), &review).await?;
            out.push((*c, r.status.map(|s| s.allowed).unwrap_or(false)));
        }
        Ok(out)
    }
}
```

If the compiler reports a different field name in k8s-openapi 0.28 (for example `NodeAddress::type_`), follow the compiler: these are the generated names (`type_` for `type`). Run `cargo fmt` afterwards; the snippet above is intentionally compact.

- [ ] **Step 6: Build, test, clippy, commit**

Run: `cargo build -p rackscreen-sources && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
Expected: all pass.

```bash
git add crates/sources/src/k8s_power.rs crates/sources/src/lib.rs
git commit -m "feat: kubernetes steps for the UPS shutdown

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 6: `power:` config and the shared power files

**Files:**
- Modify: `crates/app/src/config.rs` (new `PowerCfg` family, field on `Config`, default, validation, tests)
- Create: `crates/app/src/power_files.rs`
- Modify: `crates/app/src/lib.rs` (add `pub mod power_files;`)
- Modify: `config.example.yaml` (a commented `power:` block)
- Modify: `docs/superpowers/specs/2026-11-30-ups-safe-shutdown-design.md` (section 9: add `lan_address`, `tailnet_address`; note `extra_hosts` defaults to empty)

**Interfaces:**
- Consumes: `rackscreen_core::power::{Mode, Settings, Triggers}`, `rackscreen_core::power::plan::{valid_pattern, PlanRules}`, `rackscreen_core::power::{Discharge, Measured}`.
- Produces (config): `Config::power: PowerCfg`; `PowerCfg { mode, nut: NutCfg { host, port, ups }, triggers: PowerTriggersCfg { runtime_left: SecsRule, on_battery: SecsRule, charge: PctRule }, failsafe: FailsafeCfg { charge_pct, runtime_secs }, ups_offdelay_secs, takeover_delay_secs, app_stop_timeout_secs, volume_detach_timeout_secs, final_wait_secs, keep_namespaces, order: PowerOrderCfg { first, last }, exclude, restore: PowerRestoreCfg { auto, timeout_secs }, extra_hosts: Vec<PowerHostCfg { name, ip }>, lan_address, tailnet_address }`; `PowerCfg::settings(&self) -> Settings`; `PowerCfg::rules(&self) -> PlanRules`; `PowerCfg::validate(&self) -> Result<()>`.
- Produces (files): `rackscreen_app::power_files::{STATE_DIR, NUT_FILE, TOKEN_FILE, RESTORE_FILE, LOG_FILE, HOSTS_FILE, NUT_USER, SECONDARY_USER, NutSecrets, Host, HostsFile, LogEntry, append_log, read_log, measured, unix_now}`.
  - `NutSecrets::load(dir: &Path) -> Result<Option<NutSecrets>>`
  - `HostsFile::load(dir: &Path) -> Result<Option<HostsFile>>`, `HostsFile::save(&self, dir: &Path) -> Result<()>`
  - `append_log(dir: &Path, e: &LogEntry) -> Result<()>`, `read_log(dir: &Path, max: usize) -> Result<Vec<LogEntry>>` (oldest first), `measured(&[LogEntry]) -> Measured`
  - `LogEntry { unix: i64, kind: String, text: String, secs: Option<u32>, discharge: Option<Discharge> }`; kinds used: `outage_start`, `outage_end`, `trigger`, `step`, `fsd`, `restore`, `hosts_off`, `app_stop`, `discharge`, `note`.

- [ ] **Step 1: Failing tests for the config**

Add to the `#[cfg(test)] mod tests` in `crates/app/src/config.rs`:

```rust
    #[test]
    fn power_defaults_are_not_written_and_map_to_settings() {
        let cfg = Config::default();
        assert_eq!(cfg.power.mode, rackscreen_core::power::Mode::Dry);
        assert_eq!(cfg.power.nut.port, 3493);
        assert_eq!(cfg.power.nut.ups, "apc");
        assert_eq!(cfg.power.failsafe.runtime_secs, 180);
        assert!(cfg.power.keep_namespaces.contains(&"pihole".to_string()));
        assert!(cfg.power.extra_hosts.is_empty());
        let yaml = serde_yaml_ng::to_string(&cfg).unwrap();
        assert!(!yaml.contains("power"), "{yaml}");

        let s = cfg.power.settings();
        assert_eq!(s.triggers.runtime_left_secs, Some(360));
        assert_eq!(s.triggers.on_battery_secs, Some(600));
        assert_eq!(s.triggers.charge_pct, None);
        assert_eq!(s.takeover_delay_secs, 5);
        let r = cfg.power.rules();
        assert_eq!(r.keep_namespaces, cfg.power.keep_namespaces);
    }

    #[test]
    fn power_round_trip_and_validation() {
        let text = r#"
screens:
  - roles: [cpu]
power:
  mode: armed
  triggers:
    charge: { enabled: true, pct: 40 }
  order: { first: ["arr-stack/*"], last: ["plane/StatefulSet/db"] }
  extra_hosts:
    - { name: truenas-scale, ip: 100.113.227.66 }
  lan_address: 192.168.0.21
"#;
        let cfg = Config::from_yaml(text).unwrap();
        assert_eq!(cfg.power.mode, rackscreen_core::power::Mode::Armed);
        assert_eq!(cfg.power.settings().triggers.charge_pct, Some(40.0));
        assert_eq!(cfg.power.triggers.runtime_left.secs, 360, "untouched defaults stay");
        cfg.validate().unwrap();
        let back = Config::from_yaml(&cfg.to_yaml().unwrap()).unwrap();
        assert_eq!(back.power, cfg.power);

        let bad = |f: &dyn Fn(&mut Config), want: &str| {
            let mut c = cfg.clone();
            f(&mut c);
            let e = c.validate().unwrap_err().to_string();
            assert!(e.contains(want), "{want}: {e}");
        };
        bad(&|c| c.power.triggers.runtime_left.secs = 120, "power.triggers.runtime_left");
        bad(&|c| c.power.triggers.charge.pct = 99.0, "power.triggers.charge.pct");
        bad(&|c| c.power.order.first = vec!["plane".into()], "power.order.first");
        bad(&|c| c.power.exclude = vec!["x/Pod/y".into()], "power.exclude");
        bad(&|c| c.power.extra_hosts[0].ip = "nas".into(), "power.extra_hosts");
        bad(&|c| c.power.lan_address = "pi".into(), "power.lan_address");
        bad(&|c| c.power.app_stop_timeout_secs = 5, "power.app_stop_timeout_secs");
        // a switched-off runtime rule is not compared with the failsafe
        let mut off = cfg.clone();
        off.power.triggers.runtime_left = SecsRule { enabled: false, secs: 60 };
        off.validate().unwrap();
    }
```

Check `Config::from_yaml` and `Config::to_yaml` exist (they do: `from_yaml` at the `pub fn from_yaml(text: &str)` line, `to_yaml` used by the `sen` test). If `from_yaml` already calls `validate`, the first `cfg.validate()` is redundant but harmless.

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test -p rackscreen-app config::tests::power_`
Expected: compile errors (`power` field missing).

- [ ] **Step 3: Implement the config**

In `crates/app/src/config.rs`:

1. Add the field to `Config` right after `portwatch`:

```rust
    /// UPS safe shutdown (NUT + the cluster). See the Power page.
    #[serde(default, skip_serializing_if = "PowerCfg::is_default")]
    pub power: PowerCfg,
```

2. In `impl Default for Config`, add `power: PowerCfg::default(),` after `portwatch`.

3. At the top of `Config::validate`, add `self.power.validate()?;`.

4. Add after `impl PortWatchCfg { … }`:

```rust
/// `power.nut`: where `upsd` listens and the UPS name in `ups.conf`.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct NutCfg {
    pub host: String,
    pub port: u16,
    pub ups: String,
}

impl Default for NutCfg {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".into(),
            port: 3493,
            ups: "apc".into(),
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
pub struct SecsRule {
    pub enabled: bool,
    pub secs: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
pub struct PctRule {
    pub enabled: bool,
    pub pct: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct PowerTriggersCfg {
    pub runtime_left: SecsRule,
    pub on_battery: SecsRule,
    pub charge: PctRule,
}

impl Default for PowerTriggersCfg {
    fn default() -> Self {
        Self {
            runtime_left: SecsRule { enabled: true, secs: 360 },
            on_battery: SecsRule { enabled: true, secs: 600 },
            charge: PctRule { enabled: false, pct: 50.0 },
        }
    }
}

/// NUT's own low-battery thresholds (`ups.conf` overrides), the failsafe
/// that works without RackScreen.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct FailsafeCfg {
    pub charge_pct: u32,
    pub runtime_secs: u32,
}

impl Default for FailsafeCfg {
    fn default() -> Self {
        Self { charge_pct: 10, runtime_secs: 180 }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct PowerOrderCfg {
    pub first: Vec<String>,
    pub last: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct PowerRestoreCfg {
    pub auto: bool,
    pub timeout_secs: u32,
}

impl Default for PowerRestoreCfg {
    fn default() -> Self {
        Self { auto: true, timeout_secs: 900 }
    }
}

/// A machine on the UPS that is not a k3s node (the NAS).
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct PowerHostCfg {
    pub name: String,
    pub ip: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct PowerCfg {
    pub mode: rackscreen_core::power::Mode,
    pub nut: NutCfg,
    pub triggers: PowerTriggersCfg,
    pub failsafe: FailsafeCfg,
    pub ups_offdelay_secs: u32,
    pub takeover_delay_secs: u32,
    pub app_stop_timeout_secs: u32,
    pub volume_detach_timeout_secs: u32,
    pub final_wait_secs: u32,
    pub keep_namespaces: Vec<String>,
    pub order: PowerOrderCfg,
    pub exclude: Vec<String>,
    pub restore: PowerRestoreCfg,
    pub extra_hosts: Vec<PowerHostCfg>,
    /// The Pi address the k3s nodes' `upsmon` uses (setup snippets).
    pub lan_address: String,
    /// The Pi address TrueNAS uses over Tailscale (setup snippets).
    pub tailnet_address: String,
}

impl Default for PowerCfg {
    fn default() -> Self {
        Self {
            mode: rackscreen_core::power::Mode::Dry,
            nut: NutCfg::default(),
            triggers: PowerTriggersCfg::default(),
            failsafe: FailsafeCfg::default(),
            ups_offdelay_secs: 20,
            takeover_delay_secs: 5,
            app_stop_timeout_secs: 180,
            volume_detach_timeout_secs: 120,
            final_wait_secs: 180,
            keep_namespaces: [
                "kube-system",
                "longhorn-system",
                "tailscale",
                "kured",
                "external-secrets",
                "pihole",
            ]
            .map(String::from)
            .to_vec(),
            order: PowerOrderCfg::default(),
            exclude: Vec::new(),
            restore: PowerRestoreCfg::default(),
            extra_hosts: Vec::new(),
            lan_address: String::new(),
            tailnet_address: String::new(),
        }
    }
}

fn in_range(what: &str, v: u32, lo: u32, hi: u32) -> Result<()> {
    anyhow::ensure!(
        (lo..=hi).contains(&v),
        "{what}: {v} is outside {lo}..={hi}"
    );
    Ok(())
}

impl PowerCfg {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }

    pub fn settings(&self) -> rackscreen_core::power::Settings {
        let t = &self.triggers;
        rackscreen_core::power::Settings {
            mode: self.mode,
            triggers: rackscreen_core::power::Triggers {
                runtime_left_secs: t.runtime_left.enabled.then_some(t.runtime_left.secs),
                on_battery_secs: t.on_battery.enabled.then_some(t.on_battery.secs),
                charge_pct: t.charge.enabled.then_some(t.charge.pct),
            },
            takeover_delay_secs: self.takeover_delay_secs,
            app_stop_timeout_secs: self.app_stop_timeout_secs,
            volume_detach_timeout_secs: self.volume_detach_timeout_secs,
        }
    }

    pub fn rules(&self) -> rackscreen_core::power::plan::PlanRules {
        rackscreen_core::power::plan::PlanRules {
            keep_namespaces: self.keep_namespaces.clone(),
            first: self.order.first.clone(),
            last: self.order.last.clone(),
            exclude: self.exclude.clone(),
        }
    }

    pub fn validate(&self) -> Result<()> {
        use rackscreen_core::power::plan::valid_pattern;
        let t = &self.triggers;
        in_range("power.triggers.runtime_left.secs", t.runtime_left.secs, 60, 3600)?;
        in_range("power.triggers.on_battery.secs", t.on_battery.secs, 30, 7200)?;
        anyhow::ensure!(
            (5.0..=95.0).contains(&t.charge.pct),
            "power.triggers.charge.pct: {} is outside 5..=95",
            t.charge.pct
        );
        in_range("power.failsafe.charge_pct", self.failsafe.charge_pct, 5, 50)?;
        in_range("power.failsafe.runtime_secs", self.failsafe.runtime_secs, 60, 900)?;
        anyhow::ensure!(
            !t.runtime_left.enabled || t.runtime_left.secs >= self.failsafe.runtime_secs,
            "power.triggers.runtime_left.secs ({}) must be at least power.failsafe.runtime_secs ({})",
            t.runtime_left.secs,
            self.failsafe.runtime_secs
        );
        in_range("power.ups_offdelay_secs", self.ups_offdelay_secs, 10, 600)?;
        in_range("power.takeover_delay_secs", self.takeover_delay_secs, 0, 60)?;
        in_range("power.app_stop_timeout_secs", self.app_stop_timeout_secs, 30, 1800)?;
        in_range("power.volume_detach_timeout_secs", self.volume_detach_timeout_secs, 30, 1800)?;
        in_range("power.final_wait_secs", self.final_wait_secs, 30, 900)?;
        in_range("power.restore.timeout_secs", self.restore.timeout_secs, 60, 3600)?;
        anyhow::ensure!(!self.nut.host.trim().is_empty(), "power.nut.host is empty");
        anyhow::ensure!(!self.nut.ups.trim().is_empty(), "power.nut.ups is empty");
        for (what, list) in [
            ("power.order.first", &self.order.first),
            ("power.order.last", &self.order.last),
            ("power.exclude", &self.exclude),
        ] {
            for p in list {
                anyhow::ensure!(
                    valid_pattern(p),
                    "{what}: '{p}' must be ns/* or ns/Deployment/name or ns/StatefulSet/name"
                );
            }
        }
        for h in &self.extra_hosts {
            anyhow::ensure!(!h.name.trim().is_empty(), "power.extra_hosts: a host has no name");
            anyhow::ensure!(
                h.ip.parse::<std::net::IpAddr>().is_ok(),
                "power.extra_hosts: '{}' is not an IP address (host {})",
                h.ip,
                h.name
            );
        }
        for (what, v) in [
            ("power.lan_address", &self.lan_address),
            ("power.tailnet_address", &self.tailnet_address),
        ] {
            anyhow::ensure!(
                v.is_empty() || v.parse::<std::net::IpAddr>().is_ok(),
                "{what}: '{v}' is not an IP address"
            );
        }
        Ok(())
    }
}
```

- [ ] **Step 4: Run the config tests**

Run: `cargo test -p rackscreen-app config::tests::power_`
Expected: 2 passed.

- [ ] **Step 5: Failing tests for the shared files**

Create `crates/app/src/power_files.rs` with the doc line `//! Files the power controller, the web UI and the root helpers share in /var/lib/rackscreen.` and this test module (then add `pub mod power_files;` to `crates/app/src/lib.rs`):

```rust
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
        assert_eq!(last2.iter().map(|e| e.secs).collect::<Vec<_>>(), vec![Some(3), Some(4)]);
        assert!(read_log(&dir.path().join("missing"), 10).unwrap().is_empty());
    }

    #[test]
    fn measured_takes_the_newest_numbers() {
        let mut d = entry("discharge", None);
        d.discharge = Some(Discharge { load_w: 63.0, pct_per_min: 4.0 });
        let log = vec![
            entry("app_stop", Some(100)),
            entry("hosts_off", Some(80)),
            d,
            entry("app_stop", Some(140)),
        ];
        let m = measured(&log);
        assert_eq!(m.app_stop_secs, Some(140));
        assert_eq!(m.hosts_off_secs, Some(80));
        assert_eq!(m.discharge, vec![Discharge { load_w: 63.0, pct_per_min: 4.0 }]);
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
        assert_eq!(NutSecrets::load(dir.path()).unwrap().unwrap().secondary_password, "b");
        let h = HostsFile {
            hosts: vec![Host { name: "a".into(), ip: "192.168.0.9".into() }],
            final_wait_secs: 180,
        };
        h.save(dir.path()).unwrap();
        assert_eq!(HostsFile::load(dir.path()).unwrap(), Some(h));
    }
}
```

`tempfile` is already a dev-dependency of `rackscreen-app`.

- [ ] **Step 6: Implement the shared files**

Insert above the tests:

```rust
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
    if std::fs::metadata(&path).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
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
    let newest = |kind: &str| entries.iter().rev().find(|e| e.kind == kind).and_then(|e| e.secs);
    Measured {
        app_stop_secs: newest("app_stop"),
        hosts_off_secs: newest("hosts_off"),
        discharge: entries.iter().filter_map(|e| e.discharge).collect(),
    }
}
```

- [ ] **Step 7: Example config and spec**

Append to `config.example.yaml`:

```yaml
# UPS safe shutdown (see the Power page). NUT on this Pi powers every machine
# off; RackScreen stops the cluster's apps first and raises FSD.
# power:
#   mode: dry                      # off | dry | armed
#   nut: { host: 127.0.0.1, port: 3493, ups: apc }
#   triggers:
#     runtime_left: { enabled: true, secs: 360 }
#     on_battery:   { enabled: true, secs: 600 }
#     charge:       { enabled: false, pct: 50 }
#   failsafe: { charge_pct: 10, runtime_secs: 180 }
#   ups_offdelay_secs: 20
#   takeover_delay_secs: 5
#   app_stop_timeout_secs: 180
#   volume_detach_timeout_secs: 120
#   final_wait_secs: 180
#   keep_namespaces: [kube-system, longhorn-system, tailscale, kured, external-secrets, pihole]
#   order: { first: [], last: [] }  # "ns/*" or "ns/Deployment/name"
#   exclude: []
#   restore: { auto: true, timeout_secs: 900 }
#   extra_hosts:
#     - { name: truenas-scale, ip: 100.113.227.66 }
#   lan_address: 192.168.0.21       # the Pi, as the k3s nodes reach it
#   tailnet_address: 100.125.40.71  # the Pi, as TrueNAS reaches it
```

In the spec's section 9 YAML block add the two lines `lan_address: 192.168.0.21` and `tailnet_address: 100.125.40.71` with the same comments, and under the block add: "`extra_hosts` and both addresses default to empty; the values above are this setup's."

- [ ] **Step 8: Run, check, commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
Expected: all pass. (A config golden or "every field documented" test may now flag `power`; if a test lists top-level config keys, add `power` there.)

```bash
git add crates/app/src/config.rs crates/app/src/power_files.rs crates/app/src/lib.rs config.example.yaml docs/superpowers/specs/2026-11-30-ups-safe-shutdown-design.md
git commit -m "feat: power config block and shared power files

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Root helpers `nut-setup` and `power-final`

**Files:**
- Create: `crates/ops/src/nut_setup.rs`
- Create: `crates/ops/src/power_final.rs`
- Modify: `crates/ops/src/lib.rs` (add `pub mod nut_setup;` and `pub mod power_final;`)
- Modify: `crates/ops/src/install.rs` (sudoers text and step title)
- Modify: `src/main.rs` (subcommands `NutSetup`, `PowerFinal`)

**Interfaces:**
- Consumes: `rackscreen_ops::shell::{Shell, FakeShell, Output}`, `rackscreen_app::power_files::{STATE_DIR, NUT_FILE, LOG_FILE, NUT_USER, SECONDARY_USER, NutSecrets, HostsFile, LogEntry, append_log, unix_now}`, `rackscreen_app::config::Config`.
- Produces:
  - `nut_setup::{set_section, set_keys, set_directive, NutSetup}`; `NutSetup::run(&self, out: &mut dyn FnMut(String)) -> Result<()>`.
  - `power_final::{wait_dark, run}`; `wait_dark(hosts: &[String], max: Duration, alive: &mut dyn FnMut(&str) -> bool, sleep: &mut dyn FnMut(Duration), elapsed: &mut dyn FnMut() -> Duration) -> Option<u32>`; `run(sh: &dyn Shell, state_dir: &Path) -> Result<()>`.
  - `install::sudoers_text` now also allows `{binary} nut-setup`.
  - CLI: `rackscreen nut-setup` (root; re-runs itself with sudo like `tailscale-setup`), `rackscreen power-final` (run by `upsmon` as root; never prompts).

- [ ] **Step 1: Failing tests for the text edits**

Create `crates/ops/src/nut_setup.rs` with the doc line `//! \`rackscreen nut-setup\`: NUT users, upsmon and ups.conf settings for the UPS shutdown. Root; idempotent.` and:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::FakeShell;

    const USERS: &str = "[upsmon]\n\tpassword = x\n\tupsmon primary\n";
    const UPSMON: &str = "MONITOR apc@localhost 1 upsmon x primary\n# SHUTDOWNCMD \"/sbin/old\"\nSHUTDOWNCMD \"/sbin/shutdown -h +0\"\nPOWERDOWNFLAG /etc/killpower\n";
    const UPS: &str = "maxretry = 3\n\n[apc]\n\tdriver = usbhid-ups\n\tport = auto\n\toffdelay = 60\n\n[other]\n\tdriver = dummy-ups\n";

    #[test]
    fn sections_are_replaced_or_appended() {
        let t = set_section(USERS, "rackscreen", &["password = a".into(), "actions = FSD".into()]);
        assert_eq!(
            t,
            "[upsmon]\n\tpassword = x\n\tupsmon primary\n\n[rackscreen]\n\tpassword = a\n\tactions = FSD\n"
        );
        let again = set_section(&t, "rackscreen", &["password = b".into(), "actions = FSD".into()]);
        assert!(again.contains("password = b") && !again.contains("password = a"), "{again}");
        assert!(again.contains("[upsmon]\n\tpassword = x"), "{again}");
    }

    #[test]
    fn directives_replace_the_live_line() {
        let t = set_directive(UPSMON, "SHUTDOWNCMD", "\"/usr/local/bin/rackscreen power-final\"");
        assert!(t.contains("# SHUTDOWNCMD \"/sbin/old\""), "comments stay: {t}");
        assert!(t.contains("\nSHUTDOWNCMD \"/usr/local/bin/rackscreen power-final\"\n"), "{t}");
        assert!(!t.contains("shutdown -h +0\"\n"), "{t}");
        let t = set_directive(&t, "HOSTSYNC", "15");
        assert!(t.ends_with("HOSTSYNC 15\n"), "{t}");
    }

    #[test]
    fn keys_go_into_the_ups_section() {
        let t = set_keys(
            UPS,
            "apc",
            &[("ignorelb", None), ("offdelay", Some("20".into())), ("ondelay", Some("30".into()))],
        )
        .unwrap();
        assert!(t.contains("[apc]\n\tignorelb\n\toffdelay = 20\n\tondelay = 30\n\tdriver = usbhid-ups"), "{t}");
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
        assert!(sh.called("systemctl restart nut-driver.target nut-server.service nut-monitor.service"));

        // a second run keeps the passwords and the first backup
        std::fs::write(nut.join("ups.conf.rackscreen.bak"), "first").unwrap();
        setup.run(&mut |_| {}).unwrap();
        let again: rackscreen_app::power_files::NutSecrets =
            serde_json::from_slice(&std::fs::read(state.join("nut.json")).unwrap()).unwrap();
        assert_eq!(again, secrets);
        assert_eq!(std::fs::read_to_string(nut.join("ups.conf.rackscreen.bak")).unwrap(), "first");
    }
}
```

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test -p rackscreen-ops nut_setup::`
Expected: compile errors.

- [ ] **Step 3: Implement `nut_setup.rs`**

Insert above the tests:

```rust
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
        let text = std::fs::read_to_string(&path)
            .with_context(|| format!("read {}", path.display()))?;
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
                    ("override.battery.charge.low", Some(self.failsafe_charge_pct.to_string())),
                    ("override.battery.runtime.low", Some(self.failsafe_runtime_secs.to_string())),
                    ("offdelay", Some(self.offdelay_secs.to_string())),
                    // usbhid-ups wants ondelay above offdelay
                    ("ondelay", Some((self.offdelay_secs + 10).to_string())),
                ],
            )
        })?;
        self.sh.check(
            "systemctl",
            &["restart", "nut-driver.target", "nut-server.service", "nut-monitor.service"],
        )?;
        out("NUT restarted".into());
        Ok(())
    }
}
```

- [ ] **Step 4: Run the `nut_setup` tests**

Run: `cargo test -p rackscreen-ops nut_setup::`
Expected: 4 passed. (`tempfile` is a regular dependency of `rackscreen-ops`; `serde_json` too.)

- [ ] **Step 5: Failing tests for `power_final`**

Create `crates/ops/src/power_final.rs` with the doc line `//! \`rackscreen power-final\`: NUT's SHUTDOWNCMD on the RackScreen Pi. Waits until every other machine on the UPS stops answering ping, logs how long that took, then powers the Pi off.` and:

```rust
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
            hosts: vec![Host { name: "a".into(), ip: "192.168.0.9".into() }],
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
}
```

- [ ] **Step 6: Implement `power_final.rs`**

Insert above the tests:

```rust
use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::Result;
use rackscreen_app::power_files::{append_log, unix_now, Host, HostsFile, LogEntry};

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

pub fn run(sh: &dyn Shell, state_dir: &Path) -> Result<()> {
    let file = HostsFile::load(state_dir).ok().flatten();
    let (hosts, max) = match &file {
        Some(f) => (
            f.hosts.iter().map(|h: &Host| h.ip.clone()).collect::<Vec<_>>(),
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
                format!("hosts still answering after {} s; powering off anyway", max.as_secs()),
            ),
        };
        // the log is best effort: never block the power-off on it
        let _ = append_log(
            state_dir,
            &LogEntry {
                unix: unix_now(),
                kind: if got.is_some() { "hosts_off".into() } else { "note".into() },
                text,
                secs: got.map(|_| secs),
                discharge: None,
            },
        );
    }
    sh.check("systemctl", &["poweroff"])?;
    Ok(())
}
```

Note: a timed-out wait is logged as `note`, not `hosts_off`, so it does not feed a too-short measurement into the recommendations.

- [ ] **Step 7: Run the `power_final` tests**

Run: `cargo test -p rackscreen-ops power_final::`
Expected: 3 passed.

- [ ] **Step 8: Sudoers and CLI**

In `crates/ops/src/install.rs`:

```rust
            StepId::Sudoers => {
                "Allow the service user to run rackscreen update, tailscale-setup and nut-setup"
            }
```

and

```rust
/// The sudoers drop-in: exactly `rackscreen update`, `rackscreen
/// tailscale-setup` and `rackscreen nut-setup` (no other arguments), as
/// root, no password.
pub fn sudoers_text(user: &str, binary: &str) -> String {
    format!(
        "{user} ALL=(root) NOPASSWD: {binary} update\n\
         {user} ALL=(root) NOPASSWD: {binary} tailscale-setup\n\
         {user} ALL=(root) NOPASSWD: {binary} nut-setup\n"
    )
}
```

Update any existing test in `install.rs` that asserts the exact sudoers text to include the third line.

In `src/main.rs`, add to `enum Cmd` after `TailscaleSetup`:

```rust
    /// Write the NUT users, upsmon and ups.conf settings the UPS shutdown
    /// needs (what the web UI's Power page runs through sudo)
    NutSetup,
    /// NUT's SHUTDOWNCMD on this Pi: wait for the other machines on the UPS
    /// to go dark, then power off (run by upsmon as root)
    PowerFinal,
```

and to the `match cli.cmd` after the `TailscaleSetup` arm:

```rust
        Some(Cmd::NutSetup) => {
            ensure_root()?;
            let cfg = Config::load_or_default(&Config::default_path())?;
            let user = running_service_user(&RealShell).unwrap_or_else(service_user);
            let setup = rackscreen_ops::nut_setup::NutSetup {
                sh: &RealShell,
                nut_dir: "/etc/nut".into(),
                state_dir: rackscreen_app::power_files::STATE_DIR.into(),
                user,
                binary: rackscreen_ops::paths::Paths::system().binary().to_string_lossy().into(),
                ups: cfg.power.nut.ups.clone(),
                failsafe_charge_pct: cfg.power.failsafe.charge_pct,
                failsafe_runtime_secs: cfg.power.failsafe.runtime_secs,
                offdelay_secs: cfg.power.ups_offdelay_secs,
            };
            setup.run(&mut |l| {
                println!("{l}");
                let _ = std::io::stdout().flush();
            })
        }
        Some(Cmd::PowerFinal) => rackscreen_ops::power_final::run(
            &RealShell,
            std::path::Path::new(rackscreen_app::power_files::STATE_DIR),
        ),
```

(`running_service_user`, `service_user`, `RealShell`, `Config` and `Write` are already imported in `main.rs` for `tailscale-setup`; add whatever the compiler reports missing.)

- [ ] **Step 9: Run, check, commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo run -- --help | grep -E "nut-setup|power-final"`
Expected: tests pass; the help lists both subcommands.

```bash
git add crates/ops src/main.rs
git commit -m "feat: nut-setup and power-final root helpers

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 8: Power controller and hub handle

**Files:**
- Create: `crates/app/src/power.rs`
- Modify: `crates/app/src/lib.rs` (add `pub mod power;`)
- Modify: `crates/app/src/hub.rs` (store the handle, accessors)
- Modify: `crates/app/src/run.rs` (`Monitor::start_with_hub` pushes the current `power:` block to the controller)
- Modify: `src/main.rs` (`run()` starts the controller outside `--sim` and the fake source)

**Interfaces:**
- Consumes: Tasks 1–6 (`Machine`, `Input`, `Action`, `Manual`, `Progress`, `PowerView`, `State`, `UpsReading`, `recommend`, `warnings`, `full_runtime`, `plan`, `NutClient`, `KubeCluster`, `make_power_client`, `stop_apps`, `wait_volumes`, `restore`, `CHECKS`, `StepProgress`, `PowerCfg`, `power_files::*`).
- Produces:
  - `rackscreen_app::power::{start, PowerInit, PowerHandle, PowerStatus, HostStatus, SetupStatus, Command}`.
  - `start(hub: Arc<Hub>, init: PowerInit, dir: PathBuf) -> Result<()>` spawns thread `power`.
  - `PowerInit { power: PowerCfg, kubeconfig: PathBuf }`.
  - `Command::Manual(Manual, tokio::sync::oneshot::Sender<Result<(), String>>)`, `Command::Reload`.
  - `PowerStatus` (serde `Serialize`): `running, mode, nut_ok, nut_error, ups, state, view, hosts, recs, warnings, measured, plan, restore_pending, setup, version`.
  - Hub: `set_power(PowerHandle)`, `power_status() -> Option<PowerStatus>`, `power_send(Command) -> bool`, `power_config(PowerInit)`.

Behaviour:
- Loop (`tokio::select!`): NUT poll every 2 s, machine tick every 1 s, cluster refresh every 60 s (nodes, plan preview, `SelfSubjectAccessReview`s, `power-hosts.json`), commands, config changes, step completion. After every branch the status is republished.
- One step task at a time (`Option<JoinHandle<Result<(), String>>>` kept outside `Ctl` so `select!` can borrow both). `AbortStep` aborts it; an aborted step never reports.
- No ServiceAccount token: the k8s steps fail at once with a clear error; the run still reaches FSD.
- `Fsd { dry: false }`: refresh `power-hosts.json`, log the discharge so far, then `FSD` on a fresh connection with the `rackscreen` password from `nut.json` (3 tries, 1 s apart). Without `nut.json` it logs that FSD could not be sent (NUT's low-battery failsafe still works).
- `Restore` with `restore.auto: false` and no button press fails at once with "waiting for Restore on the Power page", which puts the machine in `RestoreFailed` (the button). The App stop test, Cancel and the Restore button count as a press.
- Measurements logged: `app_stop` (from `StopApps` to the end of `WaitVolumes`, real and test runs only, not after a timeout), `discharge` (from the outage start to mains back or FSD, at least 2 min and a drop > 0).
- Log kinds from machine log lines: `on battery` → `outage_start`, `mains back` → `outage_end`, `shutdown started…` → `trigger`, `sending FSD` → `fsd`, `restore done` → `restore`, others `note`. Step lines from the k8s tasks → `step`.

- [ ] **Step 1: Failing tests (pure helpers + one end-to-end loop test)**

Create `crates/app/src/power.rs` with the module doc:

```rust
//! The power controller: one thread for the life of the process (it outlives
//! the monitor, which restarts on every config save). It polls upsd, feeds
//! the state machine, runs its actions, keeps the power log and publishes a
//! `PowerStatus` through the hub.
```

and this test module:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::power::plan::NodeInfo;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    #[test]
    fn log_kinds() {
        assert_eq!(log_kind("on battery"), "outage_start");
        assert_eq!(log_kind("mains back"), "outage_end");
        assert_eq!(log_kind("shutdown started: RuntimeLeft (Real)"), "trigger");
        assert_eq!(log_kind("sending FSD"), "fsd");
        assert_eq!(log_kind("restore done"), "restore");
        assert_eq!(log_kind("anything"), "note");
    }

    #[test]
    fn hosts_from_nodes_extra_and_clients() {
        let nodes = vec![
            NodeInfo { name: "a".into(), ip: "192.168.0.9".into(), ready: true, unschedulable: false },
            NodeInfo { name: "b".into(), ip: "192.168.0.98".into(), ready: true, unschedulable: false },
        ];
        let extra = vec![PowerHostCfg { name: "nas".into(), ip: "100.113.227.66".into() }];
        let clients = vec!["127.0.0.1".to_string(), "192.168.0.9".into(), "100.113.227.66".into()];
        let h = host_statuses(&nodes, &extra, &clients);
        assert_eq!(
            h.iter().map(|h| (h.name.as_str(), h.connected, h.node)).collect::<Vec<_>>(),
            vec![("a", true, true), ("b", false, true), ("nas", true, false)]
        );
    }

    #[test]
    fn discharge_needs_two_minutes_and_a_drop() {
        assert_eq!(
            discharge(80.0, 60.0, 300.0, 63.0),
            Some(Discharge { load_w: 63.0, pct_per_min: 4.0 })
        );
        assert_eq!(discharge(80.0, 79.0, 60.0, 63.0), None);
        assert_eq!(discharge(80.0, 80.0, 600.0, 63.0), None);
    }

    /// A upsd that serves `status` for `LIST VAR`, no clients, accepts any
    /// login and records `FSD`.
    async fn fake_upsd(status: &'static str, runtime: &'static str) -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (s, _) = listener.accept().await.unwrap();
                let seen = seen2.clone();
                tokio::spawn(async move {
                    let (r, mut w) = s.into_split();
                    let mut lines = BufReader::new(r).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        let reply = match line.as_str() {
                            "LIST VAR apc" => format!(
                                "BEGIN LIST VAR apc\nVAR apc ups.status \"{status}\"\nVAR apc battery.charge \"40\"\nVAR apc battery.runtime \"{runtime}\"\nVAR apc ups.load \"7\"\nVAR apc ups.realpower.nominal \"900\"\nEND LIST VAR apc\n"
                            ),
                            "LIST CLIENT apc" => "BEGIN LIST CLIENT apc\nEND LIST CLIENT apc\n".into(),
                            l if l.starts_with("USERNAME") || l.starts_with("PASSWORD") => "OK\n".into(),
                            "FSD apc" => {
                                seen.lock().unwrap().push(line.clone());
                                "OK FSD-SET\n".into()
                            }
                            _ => "ERR UNKNOWN-COMMAND\n".into(),
                        };
                        w.write_all(reply.as_bytes()).await.unwrap();
                    }
                });
            }
        });
        (port, seen)
    }

    fn init(port: u16, mode: rackscreen_core::power::Mode) -> PowerInit {
        let mut power = PowerCfg::default();
        power.mode = mode;
        power.nut.port = port;
        PowerInit { power, kubeconfig: "/nonexistent".into() }
    }

    #[tokio::test]
    async fn armed_outage_without_cluster_access_still_sends_fsd() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(NUT_FILE),
            r#"{"rackscreen_password":"pw","secondary_password":"x"}"#,
        )
        .unwrap();
        // on battery with 100 s left: the runtime rule (360 s) fires at once
        let (port, seen) = fake_upsd("OB DISCHRG", "100").await;
        let (cfg_tx, cfg_rx) = watch::channel(init(port, rackscreen_core::power::Mode::Armed));
        let (_cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (status_tx, status_rx) = watch::channel(PowerStatus::default());
        let d = dir.path().to_path_buf();
        let task = tokio::spawn(run(d, cfg_rx, cmd_rx, status_tx));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        while seen.lock().unwrap().is_empty() {
            assert!(tokio::time::Instant::now() < deadline, "no FSD within 20 s");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        // the status is published after the FSD action finished
        while !matches!(status_rx.borrow().state, State::Fsd { .. }) {
            assert!(tokio::time::Instant::now() < deadline, "state never reached Fsd");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let log = read_log(dir.path(), 100).unwrap();
        assert!(log.iter().any(|e| e.kind == "trigger"), "{log:?}");
        assert!(log.iter().any(|e| e.kind == "fsd"), "{log:?}");
        task.abort();
        drop(cfg_tx);
    }

    #[tokio::test]
    async fn dry_mode_never_sends_fsd() {
        let dir = tempfile::tempdir().unwrap();
        let (port, seen) = fake_upsd("OB DISCHRG", "100").await;
        let (_cfg_tx, cfg_rx) = watch::channel(init(port, rackscreen_core::power::Mode::Dry));
        let (_cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (status_tx, status_rx) = watch::channel(PowerStatus::default());
        let task = tokio::spawn(run(dir.path().to_path_buf(), cfg_rx, cmd_rx, status_tx));
        let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
        loop {
            if matches!(status_rx.borrow().state, State::Fsd { kind: RunKind::Dry, .. }) {
                break;
            }
            assert!(tokio::time::Instant::now() < deadline, "dry run did not finish");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert!(seen.lock().unwrap().is_empty());
        let view = status_rx.borrow().view.clone().unwrap();
        assert!(view.dry && view.takeover);
        task.abort();
    }

    #[tokio::test]
    async fn manual_command_is_answered() {
        let dir = tempfile::tempdir().unwrap();
        let (port, _seen) = fake_upsd("OL CHRG", "1500").await;
        let (_cfg_tx, cfg_rx) = watch::channel(init(port, rackscreen_core::power::Mode::Dry));
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (status_tx, _status_rx) = watch::channel(PowerStatus::default());
        let task = tokio::spawn(run(dir.path().to_path_buf(), cfg_rx, cmd_rx, status_tx));
        let (tx, rx) = tokio::sync::oneshot::channel();
        cmd_tx.send(Command::Manual(Manual::ShutdownNow, tx)).unwrap();
        assert_eq!(
            rx.await.unwrap(),
            Err("arm the shutdown first (power.mode: armed)".to_string())
        );
        task.abort();
    }
}
```

- [ ] **Step 2: Run them to see them fail**

Run: `cargo test -p rackscreen-app power::tests`
Expected: compile errors.

- [ ] **Step 3: Implement the controller**

Insert between the module doc and the tests:

```rust
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use rackscreen_core::power::machine::{
    Action, Input, Machine, Manual, PowerView, Progress, RunKind, State,
};
use rackscreen_core::power::plan::{plan, NodeInfo};
use rackscreen_core::power::{
    full_runtime, recommend, warnings, Discharge, Measured, Mode, Recs, UpsReading, Warning,
};
use rackscreen_sources::k8s_power::{
    self, make_power_client, KubeCluster, StepProgress, CHECKS,
};
use rackscreen_sources::nut::NutClient;
use serde::Serialize;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

use crate::config::{PowerCfg, PowerHostCfg};
use crate::hub::Hub;
use crate::power_files::{
    append_log, measured, read_log, unix_now, Host, HostsFile, LogEntry, NutSecrets, NUT_USER,
    RESTORE_FILE, TOKEN_FILE,
};

const NUT_POLL: Duration = Duration::from_secs(2);
const TICK: Duration = Duration::from_secs(1);
const CLUSTER_POLL: Duration = Duration::from_secs(60);
const LOG_MEMORY: usize = 2000;

#[derive(Clone, Debug, PartialEq)]
pub struct PowerInit {
    pub power: PowerCfg,
    pub kubeconfig: PathBuf,
}

pub enum Command {
    Manual(Manual, oneshot::Sender<Result<(), String>>),
    /// The token or `nut.json` changed on disk.
    Reload,
}

pub struct PowerHandle {
    pub cmd: mpsc::UnboundedSender<Command>,
    pub status: watch::Receiver<PowerStatus>,
    pub cfg: watch::Sender<PowerInit>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct HostStatus {
    pub name: String,
    pub ip: String,
    pub connected: bool,
    /// A k3s node (else an `extra_hosts` entry).
    pub node: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct SetupStatus {
    /// `nut.json` exists: `rackscreen nut-setup` ran.
    pub nut_setup: bool,
    pub token: bool,
    /// `"verb group/resource"` → allowed; `None` before the first check.
    pub service_account: Option<Vec<(String, bool)>>,
    pub k8s_error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct PowerStatus {
    pub running: bool,
    pub mode: Mode,
    pub nut_ok: bool,
    pub nut_error: Option<String>,
    pub ups: Option<UpsReading>,
    pub state: State,
    pub view: Option<PowerView>,
    pub hosts: Vec<HostStatus>,
    pub recs: Option<Recs>,
    pub warnings: Vec<Warning>,
    pub measured: Measured,
    /// first / middle / last as `ns/Kind/name`.
    pub plan: Option<[Vec<String>; 3]>,
    pub restore_pending: bool,
    pub setup: SetupStatus,
    /// Bumped on every publish; the render loop applies a view only when it changed.
    pub version: u64,
}

pub fn start(hub: Arc<Hub>, init: PowerInit, dir: PathBuf) -> Result<()> {
    let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
    let (status_tx, status_rx) = watch::channel(PowerStatus::default());
    let (cfg_tx, cfg_rx) = watch::channel(init);
    hub.set_power(PowerHandle {
        cmd: cmd_tx,
        status: status_rx,
        cfg: cfg_tx,
    });
    std::thread::Builder::new()
        .name("power".into())
        .spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("power runtime");
            rt.block_on(run(dir, cfg_rx, cmd_rx, status_tx));
        })?;
    Ok(())
}

fn log_kind(text: &str) -> &'static str {
    if text == "on battery" {
        "outage_start"
    } else if text == "mains back" {
        "outage_end"
    } else if text.starts_with("shutdown started") {
        "trigger"
    } else if text == "sending FSD" {
        "fsd"
    } else if text == "restore done" {
        "restore"
    } else {
        "note"
    }
}

fn host_statuses(nodes: &[NodeInfo], extra: &[PowerHostCfg], clients: &[String]) -> Vec<HostStatus> {
    let mut out: Vec<HostStatus> = nodes
        .iter()
        .map(|n| HostStatus {
            name: n.name.clone(),
            ip: n.ip.clone(),
            connected: clients.contains(&n.ip),
            node: true,
        })
        .collect();
    out.extend(extra.iter().map(|h| HostStatus {
        name: h.name.clone(),
        ip: h.ip.clone(),
        connected: clients.contains(&h.ip),
        node: false,
    }));
    out
}

/// Charge lost per minute over an outage, when it says anything.
fn discharge(start_pct: f32, end_pct: f32, secs: f64, avg_load_w: f32) -> Option<Discharge> {
    let drop = start_pct - end_pct;
    (secs >= 120.0 && drop > 0.0).then(|| Discharge {
        load_w: avg_load_w,
        pct_per_min: drop / (secs / 60.0) as f32,
    })
}

struct Outage {
    t0: f64,
    start_pct: f32,
    load_sum: f32,
    samples: u32,
}

struct Ctl {
    dir: PathBuf,
    init: PowerInit,
    machine: Machine,
    nut: Option<NutClient>,
    nut_error: Option<String>,
    clients_tx: watch::Sender<Vec<String>>,
    cluster: Option<Arc<KubeCluster>>,
    k8s_error: Option<String>,
    service_account: Option<Vec<(String, bool)>>,
    nodes: Vec<NodeInfo>,
    plan: Option<[Vec<String>; 3]>,
    progress_tx: watch::Sender<StepProgress>,
    log: Vec<LogEntry>,
    outage: Option<Outage>,
    /// When the current StopApps started, for `app_stop` (not after a timeout).
    stop_started: Option<f64>,
    timed_out: bool,
    restore_pressed: bool,
    token: Option<String>,
    secrets: Option<NutSecrets>,
    version: u64,
}

impl Ctl {
    fn new(dir: PathBuf, init: PowerInit) -> Ctl {
        let (clients_tx, _) = watch::channel(Vec::new());
        let (progress_tx, _) = watch::channel(StepProgress::default());
        let mut c = Ctl {
            log: read_log(&dir, LOG_MEMORY).unwrap_or_default(),
            machine: Machine::new(init.power.settings()),
            dir,
            init,
            nut: None,
            nut_error: None,
            clients_tx,
            cluster: None,
            k8s_error: None,
            service_account: None,
            nodes: Vec::new(),
            plan: None,
            progress_tx,
            outage: None,
            stop_started: None,
            timed_out: false,
            restore_pressed: false,
            token: None,
            secrets: None,
            version: 0,
        };
        c.reload();
        c
    }

    fn reload(&mut self) {
        self.token = std::fs::read_to_string(self.dir.join(TOKEN_FILE))
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        self.secrets = NutSecrets::load(&self.dir).ok().flatten();
        self.cluster = None;
    }

    fn set_init(&mut self, init: PowerInit) {
        if init.kubeconfig != self.init.kubeconfig {
            self.cluster = None;
        }
        if init.power.nut != self.init.power.nut {
            self.nut = None;
        }
        self.machine.set_settings(init.power.settings());
        self.init = init;
    }

    fn note(&mut self, kind: &str, text: String, secs: Option<u32>, d: Option<Discharge>) {
        tracing::info!("power: {text}");
        let e = LogEntry {
            unix: unix_now(),
            kind: kind.into(),
            text,
            secs,
            discharge: d,
        };
        if let Err(err) = append_log(&self.dir, &e) {
            tracing::warn!("power log: {err:#}");
        }
        self.log.push(e);
        if self.log.len() > LOG_MEMORY {
            self.log.remove(0);
        }
    }

    async fn cluster(&mut self) -> Option<Arc<KubeCluster>> {
        if self.cluster.is_none() {
            let token = self.token.clone()?;
            match make_power_client(&self.init.kubeconfig, &token).await {
                Ok(c) => {
                    self.cluster = Some(Arc::new(KubeCluster::new(c)));
                    self.k8s_error = None;
                }
                Err(e) => self.k8s_error = Some(format!("{e:#}")),
            }
        }
        self.cluster.clone()
    }

    fn hosts(&self) -> Vec<HostStatus> {
        host_statuses(
            &self.nodes,
            &self.init.power.extra_hosts,
            &self.clients_tx.borrow(),
        )
    }

    fn write_hosts_file(&self) {
        let f = HostsFile {
            hosts: self
                .hosts()
                .into_iter()
                .map(|h| Host { name: h.name, ip: h.ip })
                .collect(),
            final_wait_secs: self.init.power.final_wait_secs,
        };
        if let Err(e) = f.save(&self.dir) {
            tracing::warn!("power hosts file: {e:#}");
        }
    }

    async fn refresh_cluster(&mut self) {
        let Some(c) = self.cluster().await else {
            self.write_hosts_file();
            return;
        };
        use k8s_power::Cluster;
        match c.snapshot().await {
            Ok(snap) => {
                self.nodes = snap.nodes.clone();
                self.plan = Some(plan(&snap, &self.init.power.rules()).preview());
                self.k8s_error = None;
            }
            Err(e) => self.k8s_error = Some(format!("{e:#}")),
        }
        if let Ok(checks) = c.can_i(CHECKS).await {
            self.service_account = Some(
                checks
                    .into_iter()
                    .map(|(c, ok)| {
                        let g = if c.group.is_empty() { "core" } else { c.group };
                        (format!("{} {g}/{}", c.verb, c.resource), ok)
                    })
                    .collect(),
            );
        }
        self.write_hosts_file();
    }

    async fn read_ups(&mut self) -> Result<(UpsReading, Vec<String>)> {
        if self.nut.is_none() {
            let n = &self.init.power.nut;
            self.nut = Some(NutClient::connect(&n.host, n.port).await?);
        }
        let ups = self.init.power.nut.ups.clone();
        let nut = self.nut.as_mut().expect("connected above");
        let vars = nut.vars(&ups).await?;
        let clients = nut.clients(&ups).await?;
        Ok((UpsReading::from_vars(&vars), clients))
    }

    async fn poll_nut(&mut self, now: f64) -> Vec<Action> {
        match self.read_ups().await {
            Ok((r, clients)) => {
                self.nut_error = None;
                self.clients_tx.send_replace(clients);
                self.track_outage(now, &r);
                self.machine.step(now, Input::Ups(r))
            }
            Err(e) => {
                self.nut = None;
                let msg = format!("{e:#}");
                if self.nut_error.as_deref() != Some(msg.as_str()) {
                    tracing::warn!("power: upsd: {msg}");
                }
                self.nut_error = Some(msg);
                Vec::new()
            }
        }
    }

    fn track_outage(&mut self, now: f64, r: &UpsReading) {
        match (&mut self.outage, r.on_battery) {
            (None, true) => {
                self.outage = Some(Outage {
                    t0: now,
                    start_pct: r.charge_pct.unwrap_or(0.0),
                    load_sum: r.load_w(),
                    samples: 1,
                })
            }
            (Some(o), true) => {
                o.load_sum += r.load_w();
                o.samples += 1;
            }
            (Some(_), false) => self.close_outage(now, r.charge_pct),
            (None, false) => {}
        }
    }

    fn close_outage(&mut self, now: f64, end_pct: Option<f32>) {
        let Some(o) = self.outage.take() else { return };
        let (Some(end), true) = (end_pct, o.start_pct > 0.0) else { return };
        let avg = o.load_sum / o.samples.max(1) as f32;
        if let Some(d) = discharge(o.start_pct, end, now - o.t0, avg) {
            self.note(
                "discharge",
                format!("{:.1} %/min at {avg:.0} W", d.pct_per_min),
                None,
                Some(d),
            );
        }
    }

    fn command(&mut self, now: f64, c: Command) -> Vec<Action> {
        match c {
            Command::Reload => {
                self.reload();
                Vec::new()
            }
            Command::Manual(m, reply) => match self.machine.allowed(m) {
                Err(e) => {
                    let _ = reply.send(Err(e.to_string()));
                    Vec::new()
                }
                Ok(()) => {
                    let _ = reply.send(Ok(()));
                    if matches!(m, Manual::Restore | Manual::Cancel | Manual::AppStopTest) {
                        self.restore_pressed = true;
                    }
                    self.machine.step(now, Input::Manual(m))
                }
            },
        }
    }

    fn step_finished(&mut self, now: f64, r: Result<(), String>) -> Vec<Action> {
        let measuring = matches!(
            self.machine.state(),
            State::WaitingVolumes { kind: RunKind::Real | RunKind::AppStopTest, .. }
        );
        if measuring && r.is_ok() && !self.timed_out {
            if let Some(t) = self.stop_started.take() {
                let secs = (now - t).round() as u32;
                self.note("app_stop", format!("apps stopped in {secs} s"), Some(secs), None);
            }
        }
        self.machine.step(
            now,
            Input::StepDone {
                ok: r.is_ok(),
                error: r.err(),
            },
        )
    }

    fn spawn_step<F>(&self, step: &mut Option<JoinHandle<Result<(), String>>>, f: F)
    where
        F: std::future::Future<Output = Result<(), String>> + Send + 'static,
    {
        if let Some(old) = step.take() {
            old.abort();
        }
        *step = Some(tokio::spawn(f));
    }

    fn step_log(&self) -> impl Fn(String) + Send + Sync + 'static {
        let dir = self.dir.clone();
        move |text: String| {
            tracing::info!("power: {text}");
            let _ = append_log(
                &dir,
                &LogEntry {
                    unix: unix_now(),
                    kind: "step".into(),
                    text,
                    secs: None,
                    discharge: None,
                },
            );
        }
    }

    async fn execute(&mut self, now: f64, a: Action, step: &mut Option<JoinHandle<Result<(), String>>>) {
        const NO_CLUSTER: &str =
            "no cluster access: paste the ServiceAccount token on the Power page";
        match a {
            Action::Log(text) => {
                let kind = log_kind(&text);
                self.note(kind, text, None, None);
            }
            Action::AbortStep => {
                if let Some(h) = step.take() {
                    h.abort();
                }
                self.timed_out = true;
            }
            Action::StopApps { dry } => {
                self.stop_started = Some(now);
                self.timed_out = false;
                let cluster = self.cluster().await;
                let rules = self.init.power.rules();
                let path = self.dir.join(RESTORE_FILE);
                let tx = self.progress_tx.clone();
                let log = self.step_log();
                self.spawn_step(step, async move {
                    let Some(c) = cluster else { return Err(NO_CLUSTER.to_string()) };
                    k8s_power::stop_apps(&*c, &rules, &path, dry, &tx, &log)
                        .await
                        .map_err(|e| format!("{e:#}"))
                });
            }
            Action::WaitVolumes { dry } => {
                let cluster = self.cluster().await;
                let keep = self.init.power.keep_namespaces.clone();
                let tx = self.progress_tx.clone();
                let log = self.step_log();
                self.spawn_step(step, async move {
                    let Some(c) = cluster else { return Err(NO_CLUSTER.to_string()) };
                    k8s_power::wait_volumes(&*c, &keep, dry, &tx, &log)
                        .await
                        .map_err(|e| format!("{e:#}"))
                });
            }
            Action::Restore => {
                let pressed = std::mem::take(&mut self.restore_pressed);
                if !self.init.power.restore.auto && !pressed {
                    self.spawn_step(step, async {
                        Err("waiting for Restore on the Power page (restore.auto is off)".to_string())
                    });
                    return;
                }
                let cluster = self.cluster().await;
                let path = self.dir.join(RESTORE_FILE);
                let timeout = Duration::from_secs(self.init.power.restore.timeout_secs as u64);
                let extra: Vec<String> =
                    self.init.power.extra_hosts.iter().map(|h| h.ip.clone()).collect();
                let clients = self.clients_tx.subscribe();
                let tx = self.progress_tx.clone();
                let log = self.step_log();
                self.spawn_step(step, async move {
                    let Some(c) = cluster else { return Err(NO_CLUSTER.to_string()) };
                    let ready = move || {
                        let now = clients.borrow();
                        extra.iter().all(|ip| now.contains(ip))
                    };
                    k8s_power::restore(&*c, &path, timeout, &ready, &tx, &log)
                        .await
                        .map_err(|e| format!("{e:#}"))
                });
            }
            Action::Fsd { dry: true } => {}
            Action::Fsd { dry: false } => {
                self.write_hosts_file();
                let charge = self.machine.ups().and_then(|u| u.charge_pct);
                self.close_outage(now, charge);
                self.send_fsd().await;
            }
        }
    }

    async fn send_fsd(&mut self) {
        let Some(s) = self.secrets.clone() else {
            self.note(
                "note",
                "cannot send FSD: run nut-setup from the Power page (NUT's low-battery failsafe still works)".into(),
                None,
                None,
            );
            return;
        };
        let n = self.init.power.nut.clone();
        let mut last = String::new();
        for attempt in 1..=3 {
            let r = async {
                let mut c = NutClient::connect(&n.host, n.port).await?;
                c.fsd(&n.ups, NUT_USER, &s.rackscreen_password).await
            }
            .await;
            match r {
                Ok(()) => {
                    self.note("note", "FSD set on upsd".into(), None, None);
                    return;
                }
                Err(e) => last = format!("attempt {attempt}: {e:#}"),
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        self.note("note", format!("FSD failed: {last}"), None, None);
    }

    fn status(&mut self, now: f64) -> PowerStatus {
        self.version += 1;
        let m = measured(&self.log);
        let ups = self.machine.ups().cloned();
        let failsafe = self.init.power.failsafe.runtime_secs;
        let recs = ups.as_ref().map(|u| recommend(&m, u, failsafe));
        let hosts = self.hosts();
        let missing: Vec<String> = hosts
            .iter()
            .filter(|h| !h.connected)
            .map(|h| h.name.clone())
            .collect();
        let warns = match (&recs, &ups) {
            (Some(r), Some(u)) => warnings(r, u, failsafe, &missing),
            _ => Vec::new(),
        };
        let p = *self.progress_tx.borrow();
        let progress = Progress {
            apps_stopped: p.apps_stopped,
            apps_total: p.apps_total,
            volumes_left: p.volumes_left,
            hosts_up: hosts.iter().filter(|h| h.connected).count() as u32,
            hosts_expected: hosts.len() as u32,
        };
        let full = ups.as_ref().and_then(|u| full_runtime(&m, u));
        PowerStatus {
            running: true,
            mode: self.init.power.mode,
            nut_ok: self.nut.is_some(),
            nut_error: self.nut_error.clone(),
            view: self.machine.view(now, progress, full),
            ups,
            state: self.machine.state().clone(),
            hosts,
            recs,
            warnings: warns,
            measured: m,
            plan: self.plan.clone(),
            restore_pending: self.dir.join(RESTORE_FILE).exists(),
            setup: SetupStatus {
                nut_setup: self.secrets.is_some(),
                token: self.token.is_some(),
                service_account: self.service_account.clone(),
                k8s_error: self.k8s_error.clone(),
            },
            version: self.version,
        }
    }
}

async fn wait_step(step: &mut Option<JoinHandle<Result<(), String>>>) -> Result<(), String> {
    match step {
        Some(h) => match h.await {
            Ok(r) => r,
            Err(e) => Err(format!("step stopped: {e}")),
        },
        None => std::future::pending().await,
    }
}

async fn run(
    dir: PathBuf,
    mut cfg_rx: watch::Receiver<PowerInit>,
    mut cmd_rx: mpsc::UnboundedReceiver<Command>,
    status_tx: watch::Sender<PowerStatus>,
) {
    let t0 = Instant::now();
    let now = || t0.elapsed().as_secs_f64();
    let mut ctl = Ctl::new(dir.clone(), cfg_rx.borrow_and_update().clone());
    let mut step: Option<JoinHandle<Result<(), String>>> = None;
    let mut first = Vec::new();
    if dir.join(RESTORE_FILE).exists() {
        first = ctl.machine.step(now(), Input::PendingRestore);
    }
    for a in first {
        ctl.execute(now(), a, &mut step).await;
    }
    let mut nut_poll = tokio::time::interval(NUT_POLL);
    let mut tick = tokio::time::interval(TICK);
    let mut cluster_poll = tokio::time::interval(CLUSTER_POLL);
    for i in [&mut nut_poll, &mut tick, &mut cluster_poll] {
        i.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    }
    loop {
        let actions = tokio::select! {
            _ = nut_poll.tick() => ctl.poll_nut(now()).await,
            _ = tick.tick() => ctl.machine.step(now(), Input::Tick),
            _ = cluster_poll.tick() => {
                ctl.refresh_cluster().await;
                Vec::new()
            }
            Some(c) = cmd_rx.recv() => ctl.command(now(), c),
            Ok(()) = cfg_rx.changed() => {
                let i = cfg_rx.borrow_and_update().clone();
                ctl.set_init(i);
                Vec::new()
            }
            r = wait_step(&mut step) => {
                step = None;
                ctl.step_finished(now(), r)
            }
        };
        for a in actions {
            ctl.execute(now(), a, &mut step).await;
        }
        status_tx.send_replace(ctl.status(now()));
    }
}
```

Notes for the implementer:
- `NutCfg` needs `PartialEq` for `init.power.nut != self.init.power.nut` (it derives it in Task 6).
- `Ctl::status` takes `&mut self` only to bump `version`.
- `PowerView` must be `Serialize` (it is, Task 2), and `Recs`, `Warning`, `Measured`, `State`, `Mode` too (Tasks 1–2).
- If `select!` complains that `cfg_rx.changed()` returned `Err` (sender dropped), that branch is disabled by the `Ok(())` pattern; the loop keeps running on the other branches.

- [ ] **Step 4: Hub accessors**

In `crates/app/src/hub.rs`, add the field to `struct Hub`:

```rust
    /// The power controller (outlives the render loop like the night override).
    power: Mutex<Option<crate::power::PowerHandle>>,
```

initialise it with `power: Mutex::new(None),` in `Hub::new`, and add to `impl Hub`:

```rust
    pub fn set_power(&self, h: crate::power::PowerHandle) {
        *self.power.lock().unwrap() = Some(h);
    }

    /// The latest power status; `None` without a controller (`--sim`).
    pub fn power_status(&self) -> Option<crate::power::PowerStatus> {
        self.power
            .lock()
            .unwrap()
            .as_ref()
            .map(|h| h.status.borrow().clone())
    }

    /// False without a controller.
    pub fn power_send(&self, c: crate::power::Command) -> bool {
        self.power
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|h| h.cmd.send(c).is_ok())
    }

    /// Every (re)started monitor hands the controller the current `power:` block.
    pub fn power_config(&self, init: crate::power::PowerInit) {
        if let Some(h) = self.power.lock().unwrap().as_ref() {
            h.cfg.send_if_modified(|cur| {
                let changed = *cur != init;
                *cur = init.clone();
                changed
            });
        }
    }
```

- [ ] **Step 5: Wire start and config**

In `crates/app/src/run.rs`, at the start of `Monitor::start_with_hub` (after `let fps = …`):

```rust
        if let Some(h) = &hub {
            h.power_config(crate::power::PowerInit {
                power: cfg.power.clone(),
                kubeconfig: expand_home(&cfg.k8s.kubeconfig),
            });
        }
```

(`expand_home` is the helper `spawn_k8s_sources` already uses in this file.)

In `src/main.rs` `fn run`, right after the `let hub = Arc::new(Hub::new(…));` statement:

```rust
    let fake = args.sim || matches!(args.source, Some(SourceArg::Fake));
    if !fake {
        let init = rackscreen_app::power::PowerInit {
            power: cfg.power.clone(),
            kubeconfig: rackscreen_app::run::expand_home(&cfg.k8s.kubeconfig),
        };
        if let Err(e) = rackscreen_app::power::start(
            hub.clone(),
            init,
            std::path::PathBuf::from(rackscreen_app::power_files::STATE_DIR),
        ) {
            tracing::error!("power controller not started: {e:#}");
        }
    }
```

If `expand_home` is private in `run.rs`, make it `pub`. If `SourceArg` is not `PartialEq`, `matches!` above still works.

- [ ] **Step 6: Run, check, commit**

Run: `cargo test -p rackscreen-app power::tests && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
Expected: the 6 controller tests pass (the two loop tests take ~2–6 s each); everything else green.

```bash
git add crates/app/src/power.rs crates/app/src/lib.rs crates/app/src/hub.rs crates/app/src/run.rs src/main.rs
git commit -m "feat: power controller thread

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 9: Outage panels, takeover and the NUT-fed `ups` role

**Files:**
- Create: `crates/core/src/p2/roles/outage.rs`
- Modify: `crates/core/src/p2/roles/mod.rs` (add `pub mod outage;`)
- Modify: `crates/core/src/event.rs` (two variants)
- Modify: `crates/core/src/model.rs` (fields, `apply` arms, accessors)
- Modify: `crates/core/src/scene_model.rs` (takeover in `frame`, `ups` data rule)
- Modify: `crates/app/src/hub.rs` (`power_version`)
- Modify: `crates/app/src/runloop.rs` (feed the model, night handling)
- Modify: `crates/sources/src/fake.rs` (key `x` cycles a demo outage)
- Modify: `crates/render/tests/golden.rs` (goldens)

**Interfaces:**
- Consumes: `PowerView`, `Stage`, `Progress`, `Trigger`, `UpsReading` (Tasks 1–2); `Hub::power_status` (Task 8).
- Produces:
  - `rackscreen_core::p2::roles::outage::outage_screen(v: &PowerView, position: u32) -> P2Screen` (position 0 runtime, 1 next trigger, 2 progress, 3 load; `position % 4`).
  - `Event::PowerView(Option<PowerView>)`, `Event::UpsNut(UpsReading)`.
  - `Model::{power_view, power_takeover, set_power_dim, ups_from_nut}`.
  - `Hub::power_version() -> Option<u64>`.

Panel copy (pill colour in brackets; `DRY RUN · ` prefixes every pill when `v.dry`):

| Stage | 0 Runtime (`ms-battery_charging_full`) | 1 Next (`ms-timer`) | 2 Progress (`ms-deployed_code`) | 3 Load (`ms-bolt`) |
|---|---|---|---|---|
| OnBattery | hero minutes left, unit `min`, ring runtime/full [WARN], pill `On battery` | hero `m:ss` to next trigger (or `—`), pill `Shutdown · <rule>` [WARN], ring fills as time runs out over 10 min | hero `up/expected`, unit `protected`, pill `Hosts ready` [OK, WARN when up < expected] | hero watts, unit `W`, ring load %, card charge + hosts |
| StoppingApps | same, ring [CRIT] | hero `Now`, pill `Shutting down` [CRIT] | hero `stopped/total`, unit `apps`, ring stopped/total, pill `Stopping apps` [WARN] | same |
| WaitingVolumes | same [CRIT] | same | hero volumes left, unit `volumes`, pill `Detaching volumes` [WARN] | same |
| Fsd | same [CRIT] | same | hero `off/expected` (off = expected − up), unit `off`, pill `Hosts powering off` [CRIT] | same |
| PowerBack | hero charge %, unit `%`, ring [OK], pill `Power back` [OK] | hero `OK`, pill `Power back` [OK] | hosts as OnBattery, pill `Power back` [OK] | same, pill `Power back` [OK] |
| Restoring | — (not taken over) | — | hero `restored/total`, unit `apps`, pill `Restoring apps` [BLUE] | — |

Rule names in the pill: `runtime`, `on battery`, `charge`, `manual`.

- [ ] **Step 1: Failing tests for `outage_screen`**

Create `crates/core/src/p2/roles/outage.rs` with the doc line `//! The four outage views that take over the panels on battery (spec section 7).` and:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::power::machine::Progress;
    use crate::power::UpsReading;

    fn view(stage: Stage, dry: bool) -> PowerView {
        PowerView {
            stage,
            takeover: true,
            dry,
            ups: UpsReading {
                on_battery: true,
                charge_pct: Some(36.0),
                runtime_secs: Some(522),
                load_pct: 7.0,
                nominal_w: 900.0,
                offdelay_secs: 20,
                ..UpsReading::default()
            },
            next: Some((Trigger::RuntimeLeft, 252)),
            trigger: Some(Trigger::RuntimeLeft),
            progress: Progress {
                apps_stopped: 14,
                apps_total: 22,
                volumes_left: 3,
                hosts_up: 6,
                hosts_expected: 8,
            },
            full_runtime_secs: Some(1450),
        }
    }

    fn pill(s: &P2Screen) -> String {
        s.pill.as_ref().map(|p| p.0.clone()).unwrap_or_default()
    }

    #[test]
    fn on_battery_views() {
        let v = view(Stage::OnBattery, false);
        let s = outage_screen(&v, 0);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("8", Some("min")));
        assert_eq!(s.icon, "ms-battery_charging_full");
        assert_eq!(pill(&s), "On battery");
        let s = outage_screen(&v, 1);
        assert_eq!(s.hero, "4:12");
        assert_eq!(pill(&s), "Shutdown · runtime");
        let s = outage_screen(&v, 2);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("6/8", Some("protected")));
        let s = outage_screen(&v, 3);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("63", Some("W")));
        // positions wrap
        assert_eq!(outage_screen(&v, 4).hero, "8");
    }

    #[test]
    fn run_views_and_dry_pill() {
        let s = outage_screen(&view(Stage::StoppingApps, true), 2);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("14/22", Some("apps")));
        assert_eq!(pill(&s), "DRY RUN · Stopping apps");
        let s = outage_screen(&view(Stage::WaitingVolumes, false), 2);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("3", Some("volumes")));
        let s = outage_screen(&view(Stage::Fsd, false), 2);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("2/8", Some("off")));
        let s = outage_screen(&view(Stage::Fsd, false), 1);
        assert_eq!((s.hero.as_str(), pill(&s).as_str()), ("Now", "Shutting down"));
        let s = outage_screen(&view(Stage::PowerBack, false), 0);
        assert_eq!((s.hero.as_str(), pill(&s).as_str()), ("36", "Power back"));
        let s = outage_screen(&view(Stage::Restoring, false), 2);
        assert_eq!((s.hero.as_str(), pill(&s).as_str()), ("14/22", "Restoring apps"));
    }

    #[test]
    fn unknown_numbers_show_a_dash() {
        let mut v = view(Stage::OnBattery, false);
        v.ups.runtime_secs = None;
        v.next = None;
        assert_eq!(outage_screen(&v, 0).hero, "—");
        assert_eq!(outage_screen(&v, 1).hero, "—");
    }
}
```

Run: `cargo test -p rackscreen-core outage::` → compile errors (after adding `pub mod outage;` to `crates/core/src/p2/roles/mod.rs`).

- [ ] **Step 2: Implement `outage_screen`**

Insert above the tests:

```rust
use crate::p2::chart::Card;
use crate::p2::ring::RingSpec;
use crate::p2::screen::P2Screen;
use crate::power::machine::{PowerView, Stage};
use crate::power::Trigger;
use crate::theme::p2::{BLUE, CRIT, OK, TEXT, TEXT2, WARN};
use crate::theme::Color;

fn rule(t: Trigger) -> &'static str {
    match t {
        Trigger::RuntimeLeft => "runtime",
        Trigger::OnBattery => "on battery",
        Trigger::Charge => "charge",
        Trigger::Manual => "manual",
    }
}

fn mmss(secs: u32) -> String {
    format!("{}:{:02}", secs / 60, secs % 60)
}

fn running(stage: Stage) -> bool {
    matches!(stage, Stage::StoppingApps | Stage::WaitingVolumes | Stage::Fsd)
}

fn pill(v: &PowerView, text: &str, color: Color) -> Option<(String, Color)> {
    let t = if v.dry { format!("DRY RUN · {text}") } else { text.to_string() };
    Some((t, color))
}

pub fn outage_screen(v: &PowerView, position: u32) -> P2Screen {
    let p = &v.progress;
    let back = v.stage == Stage::PowerBack;
    let tone = if back { OK } else if running(v.stage) { CRIT } else { WARN };
    let mut s = match position % 4 {
        0 => {
            let mut s = if back {
                let mut s = P2Screen::new(
                    "RUNTIME",
                    v.ups.charge_pct.map(|c| format!("{c:.0}")).unwrap_or("—".into()),
                );
                s.unit = Some("%".into());
                s.ring = RingSpec::fill(v.ups.charge_pct.unwrap_or(0.0) / 100.0, OK);
                s
            } else {
                let mut s = P2Screen::new(
                    "RUNTIME",
                    v.ups.runtime_secs.map(|r| (r / 60).to_string()).unwrap_or("—".into()),
                );
                s.unit = Some("min".into());
                let frac = match (v.ups.runtime_secs, v.full_runtime_secs) {
                    (Some(r), Some(f)) if f > 0 => r as f32 / f as f32,
                    _ => 0.0,
                };
                s.ring = RingSpec::fill(frac.clamp(0.0, 1.0), tone);
                s
            };
            s.icon = "ms-battery_charging_full";
            s.pill = pill(v, if back { "Power back" } else { "On battery" }, tone);
            s
        }
        1 => {
            let mut s = if back {
                let mut s = P2Screen::new("NEXT", "OK");
                s.pill = pill(v, "Power back", OK);
                s
            } else if running(v.stage) {
                let mut s = P2Screen::new("NEXT", "Now");
                s.pill = pill(v, "Shutting down", CRIT);
                s.ring = RingSpec::fill(1.0, CRIT);
                s
            } else {
                let mut s = P2Screen::new(
                    "NEXT",
                    v.next.map(|(_, secs)| mmss(secs)).unwrap_or("—".into()),
                );
                let name = v.next.map(|(t, _)| rule(t)).unwrap_or("off");
                s.pill = pill(v, &format!("Shutdown · {name}"), WARN);
                let left = v.next.map(|(_, secs)| secs).unwrap_or(600).min(600) as f32;
                s.ring = RingSpec::fill(1.0 - left / 600.0, WARN);
                s
            };
            s.icon = "ms-timer";
            s
        }
        2 => {
            let ratio = |a: u32, b: u32| if b == 0 { 0.0 } else { a as f32 / b as f32 };
            let mut s = match v.stage {
                Stage::StoppingApps => {
                    let mut s = P2Screen::new("APPS", format!("{}/{}", p.apps_stopped, p.apps_total));
                    s.unit = Some("apps".into());
                    s.ring = RingSpec::fill(ratio(p.apps_stopped, p.apps_total), WARN);
                    s.pill = pill(v, "Stopping apps", WARN);
                    s
                }
                Stage::WaitingVolumes => {
                    let mut s = P2Screen::new("VOLUMES", p.volumes_left.to_string());
                    s.unit = Some("volumes".into());
                    s.ring = RingSpec::fill(1.0, WARN);
                    s.pill = pill(v, "Detaching volumes", WARN);
                    s
                }
                Stage::Fsd => {
                    let off = p.hosts_expected.saturating_sub(p.hosts_up);
                    let mut s = P2Screen::new("HOSTS", format!("{off}/{}", p.hosts_expected));
                    s.unit = Some("off".into());
                    s.ring = RingSpec::fill(ratio(off, p.hosts_expected), CRIT);
                    s.pill = pill(v, "Hosts powering off", CRIT);
                    s
                }
                Stage::Restoring => {
                    let mut s = P2Screen::new("APPS", format!("{}/{}", p.apps_stopped, p.apps_total));
                    s.unit = Some("apps".into());
                    s.ring = RingSpec::fill(ratio(p.apps_stopped, p.apps_total), BLUE);
                    s.pill = pill(v, "Restoring apps", BLUE);
                    s
                }
                Stage::OnBattery | Stage::PowerBack => {
                    let mut s = P2Screen::new("HOSTS", format!("{}/{}", p.hosts_up, p.hosts_expected));
                    s.unit = Some("protected".into());
                    let all = p.hosts_up >= p.hosts_expected;
                    s.ring = RingSpec::fill(ratio(p.hosts_up, p.hosts_expected), if all { OK } else { WARN });
                    s.pill = if back {
                        pill(v, "Power back", OK)
                    } else {
                        pill(v, "Hosts ready", if all { OK } else { WARN })
                    };
                    s
                }
            };
            s.icon = "ms-deployed_code";
            s
        }
        _ => {
            let mut s = P2Screen::new("LOAD", format!("{:.0}", v.ups.load_w()));
            s.unit = Some("W".into());
            s.ring = RingSpec::fill((v.ups.load_pct / 100.0).clamp(0.0, 1.0), TEXT2);
            s.card = Some(Card::Stats(vec![
                (
                    v.ups.charge_pct.map(|c| format!("{c:.0}%")).unwrap_or("—".into()),
                    "charge".into(),
                    TEXT,
                ),
                (
                    format!("{}/{}", p.hosts_up, p.hosts_expected),
                    "hosts".into(),
                    TEXT,
                ),
            ]));
            s.pill = pill(v, if back { "Power back" } else { "On battery" }, if back { OK } else { WARN });
            s.icon = "ms-bolt";
            s
        }
    };
    s.hero_color = TEXT;
    s
}
```

Run: `cargo test -p rackscreen-core outage::` → 3 passed.

- [ ] **Step 3: Events and model**

`crates/core/src/event.rs`, add to `enum Event` (near `Ups`):

```rust
    /// The power controller's outage view; `None` ends a takeover.
    PowerView(Option<crate::power::machine::PowerView>),
    /// The UPS read straight from upsd (preferred over Prometheus).
    UpsNut(crate::power::UpsReading),
```

`crates/core/src/model.rs`:
- add fields to `struct Model`: `power: Option<crate::power::machine::PowerView>`, `power_dim: bool`, `ups_nut: bool`, initialised `None`, `false`, `false` in `Model::new`;
- add `apply` arms next to `Event::Ups { .. }`:

```rust
            Event::PowerView(v) => self.power = v,
            Event::UpsNut(r) => {
                self.ups = UpsState {
                    on_battery: r.on_battery,
                    low_battery: r.low_battery,
                    charge_pct: r.charge_pct.unwrap_or(0.0),
                    load_pct: r.load_pct,
                    runtime_secs: r.runtime_secs.unwrap_or(0),
                    have: true,
                };
                self.ups_nut = true;
            }
```

- and accessors next to `pub fn ups(&self)`:

```rust
    pub fn power_view(&self) -> Option<&crate::power::machine::PowerView> {
        self.power.as_ref()
    }

    /// All panels show the outage view.
    pub fn power_takeover(&self) -> bool {
        self.power.as_ref().is_some_and(|v| v.takeover)
    }

    /// Night: the outage view stays dim instead of the moon.
    pub fn set_power_dim(&mut self, dim: bool) {
        self.power_dim = dim;
    }

    pub(crate) fn power_dim(&self) -> bool {
        self.power_dim
    }

    /// The `ups` role is fed by upsd (no Prometheus needed).
    pub fn ups_from_nut(&self) -> bool {
        self.ups_nut
    }
```

While Prometheus is also up, its `Event::Ups` keeps arriving; with `ups_nut` set, ignore it so the two sources do not flicker: change the existing `Event::Ups { .. }` arm to start with `if self.ups_nut { return; }` — if the arm is inside a `match` that must fall through to shared code after it, wrap the body in `if !self.ups_nut { … }` instead.

Fix every other exhaustive `match` on `Event` the compiler reports (e.g. in `crates/sources/src/fake.rs` or logging) by adding the two variants to a "nothing to do" arm.

- [ ] **Step 4: Takeover in `frame` and the `ups` data rule**

`crates/core/src/scene_model.rs`:
- in `needs_data`, change the `Role::Ups` line to:

```rust
            Role::Ups => !((link.prom || self.ups_from_nut()) && self.ups().have),
```

- in `scene_for_role`, change `if self.link().prom && self.exporter_missing(role) {` to:

```rust
        if self.link().prom
            && self.exporter_missing(role)
            && !(role == Role::Ups && self.ups_from_nut())
        {
```

- in `frame`, right after `let role = state.current();`, add:

```rust
        if let Some(v) = self.power_view() {
            let pos = self.show_position(screen);
            if v.takeover || (v.stage == crate::power::machine::Stage::Restoring && pos == 2) {
                // keyed to the ups role so a takeover resets that panel's widget state once
                ui.for_role(Role::Ups);
                let mut s = compose(
                    &crate::p2::roles::outage::outage_screen(v, pos),
                    ui,
                    now,
                );
                if self.power_dim() {
                    s.fade = 0.4;
                }
                return s.into();
            }
        }
```

Add a scene-model test in the existing `#[cfg(test)] mod tests` of `scene_model.rs`:

```rust
    #[test]
    fn a_power_takeover_replaces_every_screen() {
        use crate::power::machine::{PowerView, Progress, Stage};
        let mut m = ready_model();
        let v = PowerView {
            stage: Stage::OnBattery,
            takeover: true,
            dry: false,
            ups: crate::power::UpsReading::default(),
            next: None,
            trigger: None,
            progress: Progress::default(),
            full_runtime_secs: None,
        };
        m.apply(Event::PowerView(Some(v.clone())), 0.0);
        let mut ui = ScreenUi::new();
        let s = m.scene(0, 1.0, &mut ui);
        let want = compose(
            &crate::p2::roles::outage::outage_screen(&v, m.show_position(0)),
            &mut ScreenUi::new(),
            1.0,
        );
        assert_eq!(s.items.len(), want.items.len());
        m.apply(Event::PowerView(None), 2.0);
        let after = m.scene(0, 3.0, &mut ScreenUi::new());
        assert_ne!(after.items.len(), 0);
    }
```

(`ready_model()` and `ScreenUi` already exist in that test module; import `compose` if the module does not already see it via `use super::*`.)

- [ ] **Step 5: Hub version and render loop**

`crates/app/src/hub.rs`:

```rust
    /// Cheap check for the render loop: the status version without a clone.
    pub fn power_version(&self) -> Option<u64> {
        self.power
            .lock()
            .unwrap()
            .as_ref()
            .map(|h| h.status.borrow().version)
    }
```

`crates/app/src/runloop.rs`, in the main loop before the night computation (`let night = match model.night_override()`), with `let mut power_seen = 0u64;` declared next to the loop's other state:

```rust
            if let Some(hub) = &self.hub {
                if let Some(v) = hub.power_version() {
                    if v != power_seen {
                        power_seen = v;
                        if let Some(st) = hub.power_status() {
                            model.apply(Event::PowerView(st.view), now);
                            if let Some(u) = st.ups {
                                model.apply(Event::UpsNut(u), now);
                            }
                        }
                    }
                }
            }
```

and change the night computation to:

```rust
            let raw_night = match model.night_override() {
                Some(v) => v,
                None => {
                    self.night.enabled
                        && is_night(minutes, self.night.start_min, self.night.end_min)
                }
            };
            // an outage wakes the panels, dimmed at night
            model.set_power_dim(raw_night && model.power_takeover());
            let night = raw_night && !model.power_takeover();
```

(Import `rackscreen_core::event::Event` in `runloop.rs` if it is not imported yet.)

- [ ] **Step 6: Fake source demo**

`crates/sources/src/fake.rs`:
- `FakeCmd::PowerDemo` variant; `'x' => FakeCmd::PowerDemo` in `from_key`;
- a `power_demo: u8` field in `FakeState` (initialised 0);
- the handler arm:

```rust
            FakeCmd::PowerDemo => {
                use rackscreen_core::power::machine::{PowerView, Progress, Stage};
                use rackscreen_core::power::{Trigger, UpsReading};
                self.power_demo = (self.power_demo + 1) % 6;
                let stage = match self.power_demo {
                    1 => Some(Stage::OnBattery),
                    2 => Some(Stage::StoppingApps),
                    3 => Some(Stage::WaitingVolumes),
                    4 => Some(Stage::Fsd),
                    5 => Some(Stage::PowerBack),
                    _ => None,
                };
                vec![Event::PowerView(stage.map(|stage| PowerView {
                    stage,
                    takeover: true,
                    dry: false,
                    ups: UpsReading {
                        on_battery: stage != Stage::PowerBack,
                        charge_pct: Some(64.0),
                        runtime_secs: Some(900),
                        load_pct: 7.0,
                        nominal_w: 900.0,
                        offdelay_secs: 20,
                        ..UpsReading::default()
                    },
                    next: Some((Trigger::RuntimeLeft, 540)),
                    trigger: (stage != Stage::OnBattery).then_some(Trigger::RuntimeLeft),
                    progress: Progress {
                        apps_stopped: 14,
                        apps_total: 22,
                        volumes_left: 3,
                        hosts_up: 6,
                        hosts_expected: 8,
                    },
                    full_runtime_secs: Some(1450),
                }))]
            }
```

Also add `x` to whatever help text lists the fake keys (search `"u UPS"` or the key list printed by `--sim`).

- [ ] **Step 7: Goldens**

In `crates/render/tests/golden.rs` add:

```rust
#[test]
fn outage_views() {
    use rackscreen_core::p2::roles::outage::outage_screen;
    use rackscreen_core::p2::screen::compose;
    use rackscreen_core::power::machine::{PowerView, Progress, Stage};
    use rackscreen_core::power::{Trigger, UpsReading};
    let base = PowerView {
        stage: Stage::OnBattery,
        takeover: true,
        dry: false,
        ups: UpsReading {
            on_battery: true,
            charge_pct: Some(64.0),
            runtime_secs: Some(900),
            load_pct: 7.0,
            nominal_w: 900.0,
            offdelay_secs: 20,
            ..UpsReading::default()
        },
        next: Some((Trigger::RuntimeLeft, 540)),
        trigger: None,
        progress: Progress { apps_stopped: 14, apps_total: 22, volumes_left: 3, hosts_up: 8, hosts_expected: 8 },
        full_runtime_secs: Some(1450),
    };
    let cases = [
        ("battery", Stage::OnBattery, false),
        ("battery_dry", Stage::OnBattery, true),
        ("stopping", Stage::StoppingApps, false),
        ("fsd", Stage::Fsd, false),
    ];
    for (name, stage, dry) in cases {
        let v = PowerView { stage, dry, ..base.clone() };
        for pos in 0..4u32 {
            let mut r = Renderer::new().unwrap();
            let mut px = new_pixmap();
            r.render(&compose(&outage_screen(&v, pos), &mut ScreenUi::new(), 1.0), &mut px);
            assert_eq!(pixel(&px, 4, 4), (0, 0, 0));
            check(&format!("p2_outage_{name}_{pos}"), &px);
        }
    }
}
```

Run: `cargo test -p rackscreen-render --test golden outage_views` (first run writes 16 PNGs under `crates/render/tests/goldens/`). Open four of them (`p2_outage_battery_0..3.png`) with the Read tool and check: text fits inside the circle, pills are not clipped, the `DRY RUN ·` pill fits on `battery_dry`. If a pill is too wide, shorten its copy in `outage.rs` (e.g. `DRY · ` instead of `DRY RUN · `), update the unit test, and regenerate with `UPDATE_GOLDENS=1`.

- [ ] **Step 8: Run, check, commit**

Run: `cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
Also try it by eye: `cargo run --features sim -- run --sim` and press `x` repeatedly (OnBattery → StoppingApps → WaitingVolumes → Fsd → PowerBack → normal). Check the exact `--features` name in `Cargo.toml` (`sim` feature on the root crate).

```bash
git add crates/core crates/app/src/hub.rs crates/app/src/runloop.rs crates/sources/src/fake.rs crates/render/tests
git commit -m "feat: outage panel takeover and NUT-fed ups role

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 10: Web API `/api/power*`

**Files:**
- Create: `crates/web/src/power.rs`
- Modify: `crates/web/src/lib.rs` (module + routes)
- Modify: `crates/web/src/state.rs` (`power_dir` field + builder)
- Modify: `crates/web/src/config_api.rs` (`masked` always includes `power`)
- Modify: `crates/web/tests/api.rs` (fixture power dir + tests)
- Modify: `docs/superpowers/specs/2026-11-30-ups-safe-shutdown-design.md` (section 6 rights: `patch` on deployments/statefulsets instead of the `/scale` subresources)

**Interfaces:**
- Consumes: `Hub::{power_status, power_send}`, `power::{Command, PowerStatus}`, `power_files::{STATE_DIR, TOKEN_FILE, NutSecrets, read_log, SECONDARY_USER}`, `Manual`.
- Produces (HTTP):
  - `GET /api/power` → `PowerStatus` JSON; 503 without a controller.
  - `GET /api/power/history?limit=N` → `{ "entries": [LogEntry…] }` newest first, `limit` default 300, max 2000.
  - `GET /api/power/setup` → `{ nut_setup, ups, lan_address, tailnet_address, user, password, upsmon_conf, fedora, debian, truenas, manifest }` (`password`, `upsmon_conf`, `fedora`, `debian`, `truenas` are `null` until `nut-setup` ran).
  - `POST /api/power/action` `{ action: "dry-run"|"app-stop-test"|"shutdown-now"|"cancel"|"restore", confirm?: string }` → `{ ok: true }`; 400 unknown action or missing `confirm: "shutdown"` for `shutdown-now`/`app-stop-test`; 409 refused by the state machine (message from `Machine::allowed`); 503 without a controller.
  - `POST /api/power/token` `{ token }` → writes `power-token` (0600), sends `Command::Reload`.
  - `POST /api/power/nut-setup` → runs `sudo -n /usr/local/bin/rackscreen nut-setup` (60 s timeout) → `{ ok, log: [lines] }`, then `Command::Reload`.
- `AppState::power_dir: PathBuf` (default `STATE_DIR`), `AppState::with_power_dir(self, PathBuf) -> AppState`.

- [ ] **Step 1: Failing API tests**

In `crates/web/tests/api.rs`, change `fixture` so the state gets a power dir inside the temp dir (append `.with_power_dir(dir.path().join("power"))` to the `AppState::with_update_file(…)` call, before `Arc::new`), then add:

```rust
#[tokio::test]
async fn power_without_a_controller_is_unavailable() {
    let f = fixture("");
    let (st, _, body) = send(&f.app, get("/api/power")).await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    let (st, _, _) = send(
        &f.app,
        post_json("POST", "/api/power/action", json!({ "action": "dry-run" }), true, None),
    )
    .await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn power_action_validation() {
    let f = fixture("");
    let (st, _, body) = send(
        &f.app,
        post_json("POST", "/api/power/action", json!({ "action": "explode" }), true, None),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "{body}");
    let (st, _, body) = send(
        &f.app,
        post_json("POST", "/api/power/action", json!({ "action": "shutdown-now" }), true, None),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().contains("shutdown"), "{body}");
}

#[tokio::test]
async fn power_history_and_setup_read_the_power_dir() {
    let f = fixture("");
    let dir = f._dir.path().join("power");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("power-log.jsonl"),
        "{\"unix\":1,\"kind\":\"outage_start\",\"text\":\"on battery\"}\n{\"unix\":2,\"kind\":\"outage_end\",\"text\":\"mains back\"}\n",
    )
    .unwrap();
    let (st, _, body) = send(&f.app, get("/api/power/history?limit=10")).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_eq!(body["entries"][0]["kind"], "outage_end", "newest first");

    let (_, _, body) = send(&f.app, get("/api/power/setup")).await;
    assert_eq!(body["nut_setup"], false);
    assert!(body["password"].is_null());
    assert!(body["manifest"].as_str().unwrap().contains("rackscreen-power"));

    std::fs::write(
        dir.join("nut.json"),
        r#"{"rackscreen_password":"a","secondary_password":"sec"}"#,
    )
    .unwrap();
    let (_, _, body) = send(&f.app, get("/api/power/setup")).await;
    assert_eq!(body["password"], "sec");
    assert!(body["upsmon_conf"].as_str().unwrap().contains("MONITOR apc@"), "{body}");
    assert!(body["fedora"].as_str().unwrap().contains("dnf install -y nut-client"));
    assert_eq!(body["truenas"]["port"], 3493);
}

#[tokio::test]
async fn power_token_is_written_private() {
    use std::os::unix::fs::PermissionsExt;
    let f = fixture("");
    let (st, _, body) = send(
        &f.app,
        post_json("POST", "/api/power/token", json!({ "token": " eyJ.abc.def \n" }), true, None),
    )
    .await;
    assert_eq!(st, StatusCode::OK, "{body}");
    let path = f._dir.path().join("power").join("power-token");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "eyJ.abc.def");
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    let (st, _, _) = send(
        &f.app,
        post_json("POST", "/api/power/token", json!({ "token": "a b" }), true, None),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn config_always_carries_the_power_block() {
    let f = fixture("");
    let (_, _, body) = send(&f.app, get("/api/config")).await;
    assert_eq!(body["config"]["power"]["mode"], "dry", "{body}");
}
```

Run: `cargo test -p rackscreen-web --test api power_` → compile errors (`with_power_dir`).

- [ ] **Step 2: `AppState::power_dir`**

In `crates/web/src/state.rs` add the field `pub power_dir: std::path::PathBuf,` to `AppState`, set it to `std::path::PathBuf::from(rackscreen_app::power_files::STATE_DIR)` in every constructor, and add:

```rust
    /// Tests point the power files at a temp dir.
    pub fn with_power_dir(mut self, dir: std::path::PathBuf) -> AppState {
        self.power_dir = dir;
        self
    }
```

- [ ] **Step 3: `masked` always includes `power`**

In `crates/web/src/config_api.rs` `masked`, after `let mut v = serde_json::to_value(cfg)…?;`:

```rust
    // a default `power:` block is skipped in the file; the UI still needs it
    if v.get("power").is_none() {
        v["power"] = serde_json::to_value(&cfg.power)
            .map_err(|e| ApiError::internal(e.to_string()))?;
    }
```

- [ ] **Step 4: Implement `power.rs`**

Create `crates/web/src/power.rs`:

```rust
//! `/api/power*`: the power controller's status, the power log, setup
//! snippets, the manual actions, the ServiceAccount token and nut-setup.

use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Query, State};
use axum::Json;
use rackscreen_app::config::Config;
use rackscreen_app::power::Command;
use rackscreen_app::power_files::{read_log, NutSecrets, SECONDARY_USER, TOKEN_FILE};
use rackscreen_core::power::machine::Manual;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{ApiError, ApiResult, AppState};

const BINARY: &str = "/usr/local/bin/rackscreen";
const NO_CONTROLLER: &str = "the power controller is not running (simulator or fake source)";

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
    Ok(Json(serde_json::to_value(s).map_err(|e| ApiError::internal(e.to_string()))?))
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
    let mut entries = read_log(&state.power_dir, limit).map_err(|e| ApiError::internal(format!("{e:#}")))?;
    entries.reverse();
    Ok(Json(json!({ "entries": entries })))
}

fn upsmon_lines(ups: &str, host: &str, password: &str) -> String {
    let host = if host.is_empty() { "<pi-address>" } else { host };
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
    let secrets = NutSecrets::load(&state.power_dir).map_err(|e| ApiError::internal(format!("{e:#}")))?;
    let p = &cfg.power;
    let pw = secrets.as_ref().map(|s| s.secondary_password.clone());
    let upsmon = pw.as_deref().map(|pw| upsmon_lines(&p.nut.ups, &p.lan_address, pw));
    Ok(Json(json!({
        "nut_setup": secrets.is_some(),
        "ups": p.nut.ups,
        "lan_address": p.lan_address,
        "tailnet_address": p.tailnet_address,
        "user": SECONDARY_USER,
        "password": pw,
        "upsmon_conf": upsmon,
        "fedora": upsmon.as_deref().map(|u| node_steps("sudo dnf install -y nut-client", "/etc/ups", u)),
        "debian": upsmon.as_deref().map(|u| node_steps("sudo apt install -y nut-client", "/etc/nut", u)),
        "truenas": pw.as_ref().map(|pw| json!({
            "identifier": p.nut.ups,
            "mode": "Secondary (Slave)",
            "remote_host": if p.tailnet_address.is_empty() { "<pi-tailscale-address>" } else { p.tailnet_address.as_str() },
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
        other => return Err(ApiError::bad_request(format!("unknown action {other}"))),
    };
    if matches!(m, Manual::ShutdownNow | Manual::AppStopTest) && b.confirm.trim() != "shutdown" {
        return Err(ApiError::bad_request("type shutdown to confirm"));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    if !state.hub.power_send(Command::Manual(m, tx)) {
        return Err(ApiError::unavailable(NO_CONTROLLER));
    }
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(Ok(()))) => Ok(Json(json!({ "ok": true }))),
        Ok(Ok(Err(why))) => Err(ApiError::conflict(why)),
        _ => Err(ApiError::unavailable("the power controller did not answer")),
    }
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

pub async fn token(
    State(state): State<Arc<AppState>>,
    Json(b): Json<TokenBody>,
) -> ApiResult<Value> {
    let t = b.token.trim();
    if t.is_empty() || t.len() > 8192 || t.chars().any(char::is_whitespace) {
        return Err(ApiError::bad_request("paste the ServiceAccount token (one line, no spaces)"));
    }
    std::fs::create_dir_all(&state.power_dir).map_err(|e| ApiError::internal(e.to_string()))?;
    let path = state.power_dir.join(TOKEN_FILE);
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(&path)
        .map_err(|e| ApiError::internal(format!("write {}: {e}", path.display())))?;
    f.write_all(t.as_bytes()).map_err(|e| ApiError::internal(e.to_string()))?;
    state.hub.power_send(Command::Reload);
    Ok(Json(json!({ "ok": true })))
}

pub async fn nut_setup(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
    let run = tokio::process::Command::new("sudo")
        .args(["-n", BINARY, "nut-setup"])
        .output();
    let out = tokio::time::timeout(Duration::from_secs(60), run)
        .await
        .map_err(|_| ApiError::unavailable("nut-setup took longer than 60 s"))?
        .map_err(|e| ApiError::internal(format!("cannot run sudo: {e}")))?;
    let mut log: Vec<String> = String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect();
    log.extend(String::from_utf8_lossy(&out.stderr).lines().map(String::from));
    let ok = out.status.success();
    if !ok && log.iter().any(|l| l.contains("a password is required")) {
        log.push("sudo refused: run `sudo rackscreen install` once on the Pi".into());
    }
    state.hub.power_send(Command::Reload);
    Ok(Json(json!({ "ok": ok, "log": log })))
}
```

In `crates/web/src/lib.rs` add `mod power;` with the other modules and the routes after the Tailscale ones:

```rust
        .route("/power", get(power::get_power))
        .route("/power/history", get(power::history))
        .route("/power/setup", get(power::setup))
        .route("/power/action", post(power::action))
        .route("/power/token", post(power::token))
        .route("/power/nut-setup", post(power::nut_setup))
```

`OpenOptionsExt::mode` only sets the mode when the file is created; an existing token file keeps 0600 because this endpoint is the only writer.

- [ ] **Step 5: Spec rights**

In the spec's section 6, change the rights sentence to: "Rights: get/list/patch on `deployments`, `statefulsets`, `cronjobs`, `nodes`; get/list on `pods`, `persistentvolumes`, `persistentvolumeclaims`, `volumes.longhorn.io`. (Scaling is a merge patch of `spec.replicas`, so no `/scale` subresource rights are needed.)"

- [ ] **Step 6: Run, check, commit**

Run: `cargo test -p rackscreen-web && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`
Expected: the 5 new API tests pass, all others green.

```bash
git add crates/web docs/superpowers/specs/2026-11-30-ups-safe-shutdown-design.md
git commit -m "feat: power API for the web UI

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 11: Power page in the web UI

**Files:**
- Modify: `web/src/lib/types.ts` (power types)
- Modify: `web/src/lib/api.ts` (power calls)
- Modify: `web/src/lib/queries.ts` (keys + hooks)
- Modify: `web/src/lib/settings.ts` (registry entries for every `power.*` field)
- Modify: `web/src/lib/nav.ts` (page entry), `web/src/App.tsx` (route)
- Create: `web/src/lib/power.ts` (labels and formatting)
- Create: `web/src/pages/power.tsx`
- Create: `web/src/mock/power.ts`; Modify: `web/src/mock/index.ts` (route it), `web/src/mock/data.ts` (`power` in the default config)

**Interfaces:**
- Consumes (HTTP, Task 10): `GET /api/power`, `GET /api/power/history`, `GET /api/power/setup`, `POST /api/power/action`, `POST /api/power/token`, `POST /api/power/nut-setup`; config fields `power.*` via the existing draft (`useDraft`, `useField`, `*Row` components).
- Produces: route `/power`, nav entry "Power" in group "RackScreen", icon `BatteryChargingIcon`.

Look and copy rules (from earlier sessions): T3-settings dark look like the other pages; no green status dots (colour the label instead: warn/destructive text for problems, muted text when fine); no gradients; short, plain labels.

- [ ] **Step 1: Types**

Append to `web/src/lib/types.ts`:

```ts
export type PowerMode = "off" | "dry" | "armed"
export type PowerTrigger = "runtime_left" | "on_battery" | "charge" | "manual"
export type PowerStage =
  | "on_battery"
  | "stopping_apps"
  | "waiting_volumes"
  | "fsd"
  | "power_back"
  | "restoring"
export type PowerRunKind = "real" | "dry" | "app_stop_test"

export interface UpsReading {
  on_battery: boolean
  low_battery: boolean
  fsd: boolean
  charging: boolean
  charge_pct: number | null
  runtime_secs: number | null
  load_pct: number
  input_v: number
  nominal_w: number
  offdelay_secs: number
}

export interface PowerProgress {
  apps_stopped: number
  apps_total: number
  volumes_left: number
  hosts_up: number
  hosts_expected: number
}

export interface PowerView {
  stage: PowerStage
  takeover: boolean
  dry: boolean
  ups: UpsReading
  next: [PowerTrigger, number] | null
  trigger: PowerTrigger | null
  progress: PowerProgress
  full_runtime_secs: number | null
}

export type PowerState =
  | { state: "idle" }
  | { state: "on_battery"; since: number }
  | { state: "stopping_apps" | "waiting_volumes"; kind: PowerRunKind; trigger: PowerTrigger; started: number }
  | { state: "fsd"; kind: PowerRunKind; trigger: PowerTrigger; at: number }
  | { state: "restoring"; started: number }
  | { state: "restore_failed"; error: string }

export interface PowerRecs {
  shutdown_needs_secs: number
  runtime_left_secs: number
  on_battery_secs: number
  charge_pct: number
  failsafe_runtime_secs: number
  full_runtime_secs: number | null
}

export type PowerWarning =
  | { kind: "not_enough_runtime"; needs_secs: number; have_secs: number }
  | { kind: "charging"; pct: number }
  | { kind: "hosts_missing"; names: string[] }
  | { kind: "failsafe_short"; failsafe_secs: number; needs_secs: number }

export interface PowerHost {
  name: string
  ip: string
  connected: boolean
  node: boolean
}

export interface PowerStatus {
  running: boolean
  mode: PowerMode
  nut_ok: boolean
  nut_error: string | null
  ups: UpsReading | null
  state: PowerState
  view: PowerView | null
  hosts: PowerHost[]
  recs: PowerRecs | null
  warnings: PowerWarning[]
  measured: {
    app_stop_secs: number | null
    hosts_off_secs: number | null
    discharge: { load_w: number; pct_per_min: number }[]
  }
  plan: [string[], string[], string[]] | null
  restore_pending: boolean
  setup: {
    nut_setup: boolean
    token: boolean
    service_account: [string, boolean][] | null
    k8s_error: string | null
  }
  version: number
}

export interface PowerLogEntry {
  unix: number
  kind: string
  text: string
  secs?: number
  discharge?: { load_w: number; pct_per_min: number }
}

export interface PowerSetup {
  nut_setup: boolean
  ups: string
  lan_address: string
  tailnet_address: string
  user: string
  password: string | null
  upsmon_conf: string | null
  fedora: string | null
  debian: string | null
  truenas: {
    identifier: string
    mode: string
    remote_host: string
    port: number
    user: string
    password: string
    shutdown_mode: string
  } | null
  manifest: string
}

export type PowerAction = "dry-run" | "app-stop-test" | "shutdown-now" | "cancel" | "restore"
```

- [ ] **Step 2: API, queries, helpers**

`web/src/lib/api.ts`, inside `export const api = { … }` (import the new types at the top):

```ts
  power: () => get<PowerStatus>("/power"),
  powerHistory: (limit = 300) => get<{ entries: PowerLogEntry[] }>(`/power/history?limit=${limit}`),
  powerSetup: () => get<PowerSetup>("/power/setup"),
  powerAction: (action: PowerAction, confirm = "") =>
    post<{ ok: true }>("/power/action", { action, confirm }),
  powerToken: (token: string) => post<{ ok: true }>("/power/token", { token }),
  nutSetup: () => post<{ ok: boolean; log: string[] }>("/power/nut-setup"),
```

`web/src/lib/queries.ts`: add to `keys`:

```ts
  power: ["power"] as const,
  powerHistory: ["power", "history"] as const,
  powerSetup: ["power", "setup"] as const,
```

and hooks:

```ts
export const usePower = () =>
  useQuery({ queryKey: keys.power, queryFn: api.power, refetchInterval: 2000, retry: false })
export const usePowerHistory = () =>
  useQuery({ queryKey: keys.powerHistory, queryFn: () => api.powerHistory(300), refetchInterval: 10_000 })
export const usePowerSetup = () => useQuery({ queryKey: keys.powerSetup, queryFn: api.powerSetup })
```

Create `web/src/lib/power.ts`:

```ts
import type { PowerState, PowerTrigger, PowerWarning } from "@/lib/types"

export function fmtSecs(s: number | null | undefined): string {
  if (s === null || s === undefined) return "—"
  const m = Math.floor(s / 60)
  if (m >= 60) return `${Math.floor(m / 60)} h ${m % 60} min`
  if (m >= 1) return `${m} min${s % 60 ? ` ${s % 60} s` : ""}`
  return `${s} s`
}

export const triggerLabel: Record<PowerTrigger, string> = {
  runtime_left: "runtime left",
  on_battery: "time on battery",
  charge: "charge",
  manual: "manual",
}

export function stateLabel(s: PowerState): string {
  switch (s.state) {
    case "idle":
      return "On mains"
    case "on_battery":
      return "On battery"
    case "stopping_apps":
      return s.kind === "dry" ? "Dry run: stopping apps" : "Stopping apps"
    case "waiting_volumes":
      return s.kind === "dry" ? "Dry run: waiting for volumes" : "Waiting for volumes to detach"
    case "fsd":
      return s.kind === "dry" ? "Dry run: would have sent FSD" : "FSD sent, machines powering off"
    case "restoring":
      return "Restoring apps"
    case "restore_failed":
      return `Restore failed: ${s.error}`
  }
}

export function warningText(w: PowerWarning): string {
  switch (w.kind) {
    case "not_enough_runtime":
      return `Shutdown needs about ${fmtSecs(w.needs_secs)}, the UPS has only ${fmtSecs(w.have_secs)} now.`
    case "charging":
      return `Battery at ${Math.round(w.pct)} %, still charging.`
    case "hosts_missing":
      return `Not protected: ${w.names.join(", ")} (no upsmon connected).`
    case "failsafe_short":
      return `The low-battery failsafe (${fmtSecs(w.failsafe_secs)}) is shorter than the machines need (${fmtSecs(w.needs_secs)}).`
  }
}

export const canCancel = (s: PowerState) => s.state === "stopping_apps" || s.state === "waiting_volumes"
export const isIdle = (s: PowerState) => s.state === "idle" || s.state === "on_battery"
```

- [ ] **Step 3: Settings registry, nav, route**

`web/src/lib/settings.ts`: add `const P = "/power"` next to the other page constants, and these entries to the registry object (same shape as the GitHub ones):

```ts
  "power.mode": { title: "Mode", description: "Off does nothing; Dry runs every step without acting; Armed shuts down for real.", page: P, section: "Triggers", def: "dry" },
  "power.triggers.runtime_left.enabled": { title: "Runtime left", description: "Shut down when the UPS estimates less runtime than this.", page: P, section: "Triggers", def: true },
  "power.triggers.runtime_left.secs": { title: "Runtime left below", description: "Seconds of UPS runtime.", page: P, section: "Triggers", def: 360 },
  "power.triggers.on_battery.enabled": { title: "Time on battery", description: "Shut down after the outage has lasted this long.", page: P, section: "Triggers", def: true },
  "power.triggers.on_battery.secs": { title: "On battery for", description: "Seconds since mains failed.", page: P, section: "Triggers", def: 600 },
  "power.triggers.charge.enabled": { title: "Battery charge", description: "Shut down when the charge drops below this.", page: P, section: "Triggers", def: false },
  "power.triggers.charge.pct": { title: "Charge below", description: "Percent.", page: P, section: "Triggers", def: 50 },
  "power.failsafe.charge_pct": { title: "Failsafe charge", description: "NUT's own low-battery level: every machine shuts down here even if RackScreen is down.", page: P, section: "Failsafe", def: 10 },
  "power.failsafe.runtime_secs": { title: "Failsafe runtime", description: "NUT's own low-battery runtime in seconds.", page: P, section: "Failsafe", def: 180 },
  "power.ups_offdelay_secs": { title: "UPS off-delay", description: "Seconds the UPS waits before cutting its output.", page: P, section: "Failsafe", def: 20 },
  "power.takeover_delay_secs": { title: "Panel takeover after", description: "Seconds on battery before the panels show the outage view.", page: P, section: "Shutdown", def: 5 },
  "power.app_stop_timeout_secs": { title: "App stop timeout", description: "Go on to the power-off after this many seconds.", page: P, section: "Shutdown", def: 180 },
  "power.volume_detach_timeout_secs": { title: "Volume detach timeout", description: "Seconds to wait for Longhorn volumes to detach.", page: P, section: "Shutdown", def: 120 },
  "power.final_wait_secs": { title: "Wait for machines", description: "The Pi waits this long for the other machines to go dark before it powers off.", page: P, section: "Shutdown", def: 180 },
  "power.restore.auto": { title: "Restore automatically", description: "Put the apps back once every node is ready after power returns.", page: P, section: "Shutdown", def: true },
  "power.restore.timeout_secs": { title: "Restore wait", description: "Restore anyway after this many seconds if a machine is still missing.", page: P, section: "Shutdown", def: 900 },
  "power.keep_namespaces": { title: "Keep running", description: "Namespaces that are never stopped.", page: P, section: "Stop order", def: ["kube-system", "longhorn-system", "tailscale", "kured", "external-secrets", "pihole"] },
  "power.order.first": { title: "Stop first", description: "ns/* or ns/Deployment/name. Apps on the NAS go first on their own.", page: P, section: "Stop order", def: [] },
  "power.order.last": { title: "Stop last", description: "ns/* or ns/Deployment/name.", page: P, section: "Stop order", def: [] },
  "power.exclude": { title: "Never stop", description: "Single workloads to leave alone.", page: P, section: "Stop order", def: [] },
  "power.lan_address": { title: "Pi address (LAN)", description: "What the k3s nodes use to reach this Pi's NUT server.", page: P, section: "Setup", def: "" },
  "power.tailnet_address": { title: "Pi address (Tailscale)", description: "What TrueNAS uses to reach this Pi's NUT server.", page: P, section: "Setup", def: "" },
```

If the registry's TypeScript type rejects array or string `def` values, look at how an existing tag or text field (e.g. `github.ci_repos`) is declared and copy that.

`web/src/lib/nav.ts`: import `BatteryChargingIcon` from `lucide-react` and add after the Display page:

```ts
  {
    path: "/power",
    title: "Power",
    group: "RackScreen",
    icon: BatteryChargingIcon,
    keywords: "ups nut battery shutdown outage fsd truenas",
  },
```

`web/src/App.tsx`: add `{ path: "power", element: lazy(() => import("@/pages/power")) },` after the `display` route.

- [ ] **Step 4: The page**

Create `web/src/pages/power.tsx`:

```tsx
import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"

import { CopyButton } from "@/components/copy-button"
import { PageBody, PageIntro } from "@/components/page"
import {
  NumberRow,
  RowSkeleton,
  Section,
  SelectRow,
  SettingsCard,
  SwitchRow,
  TagsRow,
  TextRow,
} from "@/components/settings"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { api, errorMessage } from "@/lib/api"
import { useDraft, useField } from "@/lib/draft"
import { canCancel, fmtSecs, isIdle, stateLabel, triggerLabel, warningText } from "@/lib/power"
import { keys, usePower, usePowerHistory, usePowerSetup } from "@/lib/queries"
import type { PowerAction, PowerHost, PowerStatus } from "@/lib/types"

const PATTERN = /^[a-z0-9-]+\/(\*|(Deployment|StatefulSet)\/[A-Za-z0-9._-]+)$/
const validPattern = (v: string) =>
  PATTERN.test(v) ? null : "Use ns/*, ns/Deployment/name or ns/StatefulSet/name."

export default function Power() {
  const { ready } = useDraft()
  const status = usePower()
  return (
    <PageBody>
      <PageIntro title="Power">
        When mains fails for longer than the UPS can carry, RackScreen stops the cluster's apps,
        then NUT powers every machine off and the UPS switches them back on when power returns.
      </PageIntro>
      {status.isError ? (
        <p className="text-sm text-muted-foreground">{errorMessage(status.error)}</p>
      ) : null}
      {status.data ? <StatusCard s={status.data} /> : <RowSkeleton count={3} />}
      {status.data ? <Actions s={status.data} /> : null}
      {status.data ? <Checklist s={status.data} /> : null}
      {ready ? <Settings s={status.data ?? null} /> : <RowSkeleton count={6} />}
      {status.data ? <StopOrder s={status.data} /> : null}
      <History />
    </PageBody>
  )
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      <span className="text-[15px] font-medium tabular-nums text-foreground">{value}</span>
    </div>
  )
}

function StatusCard({ s }: { s: PowerStatus }) {
  const u = s.ups
  const connected = s.hosts.filter((h) => h.connected).length
  return (
    <Section title="Status">
      <SettingsCard>
        <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          <Stat label="State" value={stateLabel(s.state)} />
          <Stat label="Mode" value={s.mode === "armed" ? "Armed" : s.mode === "dry" ? "Dry run" : "Off"} />
          <Stat label="Charge" value={u?.charge_pct != null ? `${Math.round(u.charge_pct)} %` : "—"} />
          <Stat label="Runtime" value={fmtSecs(u?.runtime_secs)} />
          <Stat label="Load" value={u ? `${Math.round((u.load_pct / 100) * u.nominal_w)} W` : "—"} />
          <Stat label="Input" value={u && u.input_v > 0 ? `${Math.round(u.input_v)} V` : "—"} />
          <Stat label="Full battery lasts" value={fmtSecs(s.recs?.full_runtime_secs)} />
          <Stat label="Protected" value={`${connected}/${s.hosts.length} machines`} />
        </div>
        {!s.nut_ok ? (
          <p className="px-4 pb-4 text-sm text-destructive">
            NUT server not reachable{s.nut_error ? `: ${s.nut_error}` : ""}
          </p>
        ) : null}
        {s.view?.next && s.state.state === "on_battery" ? (
          <p className="px-4 pb-4 text-sm text-foreground">
            Shutdown in {fmtSecs(s.view.next[1])} ({triggerLabel[s.view.next[0]]})
          </p>
        ) : null}
        {s.warnings.length > 0 ? (
          <ul className="flex flex-col gap-1 border-t px-4 py-3 text-sm text-amber-500">
            {s.warnings.map((w, i) => (
              <li key={i}>{warningText(w)}</li>
            ))}
          </ul>
        ) : null}
      </SettingsCard>
    </Section>
  )
}

function Actions({ s }: { s: PowerStatus }) {
  const qc = useQueryClient()
  const [confirm, setConfirm] = React.useState<PowerAction | null>(null)
  const [typed, setTyped] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const run = async (a: PowerAction, c = "") => {
    setBusy(true)
    try {
      await api.powerAction(a, c)
      toast.success("Started")
      void qc.invalidateQueries({ queryKey: keys.power })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
      setConfirm(null)
      setTyped("")
    }
  }
  const idle = isIdle(s.state)
  return (
    <Section title="Actions" description="Dry run touches nothing. The app stop test really stops the apps and puts them back, without powering anything off.">
      <SettingsCard>
        <div className="flex flex-wrap gap-2 p-4">
          <Button variant="outline" disabled={!idle || busy} onClick={() => run("dry-run")}>
            Dry run
          </Button>
          <Button variant="outline" disabled={s.state.state !== "idle" || busy} onClick={() => setConfirm("app-stop-test")}>
            App stop test
          </Button>
          <Button variant="destructive" disabled={!idle || s.mode !== "armed" || busy} onClick={() => setConfirm("shutdown-now")}>
            Shut down now
          </Button>
          <Button variant="outline" disabled={!canCancel(s.state) || busy} onClick={() => run("cancel")}>
            Cancel
          </Button>
          {s.state.state === "restore_failed" || (s.restore_pending && s.state.state === "idle") ? (
            <Button variant="outline" disabled={busy} onClick={() => run("restore")}>
              Restore again
            </Button>
          ) : null}
        </div>
      </SettingsCard>
      <Dialog open={confirm !== null} onOpenChange={(o) => (o ? null : setConfirm(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm === "shutdown-now" ? "Shut everything down?" : "Stop all apps?"}</DialogTitle>
            <DialogDescription>
              {confirm === "shutdown-now"
                ? "The apps stop, then every machine on the UPS powers off. Type shutdown to confirm."
                : "Every app outside the keep list is scaled to 0 and then put back. Type shutdown to confirm."}
            </DialogDescription>
          </DialogHeader>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="shutdown" autoFocus />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Back
            </Button>
            <Button
              variant="destructive"
              disabled={typed.trim() !== "shutdown" || busy}
              onClick={() => confirm && run(confirm, typed.trim())}
            >
              {confirm === "shutdown-now" ? "Shut down" : "Run the test"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

function Check({ ok, title, children }: { ok: boolean; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b p-4 last:border-b-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[14px] font-medium text-foreground">{title}</span>
        <span className={ok ? "text-[13px] text-muted-foreground" : "text-[13px] text-amber-500"}>
          {ok ? "Done" : "To do"}
        </span>
      </div>
      {children}
    </div>
  )
}

function Snippet({ text }: { text: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-md bg-muted p-3 text-[12px] leading-relaxed">{text}</pre>
      <div className="absolute top-2 right-2">
        <CopyButton text={text} />
      </div>
    </div>
  )
}

function Checklist({ s }: { s: PowerStatus }) {
  const qc = useQueryClient()
  const setup = usePowerSetup()
  const [token, setToken] = React.useState("")
  const [log, setLog] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState(false)
  const runNutSetup = async () => {
    setBusy(true)
    try {
      const r = await api.nutSetup()
      setLog(r.log)
      if (r.ok) toast.success("NUT is set up")
      else toast.error("nut-setup failed, see the log")
      void qc.invalidateQueries({ queryKey: keys.powerSetup })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const saveToken = async () => {
    try {
      await api.powerToken(token)
      setToken("")
      toast.success("Token saved")
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const sa = s.setup.service_account
  const saOk = !!sa && sa.every(([, ok]) => ok)
  const nodes = s.hosts.filter((h) => h.node)
  const extra = s.hosts.filter((h) => !h.node)
  const d = setup.data
  return (
    <Section title="Setup" description="Every machine on the UPS runs NUT's upsmon and powers itself off when this Pi says so.">
      <SettingsCard>
        <Check ok={s.setup.nut_setup} title="NUT users and settings on this Pi">
          <div>
            <Button variant="outline" size="sm" disabled={busy} onClick={runNutSetup}>
              {s.setup.nut_setup ? "Run nut-setup again" : "Run nut-setup"}
            </Button>
          </div>
          {log.length > 0 ? <Snippet text={log.join("\n")} /> : null}
        </Check>
        <Check ok={nodes.length > 0 && nodes.every((h) => h.connected)} title="k3s nodes connected">
          <HostList hosts={nodes} />
          {d?.fedora ? (
            <>
              <span className="text-[13px] text-muted-foreground">Fedora (the EliteDesks):</span>
              <Snippet text={d.fedora} />
              <span className="text-[13px] text-muted-foreground">Debian / Raspberry Pi OS (the Pi 5s):</span>
              <Snippet text={d.debian ?? ""} />
            </>
          ) : (
            <span className="text-[13px] text-muted-foreground">Run nut-setup first to get the snippets.</span>
          )}
        </Check>
        <Check ok={extra.length > 0 && extra.every((h) => h.connected)} title="TrueNAS connected">
          <HostList hosts={extra} />
          {d?.truenas ? (
            <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
              <span className="text-muted-foreground">System → Services → UPS</span>
              <span />
              {Object.entries(d.truenas).map(([k, v]) => (
                <React.Fragment key={k}>
                  <span className="text-muted-foreground">{k.replace(/_/g, " ")}</span>
                  <span className="font-mono">{String(v)}</span>
                </React.Fragment>
              ))}
            </div>
          ) : null}
        </Check>
        <Check ok={saOk} title="Cluster access (ServiceAccount)">
          {s.setup.k8s_error ? <span className="text-[13px] text-destructive">{s.setup.k8s_error}</span> : null}
          {sa && !saOk ? (
            <span className="text-[13px] text-amber-500">
              Missing: {sa.filter(([, ok]) => !ok).map(([n]) => n).join(", ")}
            </span>
          ) : null}
          {d ? <Snippet text={d.manifest} /> : null}
          <Textarea
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={s.setup.token ? "A token is saved; paste a new one to replace it" : "Paste the token"}
            rows={3}
          />
          <div>
            <Button size="sm" disabled={!token.trim()} onClick={saveToken}>
              Save token
            </Button>
          </div>
        </Check>
      </SettingsCard>
    </Section>
  )
}

function HostList({ hosts }: { hosts: PowerHost[] }) {
  if (hosts.length === 0) return <span className="text-[13px] text-muted-foreground">None known yet.</span>
  return (
    <ul className="grid grid-cols-1 gap-1 text-[13px] sm:grid-cols-2">
      {hosts.map((h) => (
        <li key={h.ip} className="flex justify-between gap-2">
          <span className="text-foreground">{h.name}</span>
          <span className={h.connected ? "text-muted-foreground" : "text-amber-500"}>
            {h.connected ? h.ip : `${h.ip} · not connected`}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Setup checklist complete: the only state in which arming is allowed. */
function setupComplete(s: PowerStatus): boolean {
  const sa = s.setup.service_account
  return (
    s.setup.nut_setup &&
    s.hosts.length > 0 &&
    s.hosts.every((h) => h.connected) &&
    !!sa &&
    sa.every(([, ok]) => ok)
  )
}

/** Puts `power.mode` back when someone picks Armed before the checklist is done. */
function ArmGuard({ s }: { s: PowerStatus | null }) {
  const f = useField<string>("power.mode")
  const ok = !!s && setupComplete(s)
  React.useEffect(() => {
    if (f.dirty && f.value === "armed" && !ok) {
      f.reset()
      toast.error("Finish the setup checklist before arming.")
    }
  }, [f, ok])
  if (f.value === "armed" && !ok) {
    return (
      <p className="px-4 pb-3 text-[13px] text-destructive">
        Armed, but the setup checklist is not complete: some machines would not shut down.
      </p>
    )
  }
  return null
}

function Rec({
  id,
  value,
  show,
  note,
}: {
  id: string
  value: number | undefined
  show: (v: number) => string
  note: string
}) {
  const f = useField<number>(id)
  if (value === undefined) return null
  const same = Math.round(f.value) === Math.round(value)
  return (
    <div className="flex items-center justify-between gap-3 px-4 pb-3 text-[13px] text-muted-foreground">
      <span>
        Recommended: {show(value)} · {note}
      </span>
      {same ? null : (
        <Button variant="ghost" size="sm" onClick={() => f.set(Math.round(value))}>
          Apply
        </Button>
      )}
    </div>
  )
}

function Settings({ s }: { s: PowerStatus | null }) {
  const r = s?.recs ?? undefined
  const m = s?.measured
  const stopNote = m?.app_stop_secs != null ? "from your last app stop" : "default guess until an App stop test runs"
  const hostsNote = m?.hosts_off_secs != null ? "from the last real shutdown" : "default guess until a real shutdown"
  const fullNote = m && m.discharge.length > 0 ? "from a measured outage" : "from the UPS's own estimate"
  const runtimeOn = !!useField<boolean>("power.triggers.runtime_left.enabled").value
  const batteryOn = !!useField<boolean>("power.triggers.on_battery.enabled").value
  const chargeOn = !!useField<boolean>("power.triggers.charge.enabled").value
  return (
    <>
      <Section
        title="Triggers"
        description={r ? `A shutdown needs about ${fmtSecs(r.shutdown_needs_secs)} from start to the UPS cutting power.` : undefined}
      >
        <SettingsCard>
          <SelectRow
            id="power.mode"
            options={[
              { value: "off", label: "Off" },
              { value: "dry", label: "Dry run" },
              { value: "armed", label: "Armed" },
            ]}
          />
          <ArmGuard s={s} />
          <SwitchRow id="power.triggers.runtime_left.enabled" />
          <NumberRow id="power.triggers.runtime_left.secs" min={60} max={3600} unit="s" muted={!runtimeOn} />
          <Rec id="power.triggers.runtime_left.secs" value={r?.runtime_left_secs} show={fmtSecs} note={stopNote} />
          <SwitchRow id="power.triggers.on_battery.enabled" />
          <NumberRow id="power.triggers.on_battery.secs" min={30} max={7200} unit="s" muted={!batteryOn} />
          <Rec id="power.triggers.on_battery.secs" value={r?.on_battery_secs} show={fmtSecs} note={fullNote} />
          <SwitchRow id="power.triggers.charge.enabled" />
          <NumberRow id="power.triggers.charge.pct" min={5} max={95} unit="%" muted={!chargeOn} />
          <Rec id="power.triggers.charge.pct" value={r?.charge_pct} show={(v) => `${Math.round(v)} %`} note={fullNote} />
        </SettingsCard>
      </Section>
      <Section title="Failsafe" description="NUT's own low-battery limits. Every machine shuts down here even when RackScreen is not running. Applied by nut-setup.">
        <SettingsCard>
          <NumberRow id="power.failsafe.charge_pct" min={5} max={50} unit="%" />
          <NumberRow id="power.failsafe.runtime_secs" min={60} max={900} unit="s" />
          <Rec id="power.failsafe.runtime_secs" value={r?.failsafe_runtime_secs} show={fmtSecs} note={hostsNote} />
          <NumberRow id="power.ups_offdelay_secs" min={10} max={600} unit="s" />
        </SettingsCard>
      </Section>
      <Section title="Shutdown">
        <SettingsCard>
          <NumberRow id="power.takeover_delay_secs" min={0} max={60} unit="s" />
          <NumberRow id="power.app_stop_timeout_secs" min={30} max={1800} unit="s" />
          <NumberRow id="power.volume_detach_timeout_secs" min={30} max={1800} unit="s" />
          <NumberRow id="power.final_wait_secs" min={30} max={900} unit="s" />
          <SwitchRow id="power.restore.auto" />
          <NumberRow id="power.restore.timeout_secs" min={60} max={3600} unit="s" />
          <TextRow id="power.lan_address" placeholder="192.168.0.21" mono />
          <TextRow id="power.tailnet_address" placeholder="100.125.40.71" mono />
          <ExtraHosts />
        </SettingsCard>
      </Section>
    </>
  )
}

function ExtraHosts() {
  const f = useField<{ name: string; ip: string }[]>("power.extra_hosts")
  const hosts = f.value ?? []
  const set = (i: number, k: "name" | "ip", v: string) =>
    f.set(hosts.map((h, j) => (j === i ? { ...h, [k]: v } : h)))
  return (
    <div className="flex flex-col gap-2 p-4">
      <span className="text-[14px] font-medium text-foreground">Other machines on the UPS</span>
      <span className="text-[13px] text-muted-foreground">
        Not k3s nodes, e.g. the NAS. Its address as this Pi sees its upsmon connect (Tailscale IP for TrueNAS).
      </span>
      {hosts.map((h, i) => (
        <div key={i} className="flex gap-2">
          <Input value={h.name} placeholder="truenas-scale" onChange={(e) => set(i, "name", e.target.value)} />
          <Input value={h.ip} placeholder="100.113.227.66" className="font-mono" onChange={(e) => set(i, "ip", e.target.value)} />
          <Button variant="ghost" onClick={() => f.set(hosts.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      <div>
        <Button variant="outline" size="sm" onClick={() => f.set([...hosts, { name: "", ip: "" }])}>
          Add machine
        </Button>
      </div>
    </div>
  )
}

function StopOrder({ s }: { s: PowerStatus }) {
  const groups = s.plan
  return (
    <Section title="Stop order" description="Apps that use the NAS stop first, then everything else, then the last group. ArgoCD is paused before and resumed after.">
      <SettingsCard>
        <TagsRow id="power.keep_namespaces" placeholder="namespace" />
        <TagsRow id="power.order.first" placeholder="ns/*" validate={validPattern} />
        <TagsRow id="power.order.last" placeholder="ns/StatefulSet/name" validate={validPattern} />
        <TagsRow id="power.exclude" placeholder="ns/Deployment/name" validate={validPattern} />
        {groups ? (
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-3">
            {(["First", "Then", "Last"] as const).map((t, i) => (
              <div key={t} className="flex flex-col gap-1">
                <span className="text-[12px] text-muted-foreground">
                  {t} ({groups[i].length})
                </span>
                {groups[i].map((w) => (
                  <span key={w} className="font-mono text-[12px] text-foreground">
                    {w}
                  </span>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <p className="p-4 text-[13px] text-muted-foreground">The plan shows once cluster access works.</p>
        )}
      </SettingsCard>
    </Section>
  )
}

function History() {
  const h = usePowerHistory()
  const entries = h.data?.entries ?? []
  return (
    <Section title="History">
      <SettingsCard>
        {entries.length === 0 ? (
          <p className="p-4 text-[13px] text-muted-foreground">No outages or tests yet.</p>
        ) : (
          <ul className="flex max-h-96 flex-col overflow-y-auto">
            {entries.map((e, i) => (
              <li key={i} className="flex gap-3 border-b px-4 py-2 text-[13px] last:border-b-0">
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {new Date(e.unix * 1000).toLocaleString()}
                </span>
                <span
                  className={
                    e.kind === "outage_start" || e.kind === "trigger" || e.kind === "fsd"
                      ? "text-amber-500"
                      : "text-foreground"
                  }
                >
                  {e.text}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>
    </Section>
  )
}
```

Fixes the compiler may ask for:
- `errorMessage` may live in `@/lib/queries` rather than `@/lib/api`: import it from where `useControl` gets it.
- `TextRow`'s `mono` prop: if it does not exist, drop it.
- `amber-500` / `destructive`: use the colour classes the other pages use for warn/bad labels (search for `text-destructive` and the warn class in `pages/connections/tailscale.tsx`) so the look matches.

Spec deviations to record in the spec in this task's commit (section 4 and 8): the warnings show on the Power page only (no nav badge: the sidebar has no badge slot); History is a list of log events, newest first, not one row per outage.

- [ ] **Step 5: Mock**

Create `web/src/mock/power.ts`:

```ts
import type { PowerLogEntry, PowerStatus } from "@/lib/types"

const ups = {
  on_battery: false,
  low_battery: false,
  fsd: false,
  charging: true,
  charge_pct: 64,
  runtime_secs: 940,
  load_pct: 7,
  input_v: 229,
  nominal_w: 900,
  offdelay_secs: 20,
}

const hosts = [
  { name: "hp-elitedesk-800-g5-i7", ip: "192.168.0.158", connected: true, node: true },
  { name: "hp-elitedesk-800-g6-i5", ip: "192.168.0.223", connected: true, node: true },
  { name: "raspberrypi-5-16gb-1", ip: "192.168.0.98", connected: false, node: true },
  { name: "truenas-scale", ip: "100.113.227.66", connected: true, node: false },
]

let outage = new URLSearchParams(location.search).has("outage")

function status(): PowerStatus {
  const u = { ...ups, on_battery: outage, charging: !outage }
  return {
    running: true,
    mode: "dry",
    nut_ok: true,
    nut_error: null,
    ups: u,
    state: outage ? { state: "on_battery", since: 0 } : { state: "idle" },
    view: outage
      ? {
          stage: "on_battery",
          takeover: true,
          dry: true,
          ups: u,
          next: ["runtime_left", 520],
          trigger: null,
          progress: { apps_stopped: 0, apps_total: 22, volumes_left: 0, hosts_up: 3, hosts_expected: 4 },
          full_runtime_secs: 1470,
        }
      : null,
    hosts,
    recs: {
      shutdown_needs_secs: 260,
      runtime_left_secs: 420,
      on_battery_secs: 600,
      charge_pct: 38.6,
      failsafe_runtime_secs: 140,
      full_runtime_secs: 1470,
    },
    warnings: [
      { kind: "charging", pct: 64 },
      { kind: "hosts_missing", names: ["raspberrypi-5-16gb-1"] },
    ],
    measured: { app_stop_secs: null, hosts_off_secs: null, discharge: [] },
    plan: [
      ["arr-stack/Deployment/sonarr", "arr-stack/Deployment/radarr"],
      ["monitoring/Deployment/prometheus", "plane/Deployment/web"],
      ["plane/StatefulSet/db"],
    ],
    restore_pending: false,
    setup: { nut_setup: true, token: false, service_account: null, k8s_error: null },
    version: Date.now(),
  }
}

const history: PowerLogEntry[] = [
  { unix: Date.now() / 1000 - 7200, kind: "outage_start", text: "on battery" },
  { unix: Date.now() / 1000 - 7100, kind: "outage_end", text: "mains back" },
]

export function powerRoute(method: string, p: string, b: Record<string, unknown>): [number, unknown] | null {
  if (!p.startsWith("/power")) return null
  if (method === "GET" && p === "/power") return [200, status()]
  if (method === "GET" && p.startsWith("/power/history")) return [200, { entries: [...history].reverse() }]
  if (method === "GET" && p === "/power/setup")
    return [
      200,
      {
        nut_setup: true,
        ups: "apc",
        lan_address: "192.168.0.21",
        tailnet_address: "100.125.40.71",
        user: "secondary",
        password: "mock-secondary",
        upsmon_conf: 'MONITOR apc@192.168.0.21 1 secondary mock-secondary secondary\nSHUTDOWNCMD "/sbin/shutdown -h +0"\n',
        fedora: "sudo dnf install -y nut-client\n…",
        debian: "sudo apt install -y nut-client\n…",
        truenas: {
          identifier: "apc",
          mode: "Secondary (Slave)",
          remote_host: "100.125.40.71",
          port: 3493,
          user: "secondary",
          password: "mock-secondary",
          shutdown_mode: "UPS reaches low battery",
        },
        manifest: "# ServiceAccount, ClusterRole, ClusterRoleBinding (mock)\n",
      },
    ]
  if (method === "POST" && p === "/power/action") {
    if (b.action === "shutdown-now") return [409, { error: "arm the shutdown first (power.mode: armed)" }]
    if (b.action === "dry-run") outage = true
    if (b.action === "cancel") outage = false
    return [200, { ok: true }]
  }
  if (method === "POST" && p === "/power/token") return [200, { ok: true }]
  if (method === "POST" && p === "/power/nut-setup") return [200, { ok: true, log: ["upsd.users: updated", "NUT restarted"] }]
  return [404, { error: "not found" }]
}
```

In `web/src/mock/index.ts`: `import { powerRoute } from "@/mock/power"`, and after the `tailscaleRoute` lines:

```ts
  const pwr = powerRoute(method, p, b)
  if (pwr) return json(...pwr)
```

and add `?outage` to the URL-flag comment at the top. In `web/src/mock/data.ts` `defaultConfig`, add a `power` object with the defaults from Task 6 (same keys and values as `PowerCfg::default()`, `extra_hosts: [{ name: "truenas-scale", ip: "100.113.227.66" }]`, `lan_address: "192.168.0.21"`, `tailnet_address: "100.125.40.71"` so the page has something to show).

- [ ] **Step 6: Check by eye, then the build**

Run: `cd web && npm run typecheck && npm run lint && npm run build`
Expected: no errors.

Then `npm run dev:mock`, open `http://localhost:5173/power` and `…/power?outage` with the `preview_*` tools only if the user asks for browser work; otherwise just run the build. Check: page renders, Apply buttons set values, the confirm dialog only enables with `shutdown`, mobile width (375 px) has no horizontal scroll.

- [ ] **Step 7: Commit**

```bash
git add web docs/superpowers/specs/2026-11-30-ups-safe-shutdown-design.md
git commit -m "feat: Power page in the web UI

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 12: README, version 0.22.0, and the Pi drills

**Files:**
- Modify: `README.md` (new section)
- Modify: `Cargo.toml` (`[workspace.package] version`), `Cargo.lock` (via build)

**Interfaces:** none new.

- [ ] **Step 1: README**

Add a section after the roles/config sections (match the README's heading level and tone):

```markdown
## UPS safe shutdown

With the UPS on this Pi's USB and NUT installed, RackScreen can shut the whole
rack down cleanly when mains fails for too long, and bring it back after.

- Every machine on the UPS runs NUT's `upsmon` as a secondary of this Pi
  (k3s nodes over the LAN, TrueNAS SCALE through its built-in UPS service).
- RackScreen reads the UPS straight from `upsd`. When a trigger fires
  (runtime left, time on battery, charge), it pauses ArgoCD, scales the
  apps to 0 (apps on the NAS first), waits for Longhorn volumes to detach and
  then raises NUT's forced shutdown. Every machine powers itself off; this Pi
  goes last and the UPS switches everything back on when mains returns.
- After the boot, RackScreen puts the apps back and resumes ArgoCD.
- On battery, all four panels show the outage: runtime, the next trigger,
  progress, and load.

Set it up on the Power page in the web UI: run nut-setup, add `upsmon` to
each machine with the snippets shown there, commit the ServiceAccount manifest
and paste its token. New installs start in `dry` mode: everything runs
except the actions. Arm it once the setup checklist is complete, and test with
Dry run and App stop test first.

Needs `sudo rackscreen install` once after updating (sudoers entry for
`rackscreen nut-setup`).
```

- [ ] **Step 2: Version**

In the root `Cargo.toml`, set `version = "0.22.0"` (currently `0.21.0`). Run `cargo build` so `Cargo.lock` follows. If `web/package.json` carries the app version too (check how 0.21.0 was bumped: `git show f3b2704 --stat`), bump it the same way.

- [ ] **Step 3: Full check and commit**

Run:

```bash
cargo fmt --all -- --check
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cd web && npm run typecheck && npm run lint && npm run build && cd ..
```

Expected: all green.

```bash
git add README.md Cargo.toml Cargo.lock web/package.json
git commit -m "chore: version 0.22.0

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

- [ ] **Step 4: Release and Pi drills (only with Silke, in this order)**

These steps change real machines. Ask Silke before each one; do not push or tag without being asked.

1. Release: push `main`, tag `v0.22.0`, wait for the release workflow (see memory `deploy-via-release`). On the Pi: `sudo rackscreen update`, then `sudo rackscreen install` once.
2. Set a web password (System → Web access) if there is none: the power controls refuse every change without one. Power page → Run nut-setup. Check on the Pi: `sudo grep -A2 '\[rackscreen\]' /etc/nut/upsd.users`, `grep SHUTDOWNCMD /etc/nut/upsmon.conf`, `upsc apc@localhost | grep -E 'battery.(charge|runtime).low|delay'`, `sudo cat /var/lib/rackscreen/nut-setup.ok` (the applied values; the checklist shows NUT and "powers off through power-final" done). Also `ls -l /usr/bin/upsc /bin/upsc` (power-final runs it by absolute path) and `upsc apc@localhost battery.runtime` (present, so power-final can watch the battery; without it power-final only stops early on LB).
3. Silke installs `nut-client` on the 7 nodes with the snippets and enables the TrueNAS UPS service; the checklist shows 8/8 connected (`upsc -c apc@localhost` lists the clients). While at it:
   - enable kubelet graceful node shutdown on the k3s nodes (`shutdownGracePeriod` / `shutdownGracePeriodCriticalPods` in the kubelet config), so pods stop cleanly when upsmon powers a node off;
   - check that the EliteDesks do not answer ping while powered off (Intel AMT can answer for a switched-off machine, and power-final would then wait the full `final_wait_secs` for them);
   - check that the NAS answers ping reliably on its tailnet IP from the Pi during an outage (Tailscale up on both ends while the network gear runs on the UPS), else power-final cannot see it go dark.
4. Commit the ServiceAccount manifest to the GitOps repo, let ArgoCD sync, paste the token; checklist shows every permission allowed and the stop-order preview lists the expected apps (arr-stack first).
5. Dry run from the Power page: panels take over with `DRY ·`, the history lists every workload it would stop, nothing in the cluster changes (`kubectl get deploy -A` unchanged).
6. App stop test: apps go to 0 and come back; ArgoCD resumes; the history logs `app_stop` seconds; the recommendations update.
7. BIOS: "power on after AC loss" on for the three EliteDesks and the TrueNAS box.
8. Flicker under 5 s with a low battery does nothing: mode `dry` (an unplug that lasts longer than planned then only shows `DRY ·` panels), with the battery below the runtime trigger (or the trigger raised above the current runtime for the test), unplug the UPS from the wall for 2–3 s and plug it back. Expect: "on battery" and "mains back" in the history, no takeover, no trigger, no app stopped.
9. FSD refused leaves a recoverable state: temporarily change the `rackscreen` password in `/etc/nut/upsd.users` (or remove its `actions = FSD`) and restart `nut-server`; mode `armed`, Shut down now on mains. Expect: apps stop, the FSD fails (history: "FSD failed"), the state ends in "Restore failed: FSD failed: …" and the apps come back on their own (or with Restore again). Nothing powers off. Run nut-setup again afterwards to put the password back.
10. First full unplug drill, in **dry** mode (Silke present): mode `dry`, unplug the UPS from the wall and leave it unplugged. Expect: the panels take over after 5 s with `DRY ·`, the countdown runs to the trigger, the history lists every workload it would stop and the FSD it would send, and nothing is stopped (`kubectl get deploy -A` unchanged, every host stays up). Plug back in once the history shows the would-be FSD, and always while the runtime is still well above the failsafe (300 s): NUT's LB shuts every machine down in any mode. Expect "mains back", the panels return to their roles. The first unplug never runs in `armed`, so an unplug that lasts longer than planned cannot start a real shutdown.
11. Full drill, armed (a later, separate drill, Silke present, after drill 10 looked right and the battery has recharged): mode `armed`, unplug the UPS from the wall. Expect: takeover after 5 s; at the trigger, apps stop, FSD, nodes and NAS power off, the Pi waits for them (`power-final`), powers off, and the UPS cuts output ~20 s later. Plug back in: the UPS should switch on (expected, not guaranteed; drill 12 checks the off-delay case), everything boots, apps come back. Check the history for `hosts_off` seconds.
12. Repeat the armed drill but plug mains back in during the UPS off-delay. If the BX1600MI stays off, note it in the spec as a known limitation and plan the follow-up (`shutdown.reboot` when mains is present).
13. Failsafe path: stop the RackScreen service (`sudo systemctl stop rackscreen`), unplug the UPS and let the battery run down to the failsafe (NUT raises LB at `failsafe.runtime_secs`). Time LB → HOSTSYNC → power-final → Pi halt (upsmon's syslog, the power log's `hosts_off` or battery note, and a stopwatch), and check that the Pi is off well before the battery is empty. Plug back in; start the service; the apps were never stopped, so nothing needs restoring.
14. Leave mode as Silke chooses (armed after a good drill).

---
## Spec coverage

| Spec section | Tasks |
|---|---|
| 1 Who does what | 4 (NUT client), 5 (cluster), 7 (root helpers), 8 (controller), 10–11 (setup snippets) |
| 2 Outage flow | 2 (state machine), 3 (plan + restore file), 5 (steps), 8 (execution) |
| 3 Triggers, failsafe, modes | 1, 2, 6, 7 (`ups.conf` overrides), 11 (arm guard) |
| 4 Recommendations, warnings | 1, 8 (measurements), 11 (Apply + source line) |
| 5 `power-final` | 7 |
| 6 Setup | 7 (`nut-setup`, sudoers), 10 (manifest, snippets, token), 11 (checklist) |
| 7 Panels | 9 |
| 8 Power page | 10, 11 |
| 9 Config | 6 |
| 10 Code layout | all |
| 11 Testing | unit tests in 1–10, goldens in 9, Pi drills in 12 |

Recorded deviations: scaling is a `spec.replicas` merge patch (no `/scale` rights, Task 10 updates the spec); no nav badge and an event-list History (Task 11 updates the spec); `lan_address`/`tailnet_address` added and `extra_hosts` defaults empty (Task 6 updates the spec).
