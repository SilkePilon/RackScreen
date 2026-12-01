//! The watts role's numbers: today on a 24-hour clock (spec 2026-12-01).

use crate::history::Hourly;

/// Under this spread (W) every segment gets the middle colour.
pub const FLAT_W: f32 = 10.0;
/// After local midnight, avg W shows the live watts for this long.
pub const EARLY_SECS: i64 = 300;
/// Live samples before the current hour's own mean replaces the history value.
/// Samples arrive at about 1.5 Hz from upsd (≈20 s for 30) and every 5 s from
/// the Prometheus fallback (≈150 s).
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

pub fn watts_view(
    hourly: &Hourly,
    live_w: Option<f32>,
    unix_now: i64,
    utc_offset_secs: i32,
) -> WattsView {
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
        return WattsView {
            segments,
            kwh_today: None,
            avg_w: None,
            peak: None,
        };
    }
    let frac = (unix_now - now_h * 3600) as f32 / 3600.0;
    let wh: f32 = today
        .iter()
        .map(|(h, w)| if *h == now_h { w * frac } else { *w })
        .sum();
    let kwh = wh / 1000.0;
    // hours of today with a value: whole past hours plus the elapsed part of now
    let covered_h: f32 = today
        .iter()
        .map(|(h, _)| if *h == now_h { frac } else { 1.0 })
        .sum();
    let elapsed = unix_now - midnight;
    let avg_w = if elapsed < EARLY_SECS {
        live_w
    } else if covered_h > 0.0 {
        Some(wh / covered_h)
    } else {
        None
    };
    let peak = today
        .iter()
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(h, w)| (*w, clock(*h) as u8));
    WattsView {
        segments,
        kwh_today: Some(kwh),
        avg_w,
        peak,
    }
}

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
        let pairs = [
            (now_h - 3, 500.0),
            (now_h - 2, 100.0),
            (now_h - 1, 300.0),
            (now_h, 200.0),
        ];
        let v = watts_view(&hist(&pairs), Some(210.0), now, 0);
        // 100 + 300 + 200 * 0.5 = 500 Wh (yesterday's 23:00 is not today)
        assert!(
            (v.kwh_today.unwrap() - 0.5).abs() < 1e-4,
            "{:?}",
            v.kwh_today
        );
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
        let v = watts_view(
            &hist(&[(now_h - 1, 90.0), (now_h, 400.0)]),
            Some(410.0),
            now,
            0,
        );
        assert_eq!(v.peak, Some((400.0, 0)));
        assert_eq!(v.avg_w, Some(410.0), "first 5 minutes show the live watts");
    }

    #[test]
    fn avg_covers_only_hours_with_a_value() {
        // 10:30, offset 0, after a restart: today has 09:00 and the current hour,
        // plus one of yesterday's hours
        let midnight = NOON - 12 * H;
        let now = midnight + 10 * H + 1800;
        let now_h = now / H;
        let pairs = [(now_h - 20, 999.0), (now_h - 1, 200.0), (now_h, 100.0)];
        let v = watts_view(&hist(&pairs), Some(100.0), now, 0);
        // kWh: only known hours, 200 + 100 * 0.5 = 250 Wh
        assert!(
            (v.kwh_today.unwrap() - 0.25).abs() < 1e-4,
            "{:?}",
            v.kwh_today
        );
        // avg: 250 Wh over the 1.5 h covered, not over 10.5 h since midnight
        assert!(
            (v.avg_w.unwrap() - 250.0 / 1.5).abs() < 1e-3,
            "{:?}",
            v.avg_w
        );
        // at the start of an hour with no earlier hour of today, nothing is covered
        let now = midnight + 5 * H;
        let now_h = now / H;
        let v = watts_view(
            &hist(&[(now_h - 10, 90.0), (now_h, 100.0)]),
            Some(100.0),
            now,
            0,
        );
        assert_eq!(v.avg_w, None);
    }

    #[test]
    fn hourly_get() {
        let h = hist(&[(10, 1.0), (12, 3.0)]);
        assert_eq!(h.get(12), Some(3.0));
        assert_eq!(h.get(11), None);
    }

    #[test]
    fn negative_offset_maps_clock_hours() {
        // 12:00 UTC at -5 h is 07:00 local; local midnight is 05:00 UTC
        let now_h = NOON / H;
        let pairs = [(now_h - 1, 61.0), (now_h - 7, 70.0), (now_h - 8, 80.0)];
        let v = watts_view(&hist(&pairs), Some(50.0), NOON, -18_000);
        assert_eq!(v.segments[7], Some((50.0, Slot::Now)));
        assert_eq!(v.segments[6], Some((61.0, Slot::Past)));
        assert_eq!(v.segments[0], Some((70.0, Slot::Past)));
        assert_eq!(v.segments[23], Some((80.0, Slot::Yesterday)));
    }
}
