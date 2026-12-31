//! New Year's Eve, across every panel: the last minute of the year and the
//! party after it. A snowy square under the city, a clock tower on the first
//! screen and a giant rocket on the last. A spark eats its way along the fuse
//! from one to the other while the seconds count down in between. For the last
//! ten the city goes dark and one huge number slams onto every panel, over
//! turning rays; the rocket lifts off at three. At midnight a white flash, and
//! the panels spell the new year, one digit each, under fireworks and confetti.
//!
//! Not one of `SHOWS`: it has its own moment and never joins the rotation.

use super::fireworks::{self, Kind, Shell};
use super::fx::{blend, glow, line, mix, on, put, shake, stage_at, stage_x, tint, vgrad};
use super::world::{js_round, rnd, Layout, World, WorldFrame, PANEL_W, WORLD_H};
use super::ShowDef;
use crate::p2::font::{font, FontId};
use std::f64::consts::PI;

/// Seconds of countdown before midnight.
pub const COUNTDOWN: f64 = 60.0;
/// Seconds of party after midnight.
pub const PARTY: f64 = 300.0;

/// The real one: the last minute and five minutes of party.
pub static SHOW: ShowDef = ShowDef {
    id: ID,
    name: NAME,
    secs: COUNTDOWN + PARTY,
    draw: draw_undated,
};
/// To look at beforehand: the last minute and a taste of the party.
pub static PREVIEW: ShowDef = ShowDef {
    id: ID,
    name: NAME,
    secs: COUNTDOWN + 40.0,
    draw: draw_undated,
};
pub const ID: &str = "new-year";
const NAME: &str = "New Year";

/// Where the plaza starts.
const GROUND: i32 = 41;
/// The fuse lies along this row.
const FUSE_Y: f64 = 44.0;
/// The last ten seconds.
const T_TEN: f64 = COUNTDOWN - 10.0;
/// The spark reaches the rocket.
const T_LIT: f64 = T_TEN;
/// The rocket leaves.
const T_LIFT: f64 = COUNTDOWN - 3.0;

/// The digits' colours: `[lit edge, top, bottom]`.
type Ink = [u32; 3];
const GOLD: Ink = [0xfffbe0, 0xffd860, 0xf08a28];
const OUTLINE: u32 = 0x14081e;
/// One per number, from ten to one.
const TEN: [Ink; 10] = [
    [0xe8ffff, 0x7ae8ff, 0x2a8ae0],
    [0xe4f4ff, 0x7ac0ff, 0x3a62e8],
    [0xf0ecff, 0xa89aff, 0x5a42e0],
    [0xf8ecff, 0xd08aff, 0x8a3ae0],
    [0xffeaff, 0xff8af0, 0xc030c0],
    [0xffeaf4, 0xff7ab8, 0xd82a7a],
    [0xffeee8, 0xff8a6a, 0xe03a3a],
    [0xfff4e0, 0xffb050, 0xf06a20],
    [0xfffbe0, 0xffe060, 0xf0a020],
    [0xffffff, 0xfff6c8, 0xffc848],
];

fn draw_undated(g: &mut World, f: u32, t: f64) {
    draw(g, f, t, 2027);
}

/// The show with `year` as the new year, like `shows::render`.
pub fn render(layout: Layout, t: f64, year: i32) -> WorldFrame {
    let f = (t.max(0.0) * super::FPS).floor();
    let mut frame = WorldFrame::new(layout.width());
    let mut g = World {
        frame: &mut frame,
        layout,
    };
    draw(&mut g, f as u32, f / super::FPS, year);
    frame
}

fn draw(g: &mut World, f: u32, t: f64, year: i32) {
    if t < COUNTDOWN {
        countdown(g, f, t);
    } else {
        party(g, f, t - COUNTDOWN, year);
    }
}

// --- the last minute ---------------------------------------------------------

fn countdown(g: &mut World, f: u32, t: f64) {
    // from calm to breathless
    let k = t / COUNTDOWN;
    square(g, f, t, &[], 0.0);
    fuse(g, f, t);
    let last = t >= T_TEN;
    if last {
        dusk(g, t);
    }
    if t < T_LIFT {
        rocket(g, f, t);
    }
    crowd(g, t, 0.15 + 0.85 * k * k, 0.0);
    snow(g, t);
    if last {
        ten(g, t);
        // up it goes, past the number
        if t >= T_LIFT {
            rocket(g, f, t);
        }
    } else {
        seconds(g, t);
    }
}

/// Sky, city, clock tower and the snowy square. `hop` moves the hands past
/// midnight at the party.
fn square(g: &mut World, f: u32, t: f64, bursts: &[Shell], hop: f64) {
    fireworks::sky(g, t, bursts);
    fireworks::skyline(g, f, t, bursts);
    let w = g.w();
    vgrad(
        g,
        &[0x8a96c8, 0x66709f, 0x474d7a, 0x2c2f56, 0x1c1c3a],
        0,
        w,
        fireworks::HZ,
        WORLD_H as i32,
    );
    // drifts against the houses
    for x in 0..w {
        let xf = x as f64;
        let top = fireworks::HZ - js_round(1.2 + (xf * 0.13).sin() + (xf * 0.047 + 1.0).sin());
        for y in top..fireworks::HZ + 2 {
            put(g, if y == top { 0xdfe8ff } else { 0xa9b4de }, x, y);
        }
    }
    // the fireworks on the snow
    for s in bursts {
        let k = s.flash();
        if k > 0.05 {
            for y in GROUND - 4..WORLD_H as i32 {
                for x in js_round(s.x) - 34..=js_round(s.x) + 34 {
                    let d = (x as f64 - s.x).abs() / 34.0;
                    blend(g, s.col[1], x, y, 0.34 * k * (1.0 - d));
                }
            }
        }
    }
    lamps(g);
    tower(g, t, hop);
}

fn lamps(g: &mut World) {
    for i in 0..g.layout.panels {
        for dx in [9.0, 51.0] {
            // the first and the last screen have the tower and the rocket
            if (i == 0 && dx > 30.0) || (i > 0 && i + 1 == g.layout.panels) {
                continue;
            }
            let x = g.px0(i) as f64 + dx;
            g.p(0x14142a, x, 32.0, 1, 12);
            g.p(0xffe0a0, x - 1.0, 30.0, 3, 2);
            g.p(0xf4f8ff, x - 1.0, 29.0, 3, 1);
            glow(g, 0xffc060, x, 31.0, 8.0, 0.55);
            glow(g, 0xffc060, x, 44.0, 9.0, 0.22);
        }
    }
}

/// The clock tower; its hands are on the last minute, and the thin one runs.
fn tower(g: &mut World, t: f64, hop: f64) {
    let cx = g.px0(0) as f64 + 30.0;
    // spire, roof, shaft
    for i in 0..9 {
        let half = i / 2;
        g.p(0x2c3460, cx - half as f64, i as f64, 2 * half + 1, 1);
        put(g, 0xdfe8ff, js_round(cx) - half, i);
    }
    put(g, 0xffe080, js_round(cx), 0);
    g.p(0x1c1c38, cx - 11.0, 9.0, 23, 36);
    g.p(0x2a2b50, cx - 9.0, 9.0, 19, 35);
    g.p(0x383a66, cx - 9.0, 9.0, 3, 35);
    g.p(0xdfe8ff, cx - 12.0, 8.0, 25, 1);
    g.p(0xdfe8ff, cx - 12.0, 31.0, 25, 1);
    g.p(0x14142a, cx - 12.0, 32.0, 25, 1);
    // the door and two windows
    g.p(0x0e0e20, cx - 2.0, 38.0, 5, 7);
    for dx in [-6.0, 5.0] {
        g.p(0xffd080, cx + dx, 35.0, 2, 3);
    }
    // the face
    let (x, y) = (cx, 20.0);
    glow(g, 0xffe0a0, x, y, 17.0, 0.55);
    g.disc(0xc89a48, x, y, 9);
    g.disc(0xfff4d6, x, y, 8);
    for k in 0..12 {
        let a = k as f64 / 12.0 * PI * 2.0;
        let c = if k % 3 == 0 { 0x4a3030 } else { 0xb89a78 };
        put(
            g,
            c,
            js_round(x + a.sin() * 7.0),
            js_round(y - a.cos() * 7.0),
        );
    }
    // minutes past eleven, in turns of the dial
    let minutes = 59.0 + (t + hop) / 60.0;
    let hand = |g: &mut World, c: u32, turn: f64, len: f64| {
        let a = turn * PI * 2.0;
        line(g, c, x, y, x + a.sin() * len, y - a.cos() * len);
    };
    hand(g, 0x3a2030, (11.0 + minutes / 60.0) / 12.0, 4.0);
    hand(g, 0x3a2030, minutes / 60.0, 6.5);
    hand(g, 0xe0403a, (t + hop).floor() / 60.0, 7.0);
    put(g, 0x3a2030, js_round(x), js_round(y));
}

/// Where the giant rocket stands: the last panel's middle.
fn pad(g: &World) -> (f64, f64) {
    (
        g.panel(g.layout.panels.saturating_sub(1)) as f64 + 30.0,
        46.0,
    )
}

/// The fuse in the snow, burning from the first screen to the rocket.
fn fuse(g: &mut World, f: u32, t: f64) {
    let last = g.layout.panels.saturating_sub(1);
    let (from, to) = (stage_at(g, 0, 6.0), stage_at(g, last, 30.0));
    let v = from + (to - from) * (t / T_LIT).min(1.0);
    let row = |x: f64| FUSE_Y + (x * 0.11).sin() * 0.9;
    let x = stage_x(g, v);
    let end = stage_x(g, to);
    for xx in js_round(stage_x(g, from))..=js_round(end) {
        let y = js_round(row(xx as f64));
        if (xx as f64) < x {
            // burnt: a scorched line with a few embers behind the spark
            put(g, 0x24223e, xx, y);
            let age = x - xx as f64;
            if age < 16.0 && rnd(xx as f64 + (f / 2) as f64 * 7.0) > 0.35 + age / 26.0 {
                put(g, 0xff7a30, xx, y);
            }
        } else {
            put(g, if xx % 3 == 0 { 0xf0c088 } else { 0xb8763e }, xx, y);
            put(g, 0x3a3658, xx, y + 1);
        }
    }
    if t >= T_LIT {
        return;
    }
    let y = row(x);
    glow(g, 0xffa030, x, y, 13.0, 0.75);
    glow(g, 0xfff0b0, x, y, 5.0, 0.9);
    for k in 0..14 {
        let s = (f * 17 + k) as f64;
        let (a, r) = (-PI * rnd(s), 1.5 + rnd(s + 0.5) * 8.0);
        let c = [0xffffff, 0xffe890, 0xffb040][k as usize % 3];
        put(
            g,
            c,
            js_round(x + a.cos() * r),
            js_round(y + a.sin() * r * 0.8),
        );
    }
    g.disc(0xffffff, x, y, 1);
    // smoke from where it was
    for k in 0..9 {
        let up = (t * 5.0 + k as f64 * 1.3) % 11.0;
        let sx = x - 2.0 - up * 0.9 + (up + k as f64).sin();
        blend(
            g,
            0xb8bce0,
            js_round(sx),
            js_round(y - 1.0 - up),
            0.4 * (1.0 - up / 11.0),
        );
    }
}

/// The big one: striped, on its stick, waiting for the spark.
fn rocket(g: &mut World, f: u32, t: f64) {
    let (px, py) = pad(g);
    let up = (t - T_LIFT).max(0.0);
    let lift = if t < T_LIFT {
        0.0
    } else {
        6.0 * up + 22.0 * up * up
    };
    let lit = t >= T_LIT;
    let rattle = if lit && t < T_LIFT + 1.0 {
        (rnd(f as f64) - 0.5) * (0.8 + (t - T_LIT) * 0.22)
    } else {
        0.0
    };
    let (x, y) = (px + rattle, py - lift);
    // smoke rolls over the snow once it is lit
    if lit {
        let on = ((t - T_LIT) / 7.0).min(1.0);
        for k in 0..26 {
            let kf = k as f64;
            let age = (t * 0.9 + rnd(kf)) % 1.0;
            let side = (rnd(kf + 9.0) - 0.5) * 2.0;
            let r = 1.5 + age * 5.0;
            let (sx, sy) = (
                px + side * (4.0 + age * 24.0),
                py + 3.0 - age * 5.0 * rnd(kf + 3.0),
            );
            puff(g, sx, sy, r, 0.5 * on * (1.0 - age));
        }
    }
    // the stick, then the body
    g.p(0x8a6a48, x + 5.0, y - 14.0, 1, 18);
    for r in 0..18 {
        let c = if (r + 3) / 4 % 2 == 0 {
            0xe8384a
        } else {
            0xf8f0f0
        };
        g.p(c, x - 4.0, y - 19.0 + r as f64, 9, 1);
        g.p(mix(c, 0x1a0a2a, 0.35), x + 3.0, y - 19.0 + r as f64, 2, 1);
        g.p(mix(c, 0xffffff, 0.45), x - 3.0, y - 19.0 + r as f64, 1, 1);
    }
    for r in 0..8 {
        let half = (r + 1) / 2 + if r > 5 { 1 } else { 0 };
        g.p(
            0xffc840,
            x - half as f64,
            y - 27.0 + r as f64,
            2 * half + 1,
            1,
        );
        put(g, 0xfff4c0, js_round(x) - half + 1, js_round(y) - 27 + r);
    }
    g.p(0x5a4a7a, x - 5.0, y - 1.0, 11, 2);
    for (dx, h) in [(-7.0, 4), (-6.0, 6), (5.0, 6), (6.0, 4)] {
        g.p(0x3a62c8, x + dx, y - 3.0 - h as f64 / 2.0, 2, h);
    }
    if !lit {
        return;
    }
    // the flame: a hiss that grows, then a column
    let power = if t < T_LIFT {
        ((t - T_LIT) / 7.0).min(1.0)
    } else {
        2.4
    };
    let len = (3.0 + 7.0 * power + rnd(f as f64 * 1.7) * 3.0) as i32;
    for j in 0..len {
        let u = j as f64 / len as f64;
        let half = ((1.0 - u) * (1.4 + power)).round() as i32;
        let c = if u < 0.3 {
            0xffffff
        } else if u < 0.6 {
            0xffe070
        } else {
            0xff7a30
        };
        g.p(c, x - half as f64, y + 1.0 + j as f64, 2 * half + 1, 1);
    }
    glow(
        g,
        0xffa040,
        x,
        y + 4.0,
        12.0 + 8.0 * power,
        0.5 * power.min(1.4),
    );
    if t >= T_LIFT {
        for k in 0..16 {
            let kf = k as f64;
            let sy = y + 12.0 + kf * 3.0;
            puff(g, px + (kf * 1.9 + t).sin() * 2.0, sy, 2.5 + kf * 0.3, 0.5);
        }
    }
}

fn puff(g: &mut World, cx: f64, cy: f64, r: f64, k: f64) {
    let ri = r.ceil() as i32;
    for j in -ri..=ri {
        for i in -ri..=ri {
            let d = ((i * i + j * j) as f64).sqrt() / r;
            if d < 1.0 {
                blend(
                    g,
                    0xd8d4ec,
                    js_round(cx) + i,
                    js_round(cy) + j,
                    k * (1.0 - d * d),
                );
            }
        }
    }
}

const COATS: [u32; 7] = [
    0x7a2a4a, 0x2a4a7a, 0x2f6a5a, 0x8a5a2a, 0x5a3a7a, 0x384060, 0x9a3a34,
];
const HATS: [u32; 5] = [0xe8485a, 0x4ab0e0, 0xf0c040, 0xe8e8f4, 0x58c078];

/// People in their winter coats along the bottom. `joy` (0..1) is how high
/// they jump and how many arms are up; `party` how many hold a sparkler.
fn crowd(g: &mut World, t: f64, joy: f64, party: f64) {
    let n = g.w() / 6;
    for i in 0..n {
        let fi = i as f64;
        let x = fi * 6.0 + rnd(fi + 60.0) * 3.0;
        let back = i % 2 == 0;
        let base = if back { 58.0 } else { 62.0 };
        let hop = ((t * (3.0 + joy * 5.0) + rnd(fi + 61.0) * 6.3).sin()).max(0.0) * joy * 3.0;
        let y = base - 9.0 - hop;
        let coat = COATS[(rnd(fi + 62.0) * 7.0) as usize % 7];
        let coat = mix(coat, 0x0c0c22, if back { 0.45 } else { 0.15 });
        let arms = rnd(fi + 63.0) < joy;
        if arms {
            for dx in [-1.0, 4.0] {
                g.p(coat, x + dx, y - 1.0, 1, 5);
                put(g, 0xe8b090, js_round(x + dx), js_round(y - 2.0));
            }
        }
        g.p(coat, x, y + 3.0, 4, 9);
        g.p(coat, x - 1.0, y + 4.0, 6, 8);
        g.p(0xd8a080, x, y, 4, 3);
        g.p(HATS[i as usize % 5], x, y - 1.0, 4, 2);
        put(g, 0xffffff, js_round(x) + 1, js_round(y) - 2);
        if arms && rnd(fi + 64.0) < party {
            let (sx, sy) = (x + 4.0, y - 4.0);
            glow(g, 0xffd070, sx, sy, 4.0, 0.6);
            for k in 0..4 {
                let s = fi * 7.0 + k as f64 + (t * 12.0).floor() * 3.0;
                let (a, r) = (rnd(s) * PI * 2.0, 1.0 + rnd(s + 0.3) * 2.0);
                put(
                    g,
                    0xfff4c0,
                    js_round(sx + a.cos() * r),
                    js_round(sy + a.sin() * r),
                );
            }
        }
    }
}

fn snow(g: &mut World, t: f64) {
    let (w, h) = (g.w() as f64, WORLD_H as f64);
    for i in 0..g.spread(60) {
        let fi = i as f64;
        let near = i % 3 == 0;
        let v = if near { 9.0 } else { 5.0 } + rnd(fi + 80.0) * 3.0;
        let y = (rnd(fi + 81.0) * h + t * v) % h;
        let x = (rnd(fi + 82.0) * w + (t * 0.8 + fi).sin() * 2.5 + t * 1.5) % w;
        blend(
            g,
            0xffffff,
            js_round(x),
            js_round(y),
            if near { 0.85 } else { 0.45 },
        );
    }
}

/// 60 to 11, a digit on each of the two middle panels, or the whole number on
/// every panel when there are not four.
fn seconds(g: &mut World, t: f64) {
    let left = (COUNTDOWN - t).ceil() as u32;
    let e = t.fract();
    // a small beat on every second
    let beat = 1.0 + 0.16 * (1.0 - e / 0.25).max(0.0);
    let ink = [GOLD[0], GOLD[1], mix(GOLD[2], 0xe03050, t / T_TEN * 0.7)];
    if g.layout.panels >= 4 {
        let digits = format!("{left:02}");
        for (p, d) in [(1, &digits[..1]), (2, &digits[1..])] {
            lettering(g, p, d, 24.0, 47.0 * beat, ink, None);
        }
    } else {
        for p in 0..g.layout.panels {
            let text = left.to_string();
            lettering(g, p, &text, 20.0, 30.0 * beat, ink, None);
        }
    }
}

/// The square goes dark for the last ten.
fn dusk(g: &mut World, t: f64) {
    let k = ((t - T_TEN) / 0.5).clamp(0.0, 1.0);
    tint(g, 0x07031a, 0.62 * k);
}

/// Ten to one, on every panel at once.
fn ten(g: &mut World, t: f64) {
    let left = ((COUNTDOWN - t).ceil() as usize).clamp(1, 10);
    let e = t.fract();
    let ink = TEN[10 - left];
    let turn = t * 0.5 + (10 - left) as f64 * 0.7;
    for p in 0..g.layout.panels {
        rays(g, p, ink[1], turn, 0.13 + 0.02 * (10 - left) as f64);
        // the shockwave
        let (cx, cy) = (g.px0(p) as f64 + 30.0, 28.0);
        for (dr, k) in [(0.0, 0.9), (-1.0, 0.6), (-3.0, 0.3)] {
            let r = 14.0 + e * 62.0 + dr;
            wave(g, p, cx, cy, r, ink[1], k * (1.0 - e));
        }
    }
    // "10" is wide: it has less room to come from
    let (px, from) = if left == 10 {
        (42.0, 0.35)
    } else {
        (58.0, 1.1)
    };
    let px = px * (1.0 + from * (1.0 - e / 0.22).max(0.0).powi(2) - 0.05 * e);
    let text = left.to_string();
    for p in 0..g.layout.panels {
        lettering(g, p, &text, 29.0, px, ink, None);
    }
    if e < 0.08 {
        tint(g, ink[0], 0.35);
    } else if e < 0.33 {
        let d = if left <= 3 { 2 } else { 1 };
        let s = (t * super::FPS).floor() as i32;
        shake(
            g,
            [d, -d, 0][s.rem_euclid(3) as usize],
            [0, d, -d][s.rem_euclid(3) as usize],
        );
    }
}

/// Turning beams from the middle of panel `p`.
fn rays(g: &mut World, p: u32, c: u32, turn: f64, k: f64) {
    let x0 = g.px0(p);
    for y in 0..WORLD_H as i32 {
        for x in 0..PANEL_W as i32 {
            let (dx, dy) = (x as f64 - 30.0, y as f64 - 28.0);
            let a = (dy.atan2(dx) / PI * 7.0 + turn).rem_euclid(2.0);
            let d = (dx * dx + dy * dy).sqrt() / 40.0;
            if a < 1.0 {
                blend(g, c, x0 + x, y, k * (0.4 + d).min(1.0));
            }
        }
    }
}

/// A ring that stays on panel `p`.
fn wave(g: &mut World, p: u32, cx: f64, cy: f64, r: f64, c: u32, k: f64) {
    let x0 = g.px0(p);
    let n = (r * 7.0) as i32;
    for i in 0..n {
        let a = i as f64 / n as f64 * PI * 2.0;
        let (x, y) = (js_round(cx + a.cos() * r), js_round(cy + a.sin() * r));
        if (x0..x0 + PANEL_W as i32).contains(&x) {
            blend(g, c, x, y, k);
        }
    }
}

// --- the party ---------------------------------------------------------------

const SHELL_INKS: [[u32; 3]; 7] = [
    fireworks::RED,
    fireworks::GOLD,
    fireworks::CYAN,
    fireworks::GREEN,
    fireworks::VIOLET,
    fireworks::PINK,
    fireworks::WHITE,
];
const KINDS: [Kind; 8] = [
    Kind::Peony,
    Kind::Willow,
    Kind::Ring,
    Kind::Peony,
    Kind::Crossette,
    Kind::Strobe,
    Kind::Palm,
    Kind::Heart,
];
/// Seconds between two shells of the running fire.
const EVERY: f64 = 0.38;
/// Every so often all panels go gold at once.
const SALVO: f64 = 15.0;

/// What is in the air `t` seconds after midnight.
fn shells(g: &World, t: f64) -> Vec<Shell> {
    let mut out = Vec::new();
    let mut add = |s: Shell| {
        if s.age >= 0.0 && s.e() < s.life() {
            out.push(s);
        }
    };
    let panels = g.layout.panels.max(1);
    let newest = (t / EVERY).floor() as i64;
    for i in (newest - 10).max(0)..=newest {
        let fi = i as f64;
        // never twice in a row on the same screen
        let p = (i as u32 * 3 + (rnd(fi + 5.0) * 2.0) as u32) % panels;
        add(Shell {
            x: g.px0(p) as f64 + 14.0 + rnd(fi + 1.0) * 32.0,
            y: 10.0 + rnd(fi + 2.0) * 14.0,
            kind: KINDS[(rnd(fi + 3.0) * 8.0) as usize % 8],
            col: SHELL_INKS[(rnd(fi + 4.0) * 7.0) as usize % 7],
            age: t - fi * EVERY,
            seed: fi * 13.0,
        });
    }
    // the salvo; the first one bursts right at midnight
    let k = ((t + fireworks::CLIMB) / SALVO).floor();
    for p in 0..panels {
        for (j, dx) in [18.0, 42.0].into_iter().enumerate() {
            add(Shell {
                x: g.px0(p) as f64 + dx,
                y: 15.0 + 5.0 * j as f64,
                kind: [Kind::Willow, Kind::Peony][j],
                col: [fireworks::GOLD, SHELL_INKS[(k as usize + p as usize) % 7]][j],
                age: t + fireworks::CLIMB - k * SALVO - 0.12 * j as f64,
                seed: k * 31.0 + (p * 7 + j as u32) as f64,
            });
        }
    }
    out
}

fn party(g: &mut World, f: u32, t: f64, year: i32) {
    let air = shells(g, t);
    let burning: Vec<Shell> = air.iter().copied().filter(|s| s.e() >= 0.0).collect();
    square(g, f, t, &burning, COUNTDOWN);
    for s in &air {
        fireworks::burst(g, s, f);
    }
    crowd(g, t, 1.0, 0.45);
    words(g, t, year);
    confetti(g, t);
    snow(g, t);
    // midnight
    tint(g, 0xffffff, 1.0 - t / 0.9);
}

/// How long the year stands, and how long the wish.
const YEAR_SECS: f64 = 11.0;
const WISH_SECS: f64 = 7.0;

/// The year, a digit per panel, taking turns with the wish.
fn words(g: &mut World, t: f64, year: i32) {
    let year = year.to_string();
    let at = t % (YEAR_SECS + WISH_SECS);
    let wish = at >= YEAR_SECS;
    let (e, len) = if wish {
        (at - YEAR_SECS, WISH_SECS)
    } else {
        (at, YEAR_SECS)
    };
    let n = g.layout.panels;
    for p in 0..n {
        let (text, px) = match (n, wish) {
            (4, false) => (year[p as usize..=p as usize].to_string(), 55.0),
            (4, true) => (
                ["HAPPY", "NEW", "YEAR", &year][p as usize].to_string(),
                [15.0, 22.0, 18.0, 19.0][p as usize],
            ),
            (3, true) => (
                ["HAPPY", "NEW", "YEAR"][p as usize].to_string(),
                [15.0, 22.0, 18.0][p as usize],
            ),
            _ => (year.clone(), 19.0),
        };
        // panel after panel: pop in past its size, settle, and shrink away
        let e = e - p as f64 * 0.16;
        if e < 0.0 {
            continue;
        }
        let out = ((len - 0.2 - e - p as f64 * 0.32) / 0.25).clamp(0.0, 1.0);
        let pop = if e < 0.17 {
            0.35 + e / 0.17 * 0.9
        } else {
            1.0 + 0.25 * (1.0 - (e - 0.17) / 0.25).max(0.0)
        };
        let size = px * pop * out;
        if size < 5.0 {
            continue;
        }
        let cy = 25.0 + (t * 2.2 - p as f64 * 0.8).sin() * 1.2;
        let cx = g.px0(p) as f64 + 30.0;
        glow(g, 0xffb040, cx, cy, 27.0, 0.38);
        let sheen = (t * 34.0 - p as f64 * 22.0).rem_euclid(150.0) - 20.0;
        lettering(g, p, &text, cy, size, GOLD, Some(sheen));
    }
}

fn confetti(g: &mut World, t: f64) {
    const C: [u32; 6] = [0xff5a6a, 0xffd050, 0x5ad8ff, 0x8af07a, 0xd08aff, 0xffffff];
    let (w, h) = (g.w() as f64, WORLD_H as f64 + 6.0);
    for i in 0..g.spread(64) {
        let fi = i as f64;
        let y = rnd(fi + 90.0) * h + t * (11.0 + rnd(fi + 91.0) * 9.0);
        // the first of it comes down from the top
        if y < h && t < 6.0 && rnd(fi + 90.0) * h > t * 14.0 {
            continue;
        }
        let y = y % h - 3.0;
        let x = (rnd(fi + 92.0) * w + (t * 2.0 + fi).sin() * 3.0).rem_euclid(w);
        // it tumbles: flat, on its side, edge on
        let (pw, ph) = [(2, 1), (1, 2), (1, 1)][((t * 6.0 + fi) as usize) % 3];
        g.p(C[i as usize % 6], x, y, pw, ph);
    }
}

// --- lettering ---------------------------------------------------------------

/// `text` in the middle of panel `p` around row `cy`: Outfit Bold at `px`
/// cut into hard pixels, shaded from top to bottom, with a lit upper edge and
/// a dark outline. It never leaves its panel. `sheen` is where a band of light
/// crosses it, in pixels from the panel's left edge.
fn lettering(g: &mut World, p: u32, text: &str, cy: f64, px: f64, ink: Ink, sheen: Option<f64>) {
    const N: i32 = PANEL_W as i32;
    let face = font(FontId::Bold);
    let px = px as f32;
    let cap = face.metrics('H', px).height as f32;
    let width: f32 = text
        .chars()
        .map(|c| face.metrics(c, px).advance_width)
        .sum();
    let base = js_round(cy + cap as f64 / 2.0);
    let mut pen = N as f32 / 2.0 - width / 2.0;
    let mut mask = vec![false; (N * N) as usize];
    for ch in text.chars() {
        let (m, cover) = face.rasterize(ch, px);
        let left = js_round(pen as f64) + m.xmin;
        let top = base - m.ymin - m.height as i32;
        for (i, &a) in cover.iter().enumerate() {
            let (x, y) = (left + (i % m.width) as i32, top + (i / m.width) as i32);
            if a >= 120 && (0..N).contains(&x) && (0..N).contains(&y) {
                mask[(y * N + x) as usize] = true;
            }
        }
        pen += m.advance_width;
    }
    let is =
        |x: i32, y: i32| (0..N).contains(&x) && (0..N).contains(&y) && mask[(y * N + x) as usize];
    let x0 = g.px0(p);
    let top = base as f64 - cap as f64;
    for y in 0..N {
        for x in 0..N {
            if is(x, y) {
                let u = ((y as f64 - top) / cap.max(1.0) as f64).clamp(0.0, 1.0);
                // two flat colours with a dithered seam, like the skies
                let mut c = if on(x, y, u * 1.4 - 0.2) {
                    ink[2]
                } else {
                    ink[1]
                };
                if !is(x, y - 1) {
                    c = ink[0];
                }
                if let Some(s) = sheen {
                    if ((x + y / 2) as f64 - s).abs() < 4.0 {
                        c = mix(c, 0xffffff, 0.75);
                    }
                }
                put(g, c, x0 + x, y);
            } else if (-1..=1).any(|j| (-1..=1).any(|i| is(x + i, y + j))) || is(x - 1, y - 2) {
                put(g, OUTLINE, x0 + x, y);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_frame_paints_the_whole_world_on_any_rack() {
        for panels in [1, 3, 4] {
            let l = Layout { panels, gap: 46 };
            // the countdown, every frame around midnight, both turns of the words
            let calm = (0..12).map(|i| i as f64 * 5.0);
            let close = (0..48).map(|f| COUNTDOWN - 2.0 + f as f64 / super::super::FPS);
            let party = (0..20).map(|i| COUNTDOWN + 2.5 + i as f64);
            for t in calm.chain(close).chain(party) {
                let fr = render(l, t, 2027);
                assert!(
                    fr.rgba.chunks(4).all(|p| p[3] == 255),
                    "unpainted at {t} on {panels}"
                );
            }
        }
    }

    #[test]
    fn it_is_deterministic_and_the_year_counts() {
        let l = Layout { panels: 4, gap: 46 };
        assert_eq!(render(l, 64.0, 2027), render(l, 64.0, 2027));
        assert_ne!(render(l, 64.0, 2027), render(l, 64.0, 2028));
        assert_eq!(render(l, 30.0, 2027), render(l, 30.0, 2028));
    }

    #[test]
    fn it_stays_out_of_the_rotation() {
        assert!(super::super::by_id(ID).is_none());
        assert!(super::super::SHOWS.iter().all(|d| d.id != ID));
    }
}
