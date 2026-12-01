# Watts screen: design

Date: 2026-12-01. Status: approved in brainstorming, awaiting spec review.

A new role, `watts`, showing how much power the rack draws right now. The ring
shows today's day as a clock: one segment per hour, coloured by how much was
drawn. Until now watts only appeared on the outage takeover panel and as
"UPS load %" in the mains pill.

Mockups (real renders with the P2 renderer, design "H"):
- `assets/2026-12-01-watts-normal.png`: normal day
- `assets/2026-12-01-watts-busy.png`: the current hour is the peak
- `assets/2026-12-01-watts-batt.png`: on battery

Rejected in brainstorming: UPS gauge, 24 h line, hourly bars, mains-style
bands, headroom bar (designs A–D, F), a rolling ring with the newest hour last,
fixed watt thresholds, and a brightened own-colour current hour (G).

## 1. What it shows

| Part | Content |
|---|---|
| Icon | `ms-bolt` (already in the assets) |
| Hero | live rack draw, whole watts, unit `W` |
| Ring | 24 segments (`RingSpec::discrete`), clock layout, section 2 |
| Pill | `peak 238 W · 14:00`, colour `TEXT2`; `On battery` in `WARN` while the UPS is on battery |
| Card | `Card::Stats`: `2.4` / `kWh today` and `109` / `avg W` |

- **Peak:** the highest hourly average of today, current hour included. The time
  is that hour's start, local time, `HH:00`.
- **kWh today:** finished hours of today (their average W × 1 h) plus the
  current hour's average W × the fraction of the hour elapsed, divided by 1000,
  one decimal.
- **avg W:** kWh today × 1000 ÷ the time today's hours with a value cover
  (whole earlier hours with a value plus the elapsed part of the current hour
  when it has one), whole watts; gaps (e.g. after a restart) do not dilute it.
  When nothing is covered it is unknown (`—`). Shortly after midnight (under
  5 min elapsed) it shows the live watts.
- Title text is `WATTS` (not drawn, kept for tests like the other roles).

## 2. The ring

- Segment `i` is the local clock hour `i` (00:00 to 23:00), in the ring's own
  clockwise order starting at the top (after the icon gap), like a clock face.
- Hours before the current hour: today's average for that hour.
- The current hour: drawn in `TEXT` (white), whatever its value.
- Hours after the current hour: yesterday's average for that hour, its colour at
  alpha 0.45.
- Colour of a segment from its watts `w`, relative to the 24 values shown
  (min and max over the segments that have a value, the current hour included):
  `t = (w - min) / (max - min)`; `t < 1/3` → `TEAL`, `t < 2/3` → `GREEN`,
  else `AMBER`. When `max - min < 10 W` every segment is `GREEN`.
- An hour without a value is drawn in `TRACK`.

## 3. Data

**Live watts** (hero, current hour):
1. Preferred: upsd through the power controller, as the `ups` role already gets
   it (`Event::UpsNut`, `UpsReading::load_w()`: load % × `ups.realpower.nominal`).
2. Fallback when upsd is not live (`ups_from_nut()` false): Prometheus
   `Event::Mains { ups_load_pct, .. }` / 100 × the nominal watts from a new Prometheus
   query `max(nut_real_power_nominal_watts)` (polled with the mains query).
   Without a nominal value from either source there are no live watts. The
   fallback counts only while its feed is live, the same rule as the `mains`
   role: the Prometheus link is up and the mains exporter is not missing.
   Otherwise there are no live watts (the role waits for data) and Mains
   readings are not watts samples.

**History:** in the existing hourly refresh (`hourly_prefill` in
`crates/sources/src/prometheus.rs`, the one feeding `MainsHistory`), one more
range query:

```
avg(avg_over_time(nut_load[1h])) * max(nut_real_power_nominal_watts)
```

over the last 25 hours at a 3600 s step, evaluated at whole hours, so each sample
at time `T` is the average over the hour ending at `T`. It becomes
`Event::WattsHistory { hourly: Vec<(i64, f32)> }` with `(hour start unix, watts)`
(hour start = `T - 3600`), oldest first. It is re-run every
`HOURLY_REFRESH_SECS` like the others.

**Current hour:** the model keeps a running mean of the live watts since the
current hour started (reset when the hour changes). When it has fewer than
30 live samples (about one minute) and history holds a sample for this hour
(Prometheus's partial hour after a restart), it uses that sample.

**Model:** `WattsState { live_w: Option<f32>, hourly: Vec<(i64, f32)>,
hour_sum, hour_n, hour_start, have }` with a pure function
`watts_view(state, unix_now, utc_offset) -> WattsView { segments: [Option<(f32, Slot)>; 24], kwh_today, avg_w, peak: Option<(f32, u8)> }`,
where `Slot` is `Past`, `Now` or `Yesterday`. The role builder only draws a
`WattsView`. Local time uses the model's existing clock and offset (the sky
roles use them).

## 4. States

- **No live watts** (neither source): the normal no-data screen ("Waiting"), like
  other roles.
- **Live watts, no history:** ring all `TRACK` except the white current hour,
  hero shows the watts, card `—` / `—`, pill hidden.
- **On battery:** pill `On battery` (`WARN`); everything else unchanged.
- During an outage takeover the role is not shown anyway (takeover wins).

## 5. Wiring

- `Role::Watts` in `crates/core/src/theme.rs`: name `watts`, title `WATTS`,
  icon `ms-bolt`, listed with `mains` in the web gallery, appended last in
  `Role::ALL`. Not a cluster role (`is_cluster` false, unlike `ups` and
  `mains`): upsd feeds it without the cluster, so it never shows the
  "connecting" screen.
- No-data rule in `scene_model.rs`: needs live watts.
- Role builder `watts()` in `crates/core/src/p2/roles/rack.rs` next to `mains`.
- Fake source: demo history and live watts, also on the `u` UPS toggle.
- Web: role description in `crates/web/src/roles.rs`
  ("Rack power draw from the UPS, today as a 24-hour clock."), the mock role
  list in `web/src/mock/data.ts`, the gallery preview `web/public/roles/watts.webp`
  via `scripts/role-previews.sh`.
- README: role list and count.

## 6. Testing

- `watts_view`: clock mapping (current hour, past, yesterday), across midnight
  and with a non-zero UTC offset; kWh with a partial hour; avg W including the
  under-5-minutes rule; peak includes the current hour; colour thirds, flat day
  and missing hours.
- Model: live upsd watts win over the Prometheus fallback; the hour reset; the
  under-30-samples rule; `WattsHistory` replaces the history.
- Prometheus parsing of the new query (fixture matrix → hourly samples).
- Goldens: `p2_watts`, `p2_watts_battery`, `p2_watts_nodata`, plus the role in
  `every_role_normal`.
