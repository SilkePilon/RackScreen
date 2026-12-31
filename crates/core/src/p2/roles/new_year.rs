//! The New Year countdown: hours and minutes to go, the seconds in gold under
//! them, a ring that runs empty towards midnight and sparkles around it. Each
//! full minute lets off a small firework.

use crate::anim::Secs;
use crate::model::Model;
use crate::p2::font::{advance, digit_width, FontId};
use crate::p2::ring::{RingKind, RingSpec};
use crate::p2::text::{hero_at, pill, top_icon};
use crate::p2::ui::ScreenUi;
use crate::scene::{Drawable, Scene};
use crate::theme::layout::{CX, CY};
use crate::theme::p2::{BLUE, CYAN, ORANGE, TEXT, VIOLET};
use crate::theme::{Color, Role};

const GOLD: Color = Color::hex(0xFFD060);
const HERO_SCALE: f32 = 0.95;
const HERO_BASELINE: f32 = 108.0;
const SECONDS_PX: f32 = 46.0;
const SECONDS_BASELINE: f32 = 156.0;
const PILL_CY: f32 = 184.0;
/// Seconds that a new second swells, and by how much.
const BEAT_SECS: f64 = 0.3;
const BEAT: f32 = 0.16;
/// The firework on a full minute.
const BURST_SECS: f64 = 1.8;
const SPARKS: usize = 26;

/// `(angle from 12 o'clock, radius, size, seconds a twinkle takes)`: clear of
/// the digits.
const STARS: [(f32, f32, f32, f64); 12] = [
    (24.0, 84.0, 2.2, 2.6),
    (47.0, 91.0, 1.5, 3.4),
    (100.0, 90.0, 1.8, 2.9),
    (118.0, 84.0, 2.4, 3.8),
    (139.0, 92.0, 1.5, 2.4),
    (163.0, 89.0, 1.8, 3.1),
    (201.0, 88.0, 2.0, 2.7),
    (222.0, 92.0, 1.5, 3.6),
    (244.0, 84.0, 2.4, 2.8),
    (262.0, 91.0, 1.6, 3.3),
    (314.0, 90.0, 1.8, 2.5),
    (337.0, 82.0, 2.2, 3.7),
];

/// "05:42" and "17", or "42:17" and nothing in the last hour.
fn clock(left: f64) -> (String, Option<String>) {
    let s = left.ceil().max(0.0) as u64;
    if s >= 3600 {
        (
            format!("{:02}:{:02}", s / 3600, s / 60 % 60),
            Some(format!("{:02}", s % 60)),
        )
    } else {
        (format!("{:02}:{:02}", s / 60, s % 60), None)
    }
}

fn at(deg: f32, r: f32) -> (f32, f32) {
    let a = deg.to_radians();
    (CX + r * a.sin(), CY - r * a.cos())
}

/// A four-pointed star.
fn sparkle(cx: f32, cy: f32, r: f32, color: Color, alpha: f32) -> Drawable {
    let points = (0..8)
        .map(|i| {
            let a = (i as f32 * 45.0).to_radians();
            let r = if i % 2 == 0 { r * 2.0 } else { r * 0.6 };
            (cx + r * a.sin(), cy - r * a.cos())
        })
        .collect();
    Drawable::Polygon {
        points,
        color,
        alpha,
    }
}

fn sky(scene: &mut Scene, now: Secs) {
    for (i, &(deg, r, size, secs)) in STARS.iter().enumerate() {
        let wave = ((now / secs + i as f64 * 0.37).fract() * std::f64::consts::TAU).sin();
        // in steps, so a star is not drawn again on every frame
        let alpha = ((0.62 + 0.38 * wave) * 10.0).round() as f32 / 10.0;
        let (x, y) = at(deg, r);
        scene.push(sparkle(x, y, size, GOLD, alpha));
    }
}

fn burst(scene: &mut Scene, e: f64) {
    let u = (e / BURST_SECS) as f32;
    let reach = 1.0 - (1.0 - u).powi(3);
    for i in 0..SPARKS {
        let deg = i as f32 / SPARKS as f32 * 360.0 + (i % 3) as f32 * 4.0;
        let (x, y) = at(deg, 30.0 + reach * (44.0 + (i % 4) as f32 * 5.0));
        let color = [GOLD, ORANGE, VIOLET, CYAN, BLUE][i % 5];
        scene.push(Drawable::Ellipse {
            cx: x,
            cy: y + 10.0 * u * u,
            rx: 2.6 * (1.0 - 0.5 * u),
            ry: 2.6 * (1.0 - 0.5 * u),
            color,
            alpha: (1.0 - u).min(0.9),
        });
    }
}

pub fn new_year_scene(model: &Model, now: Secs, ui: &mut ScreenUi) -> Scene {
    let (year, left) = model.new_year_left();
    let until = format!("until {year}");
    let mut scene = Scene::new();
    let whole = left.ceil();
    let frac = ui.glide(
        ("ring", 0),
        (whole / model.new_year_span()).min(1.0) as f32,
        now,
    );
    let ring = RingSpec::new(RingKind::Fill { frac, color: GOLD });
    scene.items.extend(ring.track());
    scene.push(top_icon(Role::NewYear.icon()));
    scene.base_len = scene.items.len();
    scene.items.extend(ring.overlay());
    sky(&mut scene, now);
    // how long ago the minute turned
    let turned = (60.0 - left.rem_euclid(60.0)) % 60.0;
    if turned < BURST_SECS {
        burst(&mut scene, turned);
    }
    let (big, small) = clock(left);
    let baseline = if small.is_some() {
        HERO_BASELINE
    } else {
        CY + 22.0
    };
    scene
        .items
        .extend(hero_at(ui, &big, HERO_SCALE, CX, baseline, TEXT, now).drawables);
    if let Some(small) = small {
        let e = whole - left;
        let swell = (1.0 - e / BEAT_SECS).max(0.0) as f32;
        let px = SECONDS_PX * (1.0 + BEAT * swell * swell);
        let cell = digit_width(FontId::Bold, px);
        for (i, ch) in small.chars().enumerate() {
            let left_edge = CX - cell + i as f32 * cell;
            scene.push(Drawable::Run {
                x: left_edge + (cell - advance(FontId::Bold, px, ch)) / 2.0,
                baseline: SECONDS_BASELINE + (px - SECONDS_PX) * 0.35,
                text: ch.to_string(),
                font: FontId::Bold,
                px,
                letter_spacing: 0.0,
                color: GOLD,
                alpha: 1.0,
                clip: None,
            });
        }
    }
    scene.items.extend(pill(ui, &until, GOLD, PILL_CY, now));
    scene
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_clock_rounds_up_and_drops_the_hours_in_the_last() {
        let c = |left: f64| {
            let (a, b) = clock(left);
            format!("{a}|{}", b.unwrap_or_default())
        };
        assert_eq!(c(8.0 * 3600.0 + 125.0), "08:02|05");
        assert_eq!(c(3600.0), "01:00|00");
        assert_eq!(c(3599.2), "01:00|00");
        assert_eq!(c(3599.0), "59:59|");
        assert_eq!(c(60.4), "01:01|");
        assert_eq!(c(99.0 * 3600.0), "99:00|00");
    }
}
