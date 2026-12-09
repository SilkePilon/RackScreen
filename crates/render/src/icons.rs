//! SVG icons (Lucide, Electricity Maps, Material Symbols) parsed once with
//! usvg, drawn as strokes and fills in any colour, size and scale.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use anyhow::{Context, Result};
use rackscreen_core::theme::Color;
use tiny_skia::{FillRule, LineCap, LineJoin, Path, Pixmap, Stroke, Transform};

use crate::assets::{icon_svg, ICON_NAMES};
use crate::prims::paint;

struct IconPaths {
    strokes: Vec<(Path, f32)>,
    fills: Vec<Path>,
    /// Width of the source SVG: Lucide and Material Symbols are 24 (usvg
    /// folds Material's `0 -960 960 960` viewBox into the path transforms),
    /// the Electricity Maps icons are 8 or 16, so the draw scale is per icon.
    units: f32,
}

fn collect(group: &usvg::Group, out: &mut IconPaths) {
    for node in group.children() {
        match node {
            usvg::Node::Group(g) => collect(g, out),
            usvg::Node::Path(p) => {
                let Some(path) = p.data().clone().transform(p.abs_transform()) else {
                    continue;
                };
                if let Some(st) = p.stroke() {
                    out.strokes.push((path.clone(), st.width().get()));
                }
                if p.fill().is_some() {
                    out.fills.push(path);
                }
            }
            _ => {}
        }
    }
}

fn load(svg: &[u8]) -> Result<IconPaths> {
    let tree = usvg::Tree::from_data(svg, &usvg::Options::default())
        .map_err(|e| anyhow::anyhow!("{e}"))?;
    let mut out = IconPaths {
        strokes: Vec::new(),
        fills: Vec::new(),
        units: tree.size().width(),
    };
    collect(tree.root(), &mut out);
    anyhow::ensure!(
        !out.strokes.is_empty() || !out.fills.is_empty(),
        "icon has no paths"
    );
    Ok(out)
}

/// Parsed once per process and shared read-only across all render workers
/// (4× less startup SVG parsing and 4× less icon path RAM).
fn shared_icons() -> Result<&'static Arc<HashMap<&'static str, IconPaths>>> {
    static ICONS: OnceLock<Arc<HashMap<&'static str, IconPaths>>> = OnceLock::new();
    if let Some(m) = ICONS.get() {
        return Ok(m);
    }
    let mut icons = HashMap::with_capacity(ICON_NAMES.len());
    for name in ICON_NAMES {
        let svg = icon_svg(name).context(*name)?;
        icons.insert(*name, load(svg).with_context(|| format!("icon {name}"))?);
    }
    Ok(ICONS.get_or_init(|| Arc::new(icons)))
}

pub struct IconCache {
    icons: Arc<HashMap<&'static str, IconPaths>>,
}

impl IconCache {
    pub fn new() -> Result<Self> {
        Ok(Self {
            icons: shared_icons()?.clone(),
        })
    }

    pub fn has(&self, name: &str) -> bool {
        self.icons.contains_key(name)
    }

    /// Draw `name` centred at (cx, cy + dy), `size` px across at scale 1.0.
    #[allow(clippy::too_many_arguments)]
    pub fn draw(
        &self,
        px: &mut Pixmap,
        name: &str,
        cx: f32,
        cy: f32,
        size: f32,
        color: Color,
        alpha: f32,
        scale: f32,
        dy: f32,
    ) {
        if alpha <= 0.0 || scale <= 0.0 {
            return;
        }
        let Some(icon) = self.icons.get(name) else {
            return;
        };
        let k = scale * size / icon.units;
        let ts = Transform::from_translate(cx, cy + dy)
            .pre_scale(k, k)
            .pre_translate(-icon.units / 2.0, -icon.units / 2.0);
        let p = paint(color, alpha);
        for (path, width) in &icon.strokes {
            let stroke = Stroke {
                width: *width,
                line_cap: LineCap::Round,
                line_join: LineJoin::Round,
                ..Stroke::default()
            };
            px.stroke_path(path, &p, &stroke, ts, None);
        }
        for path in &icon.fills {
            px.fill_path(path, &p, FillRule::Winding, ts, None);
        }
    }

    /// Stroke the outline of `name`'s filled shape so that `width` px of it
    /// shows outside the icon drawn at the same place and size.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_outline(
        &self,
        px: &mut Pixmap,
        name: &str,
        cx: f32,
        cy: f32,
        size: f32,
        width: f32,
        color: Color,
        alpha: f32,
    ) {
        if alpha <= 0.0 || width <= 0.0 || size <= 0.0 {
            return;
        }
        let Some(icon) = self.icons.get(name) else {
            return;
        };
        let k = size / icon.units;
        let ts = Transform::from_translate(cx, cy)
            .pre_scale(k, k)
            .pre_translate(-icon.units / 2.0, -icon.units / 2.0);
        // half of the stroke lies inside the shape, under the icon
        let stroke = Stroke {
            width: 2.0 * width / k,
            line_cap: LineCap::Round,
            line_join: LineJoin::Round,
            ..Stroke::default()
        };
        let p = paint(color, alpha);
        for path in &icon.fills {
            px.stroke_path(path, &p, &stroke, ts, None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::theme::WHITE;

    fn lit_bbox(p: &Pixmap) -> Option<(u32, u32, u32, u32)> {
        let w = p.width();
        let mut b: Option<(u32, u32, u32, u32)> = None;
        for y in 0..p.height() {
            for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                if p.data()[i] > 40 {
                    b = Some(match b {
                        None => (x, y, x, y),
                        Some((x0, y0, x1, y1)) => (x0.min(x), y0.min(y), x1.max(x), y1.max(y)),
                    });
                }
            }
        }
        b
    }

    #[test]
    fn every_role_icon_is_bundled_and_draws_inside_its_box() {
        let cache = IconCache::new().unwrap();
        for r in rackscreen_core::theme::Role::ALL {
            assert!(cache.has(r.icon()), "{r:?} -> {}", r.icon());
            let mut px = Pixmap::new(40, 40).unwrap();
            cache.draw(
                &mut px,
                r.icon(),
                20.0,
                20.0,
                22.0,
                Color::hex(0xFFFFFF),
                1.0,
                1.0,
                0.0,
            );
            let lit: Vec<(u32, u32)> = (0..40u32)
                .flat_map(|y| (0..40u32).map(move |x| (x, y)))
                .filter(|&(x, y)| px.data()[((y * 40 + x) * 4 + 3) as usize] > 0)
                .collect();
            assert!(!lit.is_empty(), "{r:?} draws nothing");
            let (x0, x1) = (
                lit.iter().map(|p| p.0).min().unwrap(),
                lit.iter().map(|p| p.0).max().unwrap(),
            );
            let (y0, y1) = (
                lit.iter().map(|p| p.1).min().unwrap(),
                lit.iter().map(|p| p.1).max().unwrap(),
            );
            assert!(
                (x1 - x0).max(y1 - y0) >= 15,
                "{r:?} fills most of its 22 px box: {}x{}",
                x1 - x0,
                y1 - y0
            );
            assert!(
                lit.iter()
                    .all(|&(x, y)| (8..=32).contains(&x) && (8..=32).contains(&y)),
                "{r:?} spills out of its 22 px box"
            );
        }
    }

    #[test]
    fn all_icons_load() {
        let c = IconCache::new().unwrap();
        for n in ICON_NAMES {
            assert!(c.has(n), "{n}");
        }
        assert!(!c.has("nope"));
    }

    #[test]
    fn icon_is_centred_and_sized() {
        let c = IconCache::new().unwrap();
        let mut p = Pixmap::new(240, 240).unwrap();
        p.fill(tiny_skia::Color::BLACK);
        c.draw(&mut p, "arrow-up", 120.0, 98.0, 72.0, WHITE, 1.0, 1.0, 0.0);
        let (x0, y0, x1, y1) = lit_bbox(&p).unwrap();
        let cx = (x0 + x1) as f32 / 2.0;
        let cy = (y0 + y1) as f32 / 2.0;
        assert!((cx - 120.0).abs() <= 1.5, "cx {cx}");
        assert!((cy - 98.0).abs() <= 1.5, "cy {cy}");
        let w = (x1 - x0).max(y1 - y0) as f32;
        assert!(w > 40.0 && w <= 74.0, "size {w}");
    }

    #[test]
    fn em_icons_use_their_own_viewbox_units() {
        let c = IconCache::new().unwrap();
        let mut p = Pixmap::new(240, 240).unwrap();
        p.fill(tiny_skia::Color::BLACK);
        c.draw(&mut p, "em-solar", 60.0, 60.0, 26.0, WHITE, 1.0, 1.0, 0.0);
        let (x0, y0, x1, y1) = lit_bbox(&p).unwrap();
        let cx = (x0 + x1) as f32 / 2.0;
        let cy = (y0 + y1) as f32 / 2.0;
        assert!((cx - 60.0).abs() <= 1.5, "cx {cx}");
        assert!((cy - 60.0).abs() <= 1.5, "cy {cy}");
        let w = (x1 - x0) as f32;
        assert!((18.0..=28.0).contains(&w), "width {w}");

        let mut q = Pixmap::new(240, 240).unwrap();
        q.fill(tiny_skia::Color::BLACK);
        c.draw(&mut q, "em-coal", 120.0, 120.0, 60.0, WHITE, 1.0, 1.0, 0.0);
        assert!(lit_bbox(&q).is_some(), "em-coal drew nothing");
    }

    #[test]
    fn scale_and_dy_apply() {
        let c = IconCache::new().unwrap();
        let mut a = Pixmap::new(240, 240).unwrap();
        a.fill(tiny_skia::Color::BLACK);
        c.draw(&mut a, "arrow-up", 120.0, 120.0, 72.0, WHITE, 1.0, 1.0, 0.0);
        let mut b = Pixmap::new(240, 240).unwrap();
        b.fill(tiny_skia::Color::BLACK);
        c.draw(
            &mut b, "arrow-up", 120.0, 120.0, 72.0, WHITE, 1.0, 1.2, 10.0,
        );
        let (ax0, ay0, ax1, _) = lit_bbox(&a).unwrap();
        let (bx0, by0, bx1, _) = lit_bbox(&b).unwrap();
        assert!(bx1 - bx0 > ax1 - ax0, "scaled wider");
        assert!(by0 > ay0, "moved down");
    }
}
