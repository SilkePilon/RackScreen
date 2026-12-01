# Watts Role Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `watts` role: live rack draw from the UPS, the ring a 24-hour clock of hourly averages, pill today's peak, card kWh today and average watts.

**Architecture:** Pure numbers in a new `crates/core/src/watts.rs` (`watts_view`), state in the model (`Hourly` history + a running mean of the current hour, live watts from upsd or the Prometheus fallback), a role builder in `p2/roles/rack.rs`. Prometheus adds a nominal-watts query to the mains poll and an hourly load history to the existing hourly prefill.

**Tech Stack:** Rust workspace (core, sources, render goldens), React mock data, ImageMagick for the role preview.

**Spec:** `docs/superpowers/specs/2026-12-01-watts-role-design.md` (mockups `docs/superpowers/specs/assets/2026-12-01-watts-*.png`).

## Global Constraints

- Role name `watts`, title `WATTS`, icon `ms-bolt`, appended last in `Role::ALL` (after `PortWatch`); not `is_cluster`, not `is_sky`; web group like `mains` (`Cluster` in `crates/web/src/roles.rs`, `Hardware` in the web mock list).
- Ring: 24 segments, index = local clock hour, 00:00 at the top (segment 0 after the icon gap), clockwise.
- Segment colour relative to the 24 values shown: `t = (w - min) / (max - min)`; `t < 1/3` → `TEAL`, `t < 2/3` → `GREEN`, else `AMBER`; when `max - min < 10 W` every segment is `GREEN`. Current hour `TEXT` (white). Hours after now (yesterday) at alpha `0.45`. Missing hour `TRACK`.
- Pill `peak {w:.0} W · {HH}:00` in `TEXT2`; `On battery` in `WARN` while the UPS is on battery; no pill without history.
- Card `Card::Stats`: (`{kwh:.1}`, `kWh today`) and (`{avg:.0}`, `avg W`); `—` when unknown.
- avg W shows the live watts in the first 300 s after local midnight.
- Current hour: running mean of live readings; while it has fewer than 30 samples and the history holds a value for the hour, the history value stays.
- Live watts: upsd (`UpsReading::load_w()`, when `nominal_w > 0`) first; else Prometheus `ups_load_pct / 100 × max(nut_real_power_nominal_watts)`.
- Mockups/look: P2 style only, existing primitives (`RingSpec::discrete`, `Card::Stats`); no new icons.
- Commit messages: `feat:`/`docs:`/`test:` style, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- End of every task: `cargo fmt --all`, `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`.

## File structure

| File | Change |
|---|---|
| `crates/core/src/watts.rs` | new: `Slot`, `WattsView`, `watts_view`, constants |
| `crates/core/src/history.rs` | `Hourly::get` |
| `crates/core/src/event.rs` | `Event::WattsHistory`, `Event::UpsNominal` |
| `crates/core/src/model.rs` | watts state, sampling, `live_watts`, `watts` |
| `crates/core/src/theme.rs` | `Role::Watts` |
| `crates/core/src/scene_model.rs` | no-data rule |
| `crates/core/src/p2/roles/{mod,rack}.rs` | dispatch, `watts()` builder, `watts_tone` |
| `crates/sources/src/prometheus.rs` | nominal query, hourly load history, `watts_hourly` |
| `crates/sources/src/fake.rs` | demo nominal + history |
| `crates/render/tests/golden.rs` | full model data, battery golden |
| `crates/web/src/roles.rs`, `web/src/mock/data.ts`, `scripts/role-previews.sh`, `web/public/roles/watts.webp` | gallery |
| `README.md`, `config.example.yaml` | role table, counts, role list |

---

### Task 1: Core numbers and model state

**Files:**
- Create: `crates/core/src/watts.rs`
- Modify: `crates/core/src/lib.rs` (`pub mod watts;` after `pub mod video;`)
- Modify: `crates/core/src/history.rs` (`Hourly::get`)
- Modify: `crates/core/src/event.rs` (two variants)
- Modify: `crates/core/src/model.rs`

**Interfaces:**
- Produces:
  - `rackscreen_core::watts::{Slot, WattsView, watts_view, FLAT_W, EARLY_SECS, MIN_SAMPLES, YESTERDAY_ALPHA}`
  - `watts_view(hourly: &Hourly, live_w: Option<f32>, unix_now: i64, utc_offset_secs: i32) -> WattsView`
  - `WattsView { segments: [Option<(f32, Slot)>; 24], kwh_today: Option<f32>, avg_w: Option<f32>, peak: Option<(f32, u8)> }`
  - `Hourly::get(&self, unix_hour: i64) -> Option<f32>`
  - `Event::WattsHistory { hourly: Vec<(i64, f32)> }` (unix hour, watts), `Event::UpsNominal(f32)`
  - `Model::live_watts(&self) -> Option<f32>`, `Model::watts(&self) -> WattsView`

Rules for `watts_view` (spec sections 1–2):
- `now_h = unix_now.div_euclid(3600)`; local midnight in unix seconds = `unix_now - (unix_now + off).rem_euclid(86_400)`; `midnight_h = midnight.div_euclid(3600)`.
- Hours `now_h - 23 ..= now_h` (via `Hourly::last_24(now_h)`): the current hour's value is the history value or, if none, `live_w`. Segment index = `((h * 3600 + off).rem_euclid(86_400) / 3600)`. `Slot::Now` for `now_h`, `Slot::Past` for `h >= midnight_h`, else `Slot::Yesterday`.
- `history = any value for an hour < now_h`. Without history: `kwh_today`, `avg_w`, `peak` are `None`.
- `kwh_today`: past today hours × 1 h + current hour × `(unix_now - now_h*3600) / 3600`, in kWh.
- `avg_w`: `live_w` when `unix_now - midnight < EARLY_SECS` (300); else `kwh × 1000 / ((unix_now - midnight) / 3600)`.
- `peak`: the highest value among today's hours including the current one, with its clock hour.

- [ ] **Step 1: Failing tests**

Create `crates/core/src/watts.rs` with the doc line `//! The watts role's numbers: today on a 24-hour clock (spec 2026-12-01).` and:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    const H: i64 = 3600;
    /// 2026-09-07 12:00 UTC; with +2 h that is 14:00 local.
    const NOON: i64 = 1_788_782_400;

    fn hist(pairs: &[(i64, f32)]) -> Hourly {
        let mut h = Hourly::new();
        h.replace(pairs);
        h
    }

    #[test]
    fn clock_mapping_past_now_and_yesterday() {
        let now_h = NOON / H;
        // the 23 hours before now, 100 W each, plus nothing for the current hour
        let pairs: Vec<(i64, f32)> = (1..=23).map(|i| (now_h - i, 100.0 + i as f32)).collect();
        let v = watts_view(&hist(&pairs), Some(250.0), NOON, 7200);
        // 14:00 local is now, from the live reading
        assert_eq!(v.segments[14], Some((250.0, Slot::Now)));
        // 13:00 local is an hour ago, today
        assert_eq!(v.segments[13], Some((101.0, Slot::Past)));
        // 00:00 local is 14 hours ago, today
        assert_eq!(v.segments[0], Some((114.0, Slot::Past)));
        // 15:00 local is yesterday's (23 hours ago)
        assert_eq!(v.segments[15], Some((123.0, Slot::Yesterday)));
        assert_eq!(v.segments[23], Some((115.0, Slot::Yesterday)));
    }

    #[test]
    fn missing_hours_and_no_history() {
        let now_h = NOON / H;
        let v = watts_view(&hist(&[]), Some(80.0), NOON, 0);
        assert_eq!(v.segments[12], Some((80.0, Slot::Now)));
        assert_eq!(v.segments.iter().flatten().count(), 1);
        assert_eq!((v.kwh_today, v.avg_w, v.peak), (None, None, None));
        let v = watts_view(&hist(&[(now_h - 2, 90.0)]), Some(80.0), NOON, 0);
        assert_eq!(v.segments[11], None, "an hour without a value");
        assert_eq!(v.segments[10], Some((90.0, Slot::Past)));
    }

    #[test]
    fn kwh_avg_and_peak_with_a_partial_hour() {
        // 02:30 UTC, offset 0: two full hours today and half of the third
        let midnight = NOON - 12 * H;
        let now = midnight + 2 * H + 1800;
        let now_h = now / H;
        let pairs = [(now_h - 3, 500.0), (now_h - 2, 100.0), (now_h - 1, 300.0), (now_h, 200.0)];
        let v = watts_view(&hist(&pairs), Some(210.0), now, 0);
        // 100 + 300 + 200 * 0.5 = 500 Wh (yesterday's 23:00 is not today)
        assert!((v.kwh_today.unwrap() - 0.5).abs() < 1e-4, "{:?}", v.kwh_today);
        // 500 Wh over 2.5 h
        assert!((v.avg_w.unwrap() - 200.0).abs() < 1e-3, "{:?}", v.avg_w);
        assert_eq!(v.peak, Some((300.0, 1)));
        assert_eq!(v.segments[23], Some((500.0, Slot::Yesterday)));
    }

    #[test]
    fn peak_includes_the_current_hour_and_early_avg_is_live() {
        let midnight = NOON - 12 * H;
        let now = midnight + 120;
        let now_h = now / H;
        let v = watts_view(&hist(&[(now_h - 1, 90.0), (now_h, 400.0)]), Some(410.0), now, 0);
        assert_eq!(v.peak, Some((400.0, 0)));
        assert_eq!(v.avg_w, Some(410.0), "first 5 minutes show the live watts");
    }

    #[test]
    fn hourly_get() {
        let h = hist(&[(10, 1.0), (12, 3.0)]);
        assert_eq!(h.get(12), Some(3.0));
        assert_eq!(h.get(11), None);
    }
}
```

Run: `cargo test -p rackscreen-core watts::` → compile errors.

- [ ] **Step 2: Implement `watts.rs` and `Hourly::get`**

In `crates/core/src/history.rs`, in `impl Hourly` after `values_since`:

```rust
    /// The value stored for `unix_hour`, if any.
    pub fn get(&self, unix_hour: i64) -> Option<f32> {
        self.slots.iter().find(|s| s.0 == unix_hour).map(|s| s.1)
    }
```

Above the tests in `watts.rs`:

```rust
use crate::history::Hourly;

/// Under this spread (W) every segment gets the middle colour.
pub const FLAT_W: f32 = 10.0;
/// After local midnight, avg W shows the live watts for this long.
pub const EARLY_SECS: i64 = 300;
/// Live samples before the current hour's own mean replaces the history value.
pub const MIN_SAMPLES: u32 = 30;
/// Alpha of yesterday's hours on the ring.
pub const YESTERDAY_ALPHA: f32 = 0.45;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    /// An earlier hour of today.
    Past,
    /// The current hour.
    Now,
    /// An hour after now, showing yesterday's value.
    Yesterday,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WattsView {
    /// Index = local clock hour.
    pub segments: [Option<(f32, Slot)>; 24],
    pub kwh_today: Option<f32>,
    pub avg_w: Option<f32>,
    /// (watts, local clock hour)
    pub peak: Option<(f32, u8)>,
}

pub fn watts_view(hourly: &Hourly, live_w: Option<f32>, unix_now: i64, utc_offset_secs: i32) -> WattsView {
    let off = utc_offset_secs as i64;
    let now_h = unix_now.div_euclid(3600);
    let midnight = unix_now - (unix_now + off).rem_euclid(86_400);
    let midnight_h = midnight.div_euclid(3600);
    let clock = |h: i64| ((h * 3600 + off).rem_euclid(86_400) / 3600) as usize;
    let mut segments = [None; 24];
    let mut history = false;
    let mut today: Vec<(i64, f32)> = Vec::new();
    for (i, v) in hourly.last_24(now_h).into_iter().enumerate() {
        let h = now_h - 23 + i as i64;
        let v = if h == now_h { v.or(live_w) } else { v };
        let Some(w) = v else { continue };
        if h < now_h {
            history = true;
        }
        let slot = if h == now_h {
            Slot::Now
        } else if h >= midnight_h {
            Slot::Past
        } else {
            Slot::Yesterday
        };
        if slot != Slot::Yesterday {
            today.push((h, w));
        }
        segments[clock(h)] = Some((w, slot));
    }
    if !history {
        return WattsView { segments, kwh_today: None, avg_w: None, peak: None };
    }
    let frac = (unix_now - now_h * 3600) as f32 / 3600.0;
    let wh: f32 = today
        .iter()
        .map(|(h, w)| if *h == now_h { w * frac } else { *w })
        .sum();
    let kwh = wh / 1000.0;
    let elapsed = unix_now - midnight;
    let avg_w = if elapsed < EARLY_SECS {
        live_w
    } else {
        Some(wh / (elapsed as f32 / 3600.0))
    };
    let peak = today
        .iter()
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(h, w)| (*w, clock(*h) as u8));
    WattsView { segments, kwh_today: Some(kwh), avg_w, peak }
}
```

Add `pub mod watts;` to `crates/core/src/lib.rs`.

Run: `cargo test -p rackscreen-core watts:: history::` → pass.

- [ ] **Step 3: Failing model tests**

In `crates/core/src/model.rs` `#[cfg(test)] mod tests`, add:

```rust
    #[test]
    fn watts_live_prefers_upsd_and_samples_the_hour() {
        use crate::power::UpsReading;
        let mut m = Model::new(Thresholds::default());
        let t0 = 1_788_782_400;
        m.set_unix_now(t0);
        assert_eq!(m.live_watts(), None);
        // Prometheus fallback needs the nominal watts
        m.apply(Event::Mains { volts: 230.0, ups_load_pct: 10.0 }, 0.0);
        assert_eq!(m.live_watts(), None);
        m.apply(Event::UpsNominal(900.0), 0.0);
        m.apply(Event::Mains { volts: 230.0, ups_load_pct: 10.0 }, 0.0);
        assert_eq!(m.live_watts(), Some(90.0));
        // upsd wins
        let r = UpsReading { load_pct: 20.0, nominal_w: 900.0, ..UpsReading::default() };
        m.apply(Event::UpsNut(Some(r)), 0.0);
        assert_eq!(m.live_watts(), Some(180.0));
        m.apply(Event::Mains { volts: 230.0, ups_load_pct: 10.0 }, 0.0);
        assert_eq!(m.live_watts(), Some(180.0), "Prometheus does not override upsd");
        m.apply(Event::UpsNut(None), 0.0);
        assert_eq!(m.live_watts(), Some(90.0), "back to Prometheus once upsd stops");
        // the hour holds the running mean of the samples taken: 90 (Prometheus), 180 (upsd);
        // the Mains reading while upsd was live is not a sample
        let h = t0 / 3600;
        assert_eq!(m.watts().segments.iter().flatten().count(), 1);
        let v = m.watts();
        let now = v.segments.iter().flatten().next().unwrap().0;
        assert!((now - 135.0).abs() < 1e-3, "{now}");
        // history arrives: the partial-hour value from Prometheus wins over few samples
        m.apply(Event::WattsHistory { hourly: vec![(h - 1, 100.0), (h, 300.0)] }, 0.0);
        let v = m.watts();
        assert_eq!(v.segments.iter().flatten().filter(|s| s.1 == crate::watts::Slot::Now).count(), 1);
        assert!(v.segments.iter().flatten().any(|s| s.0 == 300.0 && s.1 == crate::watts::Slot::Now));
        // after 30 samples the own mean replaces it
        for _ in 0..30 {
            m.apply(Event::Mains { volts: 230.0, ups_load_pct: 10.0 }, 0.0);
        }
        let v = m.watts();
        let now = v.segments.iter().flatten().find(|s| s.1 == crate::watts::Slot::Now).unwrap().0;
        assert!((now - 300.0).abs() > 1.0 && now < 120.0, "{now}");
        // a new hour starts from zero samples
        m.set_unix_now(t0 + 3600);
        m.apply(Event::Mains { volts: 230.0, ups_load_pct: 50.0 }, 0.0);
        let v = m.watts();
        let now = v.segments.iter().flatten().find(|s| s.1 == crate::watts::Slot::Now).unwrap().0;
        assert_eq!(now, 450.0);
    }
```

Run: `cargo test -p rackscreen-core model::tests::watts_` → compile errors.

- [ ] **Step 4: Events and model**

`crates/core/src/event.rs`, add to `enum Event` next to `MainsHistory`:

```rust
    /// Hourly mean rack watts, `(unix hour, watts)`, oldest first; the
    /// newest may be the current, partial hour.
    WattsHistory {
        hourly: Vec<(i64, f32)>,
    },
    /// The UPS's nominal real power (W), from Prometheus.
    UpsNominal(f32),
```

`crates/core/src/model.rs`:
- fields in `struct Model` (next to `mains_hist`):

```rust
    watts_hist: Hourly,
    /// The current hour's live samples: (unix hour, sum, count).
    watts_hour: (i64, f32, u32),
    /// The history's value for the current hour came from Prometheus (a
    /// partial hour), so own samples replace it only after `MIN_SAMPLES`.
    watts_external: bool,
    /// Live watts from upsd (`None` when upsd is not live or has no nominal).
    nut_watts: Option<f32>,
    ups_nominal_w: Option<f32>,
```

  initialised `Hourly::new()`, `(0, 0.0, 0)`, `false`, `None`, `None` in `Model::new`.
- a private sampler and two accessors (near `pub fn mains`):

```rust
    fn sample_watts(&mut self, w: f32) {
        if !w.is_finite() || w < 0.0 {
            return;
        }
        let h = self.unix_hour();
        if self.watts_hour.0 != h {
            self.watts_hour = (h, 0.0, 0);
            self.watts_external = false;
        }
        self.watts_hour.1 += w;
        self.watts_hour.2 += 1;
        let mean = self.watts_hour.1 / self.watts_hour.2 as f32;
        if !self.watts_external || self.watts_hour.2 >= crate::watts::MIN_SAMPLES {
            self.watts_external = false;
            self.watts_hist.push(h, mean);
        }
    }

    /// Rack draw now: upsd first, else Prometheus load × nominal.
    pub fn live_watts(&self) -> Option<f32> {
        self.nut_watts.or_else(|| {
            let n = self.ups_nominal_w?;
            (self.mains.have && !self.ups_nut).then_some(self.mains.ups_load_pct / 100.0 * n)
        })
    }

    pub fn watts(&self) -> crate::watts::WattsView {
        crate::watts::watts_view(&self.watts_hist, self.live_watts(), self.unix_now, self.utc_offset_secs)
    }
```

- in `apply`:
  - `Event::UpsNut(Some(r))` arm: after the existing body add
    ```rust
                self.nut_watts = (r.nominal_w > 0.0).then(|| r.load_w());
                if let Some(w) = self.nut_watts {
                    self.sample_watts(w);
                }
    ```
  - `Event::UpsNut(None)` arm: add `self.nut_watts = None;` (outside the `if`).
  - `Event::Mains { .. }` arm: after setting `self.mains`, add
    ```rust
                if !self.ups_nut {
                    if let Some(n) = self.ups_nominal_w {
                        self.sample_watts(ups_load_pct / 100.0 * n);
                    }
                }
    ```
  - new arms:
    ```rust
            Event::UpsNominal(w) => {
                if w.is_finite() && w > 0.0 {
                    self.ups_nominal_w = Some(w);
                }
            }
            Event::WattsHistory { hourly } => {
                let now_h = self.unix_hour();
                let (h, sum, n) = self.watts_hour;
                let own = (h == now_h && n > 0).then(|| (sum / n as f32, n));
                self.watts_hist.replace(&hourly);
                let has_now = hourly.iter().any(|(hh, _)| *hh == now_h);
                match own {
                    // enough own samples, or Prometheus has nothing for this hour
                    Some((mean, n)) if n >= crate::watts::MIN_SAMPLES || !has_now => {
                        self.watts_external = false;
                        self.watts_hist.push(now_h, mean);
                    }
                    _ => self.watts_external = has_now,
                }
            }
    ```

Add the two new variants to any other exhaustive `match` on `Event` the compiler reports (no-op arms).

Note: after the history arrives the current hour shows Prometheus's 300 W until the hour has 30 own samples; then the own running mean (90, 180 and 28 × 90 → 93 W) replaces it — that is what the test asserts. A new hour resets the count and the flag.

- [ ] **Step 5: Run, check, commit**

Run: `cargo fmt --all && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`

```bash
git add crates/core
git commit -m "feat: watts numbers and model state

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Role, screen, goldens and gallery

**Files:**
- Modify: `crates/core/src/theme.rs`, `crates/core/src/scene_model.rs`, `crates/core/src/p2/roles/mod.rs`, `crates/core/src/p2/roles/rack.rs`
- Modify: `crates/render/tests/golden.rs` (+ new PNGs in `crates/render/tests/goldens/`)
- Modify: `crates/web/src/roles.rs`, `web/src/mock/data.ts`, `scripts/role-previews.sh`; create `web/public/roles/watts.webp`
- Modify: `README.md`, `config.example.yaml`

**Interfaces:**
- Consumes: `Model::{live_watts, watts, ups}`, `WattsView`, `Slot`, `FLAT_W`, `YESTERDAY_ALPHA`, `Event::{WattsHistory, UpsNominal}` (Task 1).
- Produces: `Role::Watts`; `rack::watts(model, now) -> P2Screen`; `rack::watts_tone(w, lo, hi) -> Color`.

- [ ] **Step 1: Failing tests**

In `crates/core/src/p2/roles/rack.rs` tests add:

```rust
    #[test]
    fn watts_tones_are_relative_thirds() {
        assert_eq!(watts_tone(100.0, 100.0, 400.0), TEAL);
        assert_eq!(watts_tone(250.0, 100.0, 400.0), GREEN);
        assert_eq!(watts_tone(400.0, 100.0, 400.0), AMBER);
        assert_eq!(watts_tone(105.0, 100.0, 108.0), GREEN, "flat day");
    }

    #[test]
    fn watts_screen_states() {
        use crate::event::Event;
        let mut m = Model::new(crate::model::Thresholds::default());
        let t0 = 1_788_782_400; // 14:00 local at +2 h
        m.set_unix_now(t0);
        m.set_utc_offset_secs(7200);
        m.apply(Event::UpsNominal(900.0), 0.0);
        m.apply(Event::Mains { volts: 230.0, ups_load_pct: 12.0 }, 0.0);
        let s = watts(&m, 0.0);
        assert_eq!((s.hero.as_str(), s.unit.as_deref()), ("108", Some("W")));
        assert_eq!(s.pill, None, "no history: no peak");
        assert_eq!(
            s.card,
            Some(Card::Stats(vec![
                ("—".into(), "kWh today".into(), TEXT),
                ("—".into(), "avg W".into(), TEXT),
            ]))
        );
        let h = t0 / 3600;
        m.apply(
            Event::WattsHistory { hourly: (1..=23).map(|i| (h - i, 100.0 + i as f32)).collect() },
            0.0,
        );
        let s = watts(&m, 0.0);
        assert_eq!(s.pill, Some(("peak 114 W · 00:00".into(), TEXT2)));
        let crate::p2::ring::RingKind::Discrete(colors) = &s.ring.kind else {
            panic!("discrete ring");
        };
        assert_eq!(colors.len(), 24);
        assert_eq!(colors[14], TEXT, "current hour is white");
        assert!(colors[15].a < 255, "yesterday is dimmed");
        m.apply(
            Event::Ups { on_battery: true, low_battery: false, charge_pct: 90.0, load_pct: 12.0, runtime_secs: 3000 },
            0.0,
        );
        assert_eq!(watts(&m, 0.0).pill, Some(("On battery".into(), WARN)));
    }
```

(Import whatever the existing test module lacks: `Model`, `Card`, colour constants. `Color::with_alpha` lowers `a`; if it scales differently, assert on whatever field it changes.)

In `crates/core/src/theme.rs`, change the role-count test: rename `thirty_two_roles_with_unique_names` to `thirty_three_roles_with_unique_names`, make both `32`s `33`, and add:

```rust
        assert_eq!(Role::parse("watts"), Some(Role::Watts));
        assert_eq!(Role::Watts.icon(), "ms-bolt");
        assert_eq!(Role::Watts.title(), "WATTS");
        assert!(!Role::Watts.is_cluster() && !Role::Watts.is_sky());
        assert_eq!(Role::ALL[32], Role::Watts);
```

Run: `cargo test -p rackscreen-core` → compile errors.

- [ ] **Step 2: Role and builder**

`crates/core/src/theme.rs`: add `Watts` as the last unit variant before `Gif(u16)` (after `PortWatch`); `ALL: [Role; 33]` with `Role::Watts` appended; `title()` → `"WATTS"`; `icon()` → `"ms-bolt"`; `name()` → `"watts"`; add `("watts", Role::Watts)` wherever `parse` lists name pairs (follow `portwatch`). Do not add it to `is_cluster`.

`crates/core/src/p2/roles/mod.rs`: `Role::Watts => rack::watts(model, now),`.

`crates/core/src/scene_model.rs` `needs_data`: `Role::Watts => model.live_watts().is_none(),` (use `self.live_watts().is_none()` in that `impl Model` context).

`crates/core/src/p2/roles/rack.rs`, after `mains`:

```rust
/// A segment's colour from its watts against the day's range shown.
pub fn watts_tone(w: f32, lo: f32, hi: f32) -> Color {
    if hi - lo < crate::watts::FLAT_W {
        return GREEN;
    }
    let t = (w - lo) / (hi - lo);
    if t < 1.0 / 3.0 {
        TEAL
    } else if t < 2.0 / 3.0 {
        GREEN
    } else {
        AMBER
    }
}

pub fn watts(model: &Model, _now: Secs) -> P2Screen {
    use crate::watts::{Slot, YESTERDAY_ALPHA};
    let v = model.watts();
    let live = model.live_watts().unwrap_or(0.0);
    let mut s = P2Screen::new("WATTS", format!("{live:.0}"));
    s.unit = Some("W".into());
    let vals = v.segments.iter().flatten().map(|(w, _)| *w);
    let lo = vals.clone().fold(f32::MAX, f32::min);
    let hi = vals.fold(f32::MIN, f32::max);
    s.ring = RingSpec::discrete(
        v.segments
            .iter()
            .map(|seg| match seg {
                None => TRACK,
                Some((_, Slot::Now)) => TEXT,
                Some((w, Slot::Yesterday)) => watts_tone(*w, lo, hi).with_alpha(YESTERDAY_ALPHA),
                Some((w, Slot::Past)) => watts_tone(*w, lo, hi),
            })
            .collect(),
    );
    let ups = model.ups();
    s.pill = if ups.have && ups.on_battery {
        Some(("On battery".into(), WARN))
    } else {
        v.peak
            .map(|(w, h)| (format!("peak {w:.0} W · {h:02}:00"), TEXT2))
    };
    let dash = || "—".to_string();
    s.card = Some(Card::Stats(vec![
        (v.kwh_today.map(|k| format!("{k:.1}")).unwrap_or_else(dash), "kWh today".into(), TEXT),
        (v.avg_w.map(|a| format!("{a:.0}")).unwrap_or_else(dash), "avg W".into(), TEXT),
    ]));
    s
}
```

(Add `TRACK`, `AMBER`, `GREEN`, `TEAL` to the `use crate::theme::p2::{…}` imports of `rack.rs` as needed.)

Run: `cargo test -p rackscreen-core` → pass.

- [ ] **Step 3: Goldens**

In `crates/render/tests/golden.rs` `full_model()`, after the existing `Event::Mains { volts: 234.0, ups_load_pct: 7.0 }` apply, add (the model's clock is `UNIX` = 14:00 local there):

```rust
    m.apply(Event::UpsNominal(900.0), 0.0);
    m.apply(
        Event::Mains {
            volts: 234.0,
            ups_load_pct: 12.0,
        },
        0.0,
    );
    let h = UNIX.div_euclid(3600);
    let day = [
        96., 94., 92., 95., 101., 108., 121., 135., 118., 110., 104., 99., 97., 103., 112., 140.,
        166., 150., 128., 115., 109., 106., 104.,
    ];
    m.apply(
        Event::WattsHistory {
            hourly: (0..23).map(|i| (h - 23 + i, day[i as usize])).collect(),
        },
        0.0,
    );
```

If the second `Mains` apply changes another golden (`p2_mains`: its pill shows the UPS load), use `ups_load_pct: 7.0` in it instead and accept a 63 W hero.

Add a test:

```rust
#[test]
fn watts_on_battery() {
    let mut m = full_model();
    m.apply(
        Event::Ups {
            on_battery: true,
            low_battery: false,
            charge_pct: 64.0,
            load_pct: 12.0,
            runtime_secs: 2800,
        },
        0.0,
    );
    check("p2_watts_battery", &render(&m, Role::Watts, 120.0));
}
```

Run `cargo test -p rackscreen-render --test golden` twice (first writes `p2_watts.png`, `p2_watts_nodata.png`, `p2_watts_battery.png`). Read `crates/render/tests/goldens/p2_watts.png` and compare with `docs/superpowers/specs/assets/2026-12-01-watts-normal.png`: clock layout, white segment at 14:00 (bottom-left quadrant), dimmed 15:00–23:00, pill and card fit. Then run `cargo test --workspace`; if another golden changed because of the extra events, look at it and update only if the change is the intended one (`UPDATE_GOLDENS=1`).

- [ ] **Step 4: Web, previews, docs**

- `crates/web/src/roles.rs` `description`: `Role::Watts => "Rack power draw from the UPS, today as a 24-hour clock.",`. `group` stays `_ => "Cluster"`.
- `web/src/mock/data.ts`: after the `mains` row add `["watts", "WATTS", "Hardware", "Rack power draw from the UPS, today as a 24-hour clock."],`.
- `scripts/role-previews.sh`: append `watts` to `roles=(…)`; run `scripts/role-previews.sh` (needs `magick`; writes `web/public/roles/watts.webp` and rewrites the others identically or nearly so — commit only `watts.webp` unless others really changed).
- `README.md`: "Thirty-three roles" → "Thirty-four roles"; add a table row after `ups`:
  `| \`watts\` | NUT (upsd) or Prometheus (nut-exporter) | ring today as a 24-hour clock of hourly averages (now white, later hours yesterday's, dimmed), pill today's peak, card kWh today and average watts |`
- `config.example.yaml`: in the `# Roles:` comment add `watts` after `mains, load,` (keep the line widths).

- [ ] **Step 5: Run, check, commit**

Run: `cargo fmt --all && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cd web && npm run typecheck && npm run lint && npm run build && cd ..`

```bash
git add crates/core crates/render/tests crates/web/src/roles.rs web/src/mock/data.ts scripts/role-previews.sh web/public/roles/watts.webp README.md config.example.yaml
git commit -m "feat: watts role

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Prometheus history, nominal watts and demo data

**Files:**
- Modify: `crates/sources/src/prometheus.rs`
- Modify: `crates/sources/src/fake.rs`

**Interfaces:**
- Consumes: `Event::{WattsHistory, UpsNominal}` (Task 1).
- Produces: `pub fn watts_hourly(load: &[(i64, f64)], nominal_w: f64) -> Vec<(i64, f32)>` (sample at `T` = mean over the hour ending at `T` → `(T / 3600 - 1, watts)`; loads above 1.0 are percent and divided by 100; non-finite or negative dropped).

- [ ] **Step 1: Failing test**

In `prometheus.rs` tests:

```rust
    #[test]
    fn watts_hourly_labels_the_hour_that_ended_and_scales() {
        let h = 1_788_782_400 / 3600;
        let m = vec![
            (h * 3600, 0.12),
            ((h + 1) * 3600, 12.0),
            ((h + 2) * 3600, f64::NAN),
            ((h + 3) * 3600, -0.5),
        ];
        assert_eq!(watts_hourly(&m, 900.0), vec![(h - 1, 108.0), (h, 108.0)]);
        assert!(watts_hourly(&m, 0.0).is_empty(), "no nominal, no watts");
    }
```

Run: `cargo test -p rackscreen-sources watts_hourly` → compile error.

- [ ] **Step 2: Implement**

```rust
const Q_UPS_NOMINAL: &str = "max(nut_real_power_nominal_watts)";
const Q_LOAD_HOURLY: &str = "avg(avg_over_time(nut_load[1h]))";

/// Hourly rack watts from `avg_over_time(nut_load[1h])` samples taken at
/// whole hours: a sample at `T` is the hour ending at `T`.
pub fn watts_hourly(load: &[(i64, f64)], nominal_w: f64) -> Vec<(i64, f32)> {
    if !(nominal_w.is_finite() && nominal_w > 0.0) {
        return Vec::new();
    }
    load.iter()
        .filter(|(_, v)| v.is_finite() && *v >= 0.0)
        .map(|(ts, v)| {
            let frac = if *v > 1.0 { v / 100.0 } else { *v };
            (ts.div_euclid(3600) - 1, (frac * nominal_w) as f32)
        })
        .collect()
}
```

In `hourly_prefill`, after the mains block:

```rust
    if let Some(nominal) = parse_scalar(&query(t, Q_UPS_NOMINAL).await?) {
        let hour_end = end.div_euclid(3600) * 3600;
        let mut watts = watts_hourly(
            &parse_matrix_ts(&query_range(t, Q_LOAD_HOURLY, hour_end - 23 * 3600, hour_end, 3600).await?),
            nominal,
        );
        // the current hour so far, once it has a minute of samples
        let elapsed = end - hour_end;
        if elapsed >= 60 {
            let q = format!("avg(avg_over_time(nut_load[{elapsed}s]))");
            if let Some(v) = parse_scalar(&query(t, &q).await?) {
                if let Some(w) = watts_hourly(&[(hour_end + 3600, v)], nominal).first() {
                    watts.push(*w);
                }
            }
        }
        if !watts.is_empty() {
            out.push(Event::WattsHistory { hourly: watts });
        }
    }
```

In the mains block of the regular poll (where `Event::Mains` is pushed), after the `out.push(match … )`:

```rust
    if let Some(n) = parse_scalar(&query(t, Q_UPS_NOMINAL).await?) {
        out.push(Event::UpsNominal(n as f32));
    }
```

- [ ] **Step 3: Fake source**

In `fake.rs`, next to `mains_history`:

```rust
    fn watts_history(&self) -> Event {
        let hour = self.unix_now().div_euclid(3600);
        Event::WattsHistory {
            hourly: (0..23)
                .map(|i| (hour - 23 + i, 100.0 + 30.0 * ((i as f32) / 4.0).sin().abs()))
                .collect(),
        }
    }
```

and in the start-up list where `self.mains_history()` is emitted, add `Event::UpsNominal(900.0)` and `self.watts_history()` right after it. Extend the existing fake test that checks the start-up events (the one asserting a `Mains` event near `234.0`) with `assert!(evs.iter().any(|e| matches!(e, Event::WattsHistory { .. })))` (use that test's variable name).

- [ ] **Step 4: Run, check, try it, commit**

Run: `cargo fmt --all && cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings`.
Optional by eye: `cargo run --features sim -- run --sim` with a screen listing `watts` (check the exact `--features` name in the root `Cargo.toml`).

```bash
git add crates/sources
git commit -m "feat: watts history and nominal from Prometheus, demo data

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Finally delete the untracked mockup helper `crates/render/examples/watts_mock.rs` (never committed).

---

## Spec coverage

| Spec section | Task |
|---|---|
| 1 What it shows | 2 (builder), 1 (kWh, avg, peak) |
| 2 The ring | 1 (`watts_view`), 2 (`watts_tone`, ring) |
| 3 Data | 1 (model, sampling, fallback), 3 (Prometheus, fake) |
| 4 States | 1 (no history → `None`s), 2 (no-data rule, battery pill) |
| 5 Wiring | 2 |
| 6 Testing | 1, 2, 3 |

`watts` is not a cluster role (no "connecting" screen when the k8s API is down), because upsd feeds it without the cluster; the spec says so in section 5.
