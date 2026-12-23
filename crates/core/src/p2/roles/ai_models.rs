//! The Artificial Analysis `ai-models` screen: five bespoke 240 × 240 pages
//! that rotate smoothly on one panel:
//!   0. Leader Dial   (PortWatch-style 9 px route ring, score, speed & lab)
//!   1. Top 4 Models  (contoured pill stack hugging the bezel)
//!   2. Head to Head  (open logos above one unified RackScreen spec card)
//!   3. Best Models   (2 × 2 watch-complication quadrant grid)
//!   4. Top Labs      (5 architectural vertical bar columns + lab logos)

use std::f32::consts::PI;

use crate::ai_models::{
    fmt_price, fmt_score, fmt_score_int, fmt_speed, fmt_speed_slash, AiModelEntry, AiModelsSnapshot,
};
use crate::anim::Secs;
use crate::model::Model;
use crate::p2::font::{cap_height, measure, FontId};
use crate::p2::layout::{PILL_FILL_ALPHA, PILL_H, PILL_MAX_TEXT_W, PILL_PAD, PILL_PX, PILL_R};
use crate::p2::ring::{ROUTE_DIM_ALPHA, ROUTE_R};
use crate::p2::text::{
    hero_at, hero_fit_scale, marquee_run, middle_baseline, run_centred, top_icon,
};
use crate::p2::ui::ScreenUi;
use crate::scene::{Drawable, Scene};
use crate::theme::layout::{CX, CY};
use crate::theme::p2::{BLUE, CARD, CYAN, GREEN, INK, TEAL, TEXT, TEXT2, TEXT3, TRACK};
use crate::theme::{Color, Role, BLACK};

pub const AI_PAGE_COUNT: usize = 5;
const PAGE_FADE_SECS: Secs = 0.35;

const CARD_DIM: Color = Color::hex(0x18181D);
const DIVIDER: Color = Color::hex(0x32323A);
const ATTRIBUTION: &str = "artificialanalysis.ai";

fn run_left(x: f32, baseline: f32, text: &str, font: FontId, px: f32, color: Color) -> Drawable {
    Drawable::Run {
        x,
        baseline,
        text: text.to_string(),
        font,
        px,
        letter_spacing: 0.0,
        color,
        alpha: 1.0,
        clip: None,
    }
}

fn run_right(
    right_x: f32,
    baseline: f32,
    text: &str,
    font: FontId,
    px: f32,
    color: Color,
) -> Drawable {
    let w = measure(font, px, text, 0.0);
    run_left(right_x - w, baseline, text, font, px, color)
}

fn icon(name: &'static str, cx: f32, cy: f32, size: f32, color: Color, alpha: f32) -> Drawable {
    Drawable::Icon {
        name,
        cx,
        cy,
        size,
        color,
        alpha,
        scale: 1.0,
        dy: 0.0,
    }
}

fn dot(cx: f32, cy: f32, r: f32, color: Color) -> Drawable {
    Drawable::Ellipse {
        cx,
        cy,
        rx: r,
        ry: r,
        color,
        alpha: 1.0,
    }
}

fn rrect(x: f32, y: f32, w: f32, h: f32, r: f32, color: Color, alpha: f32) -> Drawable {
    Drawable::RoundRect {
        x,
        y,
        w,
        h,
        r,
        color,
        alpha,
    }
}

#[allow(clippy::too_many_arguments)]
fn bordered_rrect(
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    r: f32,
    fill: Color,
    fill_alpha: f32,
    border: Color,
    bw: f32,
) -> Vec<Drawable> {
    let inner_r = (r - bw).max(0.0);
    vec![
        rrect(x, y, w, h, r, border, 1.0),
        rrect(
            x + bw,
            y + bw,
            w - 2.0 * bw,
            h - 2.0 * bw,
            inner_r,
            BLACK,
            1.0,
        ),
        rrect(
            x + bw,
            y + bw,
            w - 2.0 * bw,
            h - 2.0 * bw,
            inner_r,
            fill,
            fill_alpha,
        ),
    ]
}

fn hrule(x1: f32, x2: f32, y: f32, color: Color, alpha: f32) -> Drawable {
    rrect(x1, y - 0.5, x2 - x1, 1.0, 0.5, color, alpha)
}

fn header_text(text: &str, cy: f32) -> Drawable {
    run_centred(
        CX,
        middle_baseline(FontId::Medium, 9.5, cy),
        text,
        FontId::Medium,
        9.5,
        0.0,
        TEXT2,
        1.0,
    )
}

fn footer_text(cy: f32) -> Drawable {
    run_centred(
        CX,
        middle_baseline(FontId::Medium, 8.5, cy),
        ATTRIBUTION,
        FontId::Medium,
        8.5,
        0.0,
        TEXT3,
        1.0,
    )
}

/// Trim `text` with `…` only when it exceeds `max_w` at `font`/`px`.
fn ellipsize(font: FontId, px: f32, text: &str, max_w: f32) -> String {
    if measure(font, px, text, 0.0) <= max_w {
        return text.to_string();
    }
    let ellipsis = "…";
    let mut out = String::new();
    for ch in text.chars() {
        let mut next = out.clone();
        next.push(ch);
        next.push_str(ellipsis);
        if measure(font, px, &next, 0.0) > max_w {
            break;
        }
        out.push(ch);
    }
    while out.ends_with(' ') {
        out.pop();
    }
    out.push_str(ellipsis);
    out
}

/// Shrink font size down to `min_px` before ellipsizing so names stay crisp.
fn fit_label(font: FontId, max_px: f32, min_px: f32, text: &str, max_w: f32) -> (String, f32) {
    let mut px = max_px;
    while px > min_px && measure(font, px, text, 0.0) > max_w {
        px -= 0.5;
    }
    let px = px.max(min_px);
    (ellipsize(font, px, text, max_w), px)
}

fn pt_on_ring(r: f32, deg: f32) -> (f32, f32) {
    let a = deg * PI / 180.0;
    (CX + r * a.sin(), CY - r * a.cos())
}

// ============================================================================
// Page 0: Leader Dial (PortWatch-style 9 px segmented route ring)
// ============================================================================

fn page_leader_dial(snap: &AiModelsSnapshot, now: Secs, ui: &mut ScreenUi) -> Scene {
    let mut scene = Scene::new();
    let Some(lead) = snap.leader() else {
        scene.push(top_icon(Role::AiModels.icon()));
        return scene;
    };

    const RING_W: f32 = 9.0;
    const START: f32 = 16.0;
    const SWEEP: f32 = 328.0;
    const BANDS: usize = 10;
    const GAP_DEG: f32 = 7.2;
    let seg_deg = (SWEEP - GAP_DEG * (BANDS as f32 - 1.0)) / BANDS as f32;

    // Dynamic scale so #1 always sits comfortably around 88–92 % (11 o'clock)
    // regardless of the Artificial Analysis index version.
    let min_lab = snap
        .top_labs
        .iter()
        .map(|m| m.score)
        .fold(lead.score, f32::min);
    let hi = (lead.score + 2.0).ceil();
    let lo = (min_lab - 6.0).floor().min(lead.score - 16.0).max(0.0);
    let span = (hi - lo).max(1.0);
    let target_frac = ((lead.score - lo) / span).clamp(0.15, 0.96);

    let band_cols = [
        TEXT2, TEXT2, CYAN, CYAN, BLUE, BLUE, TEAL, TEAL, lead.color, lead.color,
    ];

    // Base track + top sparkle icon
    scene.push(Drawable::Arc {
        cx: CX,
        cy: CY,
        r: ROUTE_R,
        width: RING_W,
        start_deg: START,
        sweep_deg: SWEEP,
        color: TRACK,
        alpha: 1.0,
    });
    for (i, &col) in band_cols.iter().enumerate() {
        let b0 = START + i as f32 * (seg_deg + GAP_DEG);
        scene.push(Drawable::Arc {
            cx: CX,
            cy: CY,
            r: ROUTE_R,
            width: RING_W,
            start_deg: b0,
            sweep_deg: seg_deg,
            color: col,
            alpha: ROUTE_DIM_ALPHA,
        });
    }
    scene.push(icon("ai-sparkle", CX, 14.0, 18.0, TEXT2, 0.85));
    scene.base_len = scene.items.len();

    // Lit route bands up to leader fraction
    let frac = ui.glide(("ai_ring", 0), target_frac, now);
    for (i, &col) in band_cols.iter().enumerate() {
        let f0 = i as f32 / BANDS as f32;
        let f1 = (i + 1) as f32 / BANDS as f32;
        if frac > f0 {
            let lit = ((frac - f0) / (f1 - f0)).clamp(0.0, 1.0);
            let sweep = seg_deg * lit;
            if sweep > 0.4 {
                let b0 = START + i as f32 * (seg_deg + GAP_DEG);
                scene.push(Drawable::Arc {
                    cx: CX,
                    cy: CY,
                    r: ROUTE_R,
                    width: RING_W,
                    start_deg: b0,
                    sweep_deg: sweep,
                    color: col,
                    alpha: 1.0,
                });
            }
        }
    }

    let band_deg = |f: f32| -> f32 {
        let clamped = f.clamp(0.0, 1.0);
        let pos = clamped * BANDS as f32;
        let idx = (pos.floor() as usize).min(BANDS - 1);
        let within = (pos - idx as f32).clamp(0.0, 1.0);
        START + idx as f32 * (seg_deg + GAP_DEG) + seg_deg * within
    };

    // Place up to 5 top-lab markers on the ring, enforcing >= 24° spacing so
    // adjacent discs never collide even on close or tied scores.
    let mut labs: Vec<&AiModelEntry> = snap.top_labs.iter().take(5).collect();
    labs.reverse(); // ascending so leader is placed last (on top)
    let mut degs: Vec<f32> = labs
        .iter()
        .map(|m| {
            let f = ((m.score - lo) / span).clamp(0.10, target_frac);
            band_deg(f)
        })
        .collect();
    // Push lower-scoring markers backward if too close to the next marker.
    const MIN_SEP_DEG: f32 = 24.0;
    for i in (0..degs.len().saturating_sub(1)).rev() {
        if degs[i + 1] - degs[i] < MIN_SEP_DEG {
            degs[i] = (degs[i + 1] - MIN_SEP_DEG).max(START + 10.0);
        }
    }
    for (m, deg) in labs.into_iter().zip(degs) {
        let (mx, my) = pt_on_ring(ROUTE_R, deg);
        scene.push(dot(mx, my, 10.2, BLACK));
        scene.push(dot(mx, my, 8.2, m.color));
        scene.push(icon(m.lab.icon(), mx, my, 10.5, INK, 1.0));
    }

    // Giant hero score + subtle `idx` superscript (exact PortWatch proportions)
    let score_str = fmt_score(lead.score);
    let hero_base = 97.0;
    let scale = hero_fit_scale(&score_str, Some("idx"), 0.88, hero_base);
    let unit_px = 13.5;
    let unit_gap = 3.0;
    let unit_w = unit_gap + measure(FontId::Bold, unit_px, "idx", 0.0);
    let h = hero_at(
        ui,
        &score_str,
        scale,
        CX - unit_w / 2.0,
        hero_base,
        TEXT,
        now,
    );
    let unit_x = h.x1 + unit_gap;
    let unit_base = h.baseline - cap_height(FontId::Bold, h.px) + cap_height(FontId::Bold, unit_px);
    scene.items.extend(h.drawables);
    scene.push(run_left(
        unit_x,
        unit_base,
        "idx",
        FontId::Bold,
        unit_px,
        TEXT2,
    ));

    // Tightly fitted PortWatch-style tinted pill: [lab icon] short_name
    const PILL_CY_AI: f32 = 124.0;
    const ICON_PX: f32 = 11.5;
    const ICON_GAP: f32 = 4.0;
    let name_w = measure(FontId::SemiBold, PILL_PX, &lead.short_name, 0.0);
    let slot = name_w.min(PILL_MAX_TEXT_W - ICON_PX - ICON_GAP);
    let content = ICON_PX + ICON_GAP + slot;
    let pill_w = content + PILL_PAD;
    let x0 = CX - content / 2.0;
    scene.push(rrect(
        CX - pill_w / 2.0,
        PILL_CY_AI - PILL_H / 2.0,
        pill_w,
        PILL_H,
        PILL_R,
        lead.color,
        PILL_FILL_ALPHA,
    ));
    scene.push(icon(
        lead.lab.icon(),
        x0 + ICON_PX / 2.0,
        PILL_CY_AI - 0.5,
        ICON_PX,
        lead.color,
        1.0,
    ));
    let pill_base = middle_baseline(FontId::SemiBold, PILL_PX, PILL_CY_AI - 0.5);
    scene.items.extend(marquee_run(
        ui,
        ("ai_pill", 0),
        &lead.short_name,
        x0 + ICON_PX + ICON_GAP + slot / 2.0,
        pill_base,
        slot,
        FontId::SemiBold,
        PILL_PX,
        lead.color,
        PILL_CY_AI - PILL_H / 2.0,
        PILL_H,
        now,
    ));

    // Two authentic PortWatch tiles: crisp white tok/s + iconic colored lab mark
    const TILE_Y: f32 = 143.0;
    const TILE_W: f32 = 54.0;
    const TILE_H: f32 = 44.0;
    const TILE_R: f32 = 12.0;
    const TILE_GAP: f32 = 6.0;
    let lx = CX - TILE_GAP / 2.0 - TILE_W;
    let rx = CX + TILE_GAP / 2.0;
    let lc = lx + TILE_W / 2.0;
    let rc = rx + TILE_W / 2.0;

    scene.push(rrect(lx, TILE_Y, TILE_W, TILE_H, TILE_R, CARD, 1.0));
    scene.push(rrect(rx, TILE_Y, TILE_W, TILE_H, TILE_R, CARD, 1.0));

    let speed_str = fmt_speed(lead.speed_tps);
    let speed_col = if lead.speed_tps.is_some() {
        TEXT
    } else {
        TEXT3
    };
    scene.push(run_centred(
        lc,
        middle_baseline(FontId::SemiBold, 18.0, 160.0),
        &speed_str,
        FontId::SemiBold,
        18.0,
        0.0,
        speed_col,
        1.0,
    ));
    scene.push(run_centred(
        lc,
        177.0,
        "tok/s",
        FontId::Medium,
        8.5,
        0.0,
        TEXT2,
        1.0,
    ));

    scene.push(icon(lead.lab.icon(), rc, 159.5, 21.0, lead.color, 1.0));
    scene.push(run_centred(
        rc,
        177.0,
        "lab",
        FontId::Medium,
        8.5,
        0.0,
        TEXT2,
        1.0,
    ));

    scene.push(footer_text(199.0));
    scene
}

// ============================================================================
// Page 1: Contoured Top 4 Models
// ============================================================================

fn page_top_models(snap: &AiModelsSnapshot) -> Scene {
    let mut scene = Scene::new();
    scene.push(header_text("Top models", 22.0));
    scene.base_len = scene.items.len();

    let rows: [(f32, f32); 4] = [(35.0, 160.0), (77.0, 196.0), (119.0, 196.0), (161.0, 160.0)];
    const H: f32 = 37.0;
    const R: f32 = 15.0;

    for (i, ((y, w), m)) in rows
        .into_iter()
        .zip(snap.top_models.iter().take(4))
        .enumerate()
    {
        let x = CX - w / 2.0;
        let cy = y + H / 2.0 - 0.5;
        let score_str = fmt_score(m.score);
        if i == 0 {
            scene.push(rrect(x, y, w, H, R, m.color, 1.0));
            scene.push(icon(m.lab.icon(), x + 21.0, cy, 17.0, INK, 1.0));
            let score_w = measure(FontId::Bold, 15.5, &score_str, 0.0);
            let max_name_w = (w - 36.0 - score_w - 24.0).max(40.0);
            let (name, npx) = fit_label(FontId::Bold, 13.0, 9.5, &m.short_name, max_name_w);
            scene.push(run_left(
                x + 36.0,
                middle_baseline(FontId::Bold, npx, cy),
                &name,
                FontId::Bold,
                npx,
                INK,
            ));
            scene.push(run_right(
                x + w - 13.0,
                middle_baseline(FontId::Bold, 15.5, cy),
                &score_str,
                FontId::Bold,
                15.5,
                INK,
            ));
        } else {
            scene.push(rrect(x, y, w, H, R, CARD, 1.0));
            let badge_alpha = if m.color == TEXT { 0.12 } else { 0.16 };
            scene.push(rrect(
                x + 8.0,
                y + 6.5,
                24.0,
                24.0,
                9.0,
                m.color,
                badge_alpha,
            ));
            scene.push(icon(m.lab.icon(), x + 20.0, cy, 14.0, m.color, 1.0));
            let score_w = measure(FontId::Bold, 14.5, &score_str, 0.0);
            let max_name_w = (w - 39.0 - score_w - 24.0).max(40.0);
            let (name, npx) = fit_label(FontId::SemiBold, 13.0, 9.5, &m.short_name, max_name_w);
            scene.push(run_left(
                x + 39.0,
                middle_baseline(FontId::SemiBold, npx, cy),
                &name,
                FontId::SemiBold,
                npx,
                TEXT,
            ));
            scene.push(run_right(
                x + w - 13.0,
                middle_baseline(FontId::Bold, 14.5, cy),
                &score_str,
                FontId::Bold,
                14.5,
                TEXT,
            ));
        }
    }

    scene.push(footer_text(213.0));
    scene
}

// ============================================================================
// Page 2: Head to Head (3C — open logos above one unified RackScreen spec card)
// ============================================================================

#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    Left,
    Right,
    Tie,
}

fn cmp_higher(a: Option<f32>, b: Option<f32>) -> Side {
    match (a, b) {
        (Some(x), Some(y)) if (x - y).abs() > 0.05 => {
            if x > y {
                Side::Left
            } else {
                Side::Right
            }
        }
        (Some(_), None) => Side::Left,
        (None, Some(_)) => Side::Right,
        _ => Side::Tie,
    }
}

fn cmp_lower(a: Option<f32>, b: Option<f32>) -> Side {
    match (a, b) {
        (Some(x), Some(y)) if (x - y).abs() > 0.05 => {
            if x < y {
                Side::Left
            } else {
                Side::Right
            }
        }
        (Some(_), None) => Side::Left,
        (None, Some(_)) => Side::Right,
        _ => Side::Tie,
    }
}

fn page_head_to_head(snap: &AiModelsSnapshot) -> Scene {
    let mut scene = Scene::new();
    let Some(left) = snap.leader() else {
        return scene;
    };
    let Some(right) = snap.rival.as_ref().or_else(|| snap.top_models.get(1)) else {
        return page_top_models(snap);
    };

    scene.push(header_text("Head to head", 21.5));

    // Open logos & model names directly on pure black
    scene.push(icon(left.lab.icon(), 70.0, 54.0, 24.0, left.color, 1.0));
    let (lname, lpx) = fit_label(FontId::Bold, 12.5, 9.5, &left.short_name, 84.0);
    scene.push(run_centred(
        70.0,
        middle_baseline(FontId::Bold, lpx, 79.0),
        &lname,
        FontId::Bold,
        lpx,
        0.0,
        TEXT,
        1.0,
    ));

    scene.push(run_centred(
        CX,
        middle_baseline(FontId::SemiBold, 10.5, 58.0),
        "vs",
        FontId::SemiBold,
        10.5,
        0.0,
        TEXT3,
        1.0,
    ));

    scene.push(icon(right.lab.icon(), 170.0, 54.0, 24.0, right.color, 1.0));
    let (rname, rpx) = fit_label(FontId::Bold, 12.5, 9.5, &right.short_name, 84.0);
    scene.push(run_centred(
        170.0,
        middle_baseline(FontId::Bold, rpx, 79.0),
        &rname,
        FontId::Bold,
        rpx,
        0.0,
        TEXT,
        1.0,
    ));

    // Single unified RackScreen #24242A rounded card
    scene.push(rrect(34.0, 94.0, 172.0, 100.0, 20.0, CARD, 1.0));
    scene.push(hrule(48.0, 192.0, 127.3, DIVIDER, 0.7));
    scene.push(hrule(48.0, 192.0, 160.7, DIVIDER, 0.7));
    scene.base_len = scene.items.len();

    let rows = [
        (
            110.0,
            "index",
            fmt_score(left.score),
            fmt_score(right.score),
            cmp_higher(Some(left.score), Some(right.score)),
        ),
        (
            143.5,
            "speed",
            fmt_speed_slash(left.speed_tps),
            fmt_speed_slash(right.speed_tps),
            cmp_higher(left.speed_tps, right.speed_tps),
        ),
        (
            176.8,
            "price",
            fmt_price(left.blended_price),
            fmt_price(right.blended_price),
            cmp_lower(left.blended_price, right.blended_price),
        ),
    ];

    for (cy, label, lv, rv, win) in rows {
        match win {
            Side::Left => {
                scene.push(dot(48.0, cy, 2.8, left.color));
                scene.push(run_left(
                    56.0,
                    middle_baseline(FontId::Bold, 14.5, cy),
                    &lv,
                    FontId::Bold,
                    14.5,
                    left.color,
                ));
                scene.push(run_right(
                    186.0,
                    middle_baseline(FontId::Medium, 13.0, cy),
                    &rv,
                    FontId::Medium,
                    13.0,
                    TEXT2,
                ));
            }
            Side::Right => {
                scene.push(run_left(
                    54.0,
                    middle_baseline(FontId::Medium, 13.0, cy),
                    &lv,
                    FontId::Medium,
                    13.0,
                    TEXT2,
                ));
                scene.push(run_right(
                    184.0,
                    middle_baseline(FontId::Bold, 14.5, cy),
                    &rv,
                    FontId::Bold,
                    14.5,
                    right.color,
                ));
                scene.push(dot(192.0, cy, 2.8, right.color));
            }
            Side::Tie => {
                scene.push(run_left(
                    54.0,
                    middle_baseline(FontId::Medium, 13.0, cy),
                    &lv,
                    FontId::Medium,
                    13.0,
                    TEXT2,
                ));
                scene.push(run_right(
                    186.0,
                    middle_baseline(FontId::Medium, 13.0, cy),
                    &rv,
                    FontId::Medium,
                    13.0,
                    TEXT2,
                ));
            }
        }
        scene.push(run_centred(
            CX,
            middle_baseline(FontId::Medium, 9.2, cy),
            label,
            FontId::Medium,
            9.2,
            0.0,
            TEXT3,
            1.0,
        ));
    }

    scene.push(footer_text(213.0));
    scene
}

// ============================================================================
// Page 3: Best Models (2 × 2 watch-complication quadrant grid)
// ============================================================================

fn page_best_quadrants(snap: &AiModelsSnapshot) -> Scene {
    let mut scene = Scene::new();
    let Some(lead) = snap.leader() else {
        return scene;
    };
    let fast = snap.fastest.as_ref().unwrap_or(lead);
    let val = snap.best_value.as_ref().unwrap_or(lead);
    let second = snap
        .rival
        .as_ref()
        .or_else(|| snap.top_models.get(1))
        .unwrap_or(lead);

    scene.push(header_text("Best models", 22.0));

    struct QuadTile<'a> {
        x: f32,
        y: f32,
        tag: &'static str,
        value: String,
        unit: Option<&'static str>,
        entry: &'a AiModelEntry,
        accent: Color,
        hi: bool,
    }

    let quads = [
        QuadTile {
            x: 39.0,
            y: 38.0,
            tag: "Smartest",
            value: fmt_score(lead.score),
            unit: None,
            entry: lead,
            accent: lead.color,
            hi: true,
        },
        QuadTile {
            x: 123.0,
            y: 38.0,
            tag: "Fastest",
            value: fmt_speed(fast.speed_tps),
            unit: fast.speed_tps.map(|_| "/s"),
            entry: fast,
            accent: CYAN,
            hi: false,
        },
        QuadTile {
            x: 39.0,
            y: 122.0,
            tag: "Value",
            value: fmt_price(val.blended_price),
            unit: None,
            entry: val,
            accent: GREEN,
            hi: false,
        },
        QuadTile {
            x: 123.0,
            y: 122.0,
            tag: "2nd",
            value: fmt_score(second.score),
            unit: None,
            entry: second,
            accent: second.color,
            hi: false,
        },
    ];

    for QuadTile {
        x,
        y,
        tag,
        value,
        unit,
        entry,
        accent,
        hi,
    } in quads
    {
        if hi {
            scene.items.extend(bordered_rrect(
                x, y, 78.0, 78.0, 22.0, accent, 0.22, accent, 1.4,
            ));
        } else {
            scene.push(rrect(x, y, 78.0, 78.0, 22.0, CARD, 1.0));
        }
        let cx = x + 39.0;
        let tag_w = measure(FontId::SemiBold, 9.0, tag, 0.0);
        let tag_icon = 11.5;
        let tag_gap = 3.5;
        let tag_total = tag_icon + tag_gap + tag_w;
        let tag_x0 = cx - tag_total / 2.0;
        let tag_cy = y + 18.0;
        scene.push(icon(
            entry.lab.icon(),
            tag_x0 + tag_icon / 2.0,
            tag_cy,
            tag_icon,
            accent,
            1.0,
        ));
        scene.push(run_left(
            tag_x0 + tag_icon + tag_gap,
            middle_baseline(FontId::SemiBold, 9.0, tag_cy - 0.5),
            tag,
            FontId::SemiBold,
            9.0,
            accent,
        ));

        if let Some(u) = unit {
            let vw = measure(FontId::Bold, 20.5, &value, 0.0);
            let uw = measure(FontId::SemiBold, 9.5, u, 0.0);
            let total = vw + 1.5 + uw;
            let vx = cx - total / 2.0;
            let base = middle_baseline(FontId::Bold, 20.5, y + 41.5);
            scene.push(run_left(vx, base, &value, FontId::Bold, 20.5, TEXT));
            scene.push(run_left(
                vx + vw + 1.5,
                base - 0.5,
                u,
                FontId::SemiBold,
                9.5,
                TEXT2,
            ));
        } else {
            let (vstr, vpx) = fit_label(FontId::Bold, 23.0, 16.0, &value, 66.0);
            scene.push(run_centred(
                cx,
                middle_baseline(FontId::Bold, vpx, y + 41.5),
                &vstr,
                FontId::Bold,
                vpx,
                0.0,
                TEXT,
                1.0,
            ));
        }

        let (sub, spx) = fit_label(FontId::Medium, 9.5, 8.0, &entry.short_name, 64.0);
        scene.push(run_centred(
            cx,
            middle_baseline(FontId::Medium, spx, y + 62.5),
            &sub,
            FontId::Medium,
            spx,
            0.0,
            if hi { TEXT } else { TEXT2 },
            1.0,
        ));
    }

    // Floating circular center hub
    scene.push(dot(CX, 119.0, 14.0, BLACK));
    scene.push(dot(CX, 119.0, 11.0, TRACK));
    scene.push(dot(CX, 119.0, 10.0, CARD_DIM));
    scene.push(icon("ai-sparkle", CX, 119.0, 11.0, TEXT2, 1.0));

    scene.push(footer_text(215.0));
    scene
}

// ============================================================================
// Page 4: Top Labs (5 architectural vertical columns + lab logos)
// ============================================================================

fn page_top_labs(snap: &AiModelsSnapshot) -> Scene {
    let mut scene = Scene::new();
    scene.push(header_text("Top labs", 23.5));

    let labs: &[AiModelEntry] = &snap.top_labs[..snap.top_labs.len().min(5)];
    if labs.is_empty() {
        return scene;
    }

    const SLOT_TOP: f32 = 48.0;
    const SLOT_BOT: f32 = 166.0;
    const SLOT_H: f32 = SLOT_BOT - SLOT_TOP;
    const BW: f32 = 26.0;
    const GAP: f32 = 8.0;
    const R: f32 = 9.0;

    let n = labs.len();
    let total_w = n as f32 * BW + (n.saturating_sub(1)) as f32 * GAP;
    let x0 = CX - total_w / 2.0;

    let top_s = labs.first().map(|m| m.score).unwrap_or(100.0);
    let min_s = labs.last().map(|m| m.score).unwrap_or(0.0);
    let lo = (min_s - 6.0).min(top_s - 12.0).max(0.0);
    let hi = (top_s + 2.0).max(lo + 1.0);

    for (i, m) in labs.iter().enumerate() {
        let x = x0 + i as f32 * (BW + GAP);
        let cx = x + BW / 2.0;
        // Uniform recessed vertical meter slot
        scene.push(rrect(x, SLOT_TOP, BW, SLOT_H, R, CARD_DIM, 1.0));
        let frac = ((m.score - lo) / (hi - lo)).clamp(0.28, 0.96);
        let bh = SLOT_H * frac;
        let by = SLOT_BOT - bh;
        scene.push(rrect(x, by, BW, bh, R, m.color, 1.0));

        let lbl = fmt_score_int(m.score);
        scene.push(run_centred(
            cx,
            middle_baseline(FontId::Bold, 11.5, by + 12.0),
            &lbl,
            FontId::Bold,
            11.5,
            0.0,
            INK,
            1.0,
        ));
        scene.push(icon(m.lab.icon(), cx, 184.0, 17.5, m.color, 1.0));
    }

    scene.push(footer_text(212.0));
    scene
}

// ============================================================================
// Public dispatcher + smooth rotation
// ============================================================================

/// Render one specific page (`0..AI_PAGE_COUNT`) directly. Used by the rotator
/// and golden tests.
pub fn ai_models_page_scene(
    snap: &AiModelsSnapshot,
    page: usize,
    now: Secs,
    ui: &mut ScreenUi,
) -> Scene {
    match page % AI_PAGE_COUNT {
        0 => page_leader_dial(snap, now, ui),
        1 => page_top_models(snap),
        2 => page_head_to_head(snap),
        3 => page_best_quadrants(snap),
        _ => page_top_labs(snap),
    }
}

/// Active `Role::AiModels` scene: smoothly rotates through all 5 pages every
/// `model.ai_models_page_secs()` seconds with a brief crossfade through black.
pub fn ai_models_scene(model: &Model, now: Secs, ui: &mut ScreenUi) -> Scene {
    let Some(snap) = model.ai_models() else {
        let mut scene = Scene::new();
        scene.push(top_icon(Role::AiModels.icon()));
        return scene;
    };
    let t0 = ui.since(("ai_page", 0), now);
    let dwell = model.ai_models_page_secs().max(4.0);
    let elapsed = (now - t0).max(0.0);
    let page = (elapsed / dwell).floor() as usize % AI_PAGE_COUNT;
    let in_page = elapsed % dwell;

    let mut scene = ai_models_page_scene(snap, page, now, ui);

    // Gentle fade-out at the end of a page and fade-in at the start of the
    // next (skip fade-in on the very first frame of page 0 so role transitions
    // and static goldens start at full brightness).
    if in_page > dwell - PAGE_FADE_SECS {
        let rem = (dwell - in_page).max(0.0);
        scene.fade = (rem / PAGE_FADE_SECS).clamp(0.0, 1.0) as f32;
    } else if elapsed >= dwell && in_page < PAGE_FADE_SECS {
        scene.fade = (in_page / PAGE_FADE_SECS).clamp(0.0, 1.0) as f32;
    }
    scene
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_models::{snapshot, RawAiModel};
    use crate::event::Event;
    use crate::model::Thresholds;

    fn sample_snap() -> AiModelsSnapshot {
        let raw = vec![
            RawAiModel {
                name: "Claude Fable 5.2 (Max, Default Fallback)".into(),
                creator_name: "Anthropic".into(),
                creator_color: Some("#cc785c".into()),
                intelligence_index: 65.0,
                output_tps: Some(109.0),
                price_input_1m: Some(8.0),
                price_output_1m: Some(40.0),
            },
            RawAiModel {
                name: "GPT-6.3 Astra (Max)".into(),
                creator_name: "OpenAI".into(),
                creator_color: Some("#1f1f1f".into()),
                intelligence_index: 64.0,
                output_tps: None,
                price_input_1m: Some(8.0),
                price_output_1m: Some(40.0),
            },
            RawAiModel {
                name: "Gemini 4 Neon (Xhigh)".into(),
                creator_name: "Google".into(),
                creator_color: Some("#34A853".into()),
                intelligence_index: 62.0,
                output_tps: Some(104.0),
                price_input_1m: Some(3.0),
                price_output_1m: Some(15.0),
            },
            RawAiModel {
                name: "Muse Wonder Full (Max)".into(),
                creator_name: "Meta".into(),
                creator_color: Some("#0089f4".into()),
                intelligence_index: 50.0,
                output_tps: Some(160.0),
                price_input_1m: Some(2.0),
                price_output_1m: Some(8.0),
            },
            RawAiModel {
                name: "MiniMax-M4 (Max)".into(),
                creator_name: "MiniMax".into(),
                creator_color: Some("#EB3568".into()),
                intelligence_index: 47.0,
                output_tps: Some(83.0),
                price_input_1m: Some(0.8),
                price_output_1m: Some(3.1),
            },
        ];
        snapshot(&raw, 1_700_000_000).unwrap()
    }

    fn texts(s: &Scene) -> String {
        s.items
            .iter()
            .filter_map(|d| match d {
                Drawable::Run { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("|")
    }

    #[test]
    fn every_page_renders_expected_content_and_attribution() {
        let snap = sample_snap();
        for p in 0..AI_PAGE_COUNT {
            let s = ai_models_page_scene(&snap, p, 120.0, &mut ScreenUi::new());
            let t = texts(&s);
            assert!(t.contains(ATTRIBUTION), "page {p} missing attribution: {t}");
        }
        let p0 = texts(&ai_models_page_scene(&snap, 0, 120.0, &mut ScreenUi::new()));
        assert!(
            p0.contains("Fable 5.2") && p0.contains("109") && p0.contains("tok/s"),
            "{p0}"
        );

        let p2 = texts(&ai_models_page_scene(&snap, 2, 120.0, &mut ScreenUi::new()));
        assert!(
            p2.contains("Head to head") && p2.contains("GPT-6.3 Astra"),
            "{p2}"
        );
    }

    #[test]
    fn rotation_advances_every_dwell_and_fades_at_boundaries() {
        let mut m = Model::new(Thresholds::default());
        m.set_ai_models_token_present(true);
        m.set_ai_models_page_secs(10.0);
        m.apply(Event::AiModels(Box::new(sample_snap())), 0.0);
        let mut ui = ScreenUi::new();
        let s0 = ai_models_scene(&m, 100.0, &mut ui);
        assert_eq!(s0.fade, 1.0);
        assert!(texts(&s0).contains("tok/s"));

        let s_fade = ai_models_scene(&m, 109.85, &mut ui);
        assert!(
            s_fade.fade < 0.6,
            "fading out near boundary: {}",
            s_fade.fade
        );

        let s1 = ai_models_scene(&m, 111.0, &mut ui);
        assert_eq!(s1.fade, 1.0);
        assert!(texts(&s1).contains("Top models"), "{}", texts(&s1));
    }
}
