//! Glyph rasterising with fontdue: straight runs.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

use anyhow::Result;
use fontdue::Metrics;
use rackscreen_core::p2::font::{font, FontId};
use rackscreen_core::scene::ClipRect;
use rackscreen_core::theme::Color;
use tiny_skia::Pixmap;

type GlyphKey = (FontId, char, u32);
type GlyphEntry = Arc<(Metrics, Box<[u8]>)>;

/// Shared global glyph bitmap store so all four render workers share the exact
/// same rasterized alpha masks in RAM instead of duplicating them 4×.
const GLOBAL_GLYPH_CACHE: usize = 2048;
/// Small lock-free per-worker L1 cache of `Arc` handles.
const LOCAL_GLYPH_CACHE: usize = 512;

fn shared_glyphs() -> &'static RwLock<HashMap<GlyphKey, GlyphEntry>> {
    static CACHE: OnceLock<RwLock<HashMap<GlyphKey, GlyphEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// The faces are core's parsed Outfit (`p2::font::font`), one copy shared by
/// every render thread (2.6 MB a set).
pub struct TextRenderer {
    /// Per-worker L1 cache pointing into the shared glyph bitmaps: zero
    /// cloning and zero lock contention on hits.
    run_cache: HashMap<GlyphKey, GlyphEntry>,
}

impl TextRenderer {
    pub fn new() -> Result<Self> {
        Ok(Self {
            run_cache: HashMap::new(),
        })
    }

    /// Size quantised to half pixels, so a rolling hero does not fill the cache.
    #[inline]
    fn half_px(px: f32) -> u32 {
        (px * 2.0).round().max(1.0) as u32
    }

    fn font_glyph(&mut self, id: FontId, ch: char, half: u32) -> &(Metrics, Box<[u8]>) {
        let key = (id, ch, half);
        if !self.run_cache.contains_key(&key) {
            let entry = {
                let shared = shared_glyphs();
                let hit = shared.read().unwrap().get(&key).cloned();
                if let Some(hit) = hit {
                    hit
                } else {
                    let (m, bmp) = font(id).rasterize(ch, half as f32 * 0.5);
                    let e: GlyphEntry = Arc::new((m, bmp.into_boxed_slice()));
                    let mut w = shared.write().unwrap();
                    if w.len() >= GLOBAL_GLYPH_CACHE {
                        w.clear();
                    }
                    w.entry(key).or_insert_with(|| e.clone()).clone()
                }
            };
            if self.run_cache.len() >= LOCAL_GLYPH_CACHE {
                self.run_cache.clear();
            }
            self.run_cache.insert(key, entry);
        }
        self.run_cache.get(&key).expect("just inserted")
    }

    /// Draw `text` with its left edge at `x` and its baseline at `baseline`,
    /// `letter_spacing` px between characters, optionally clipped.
    #[allow(clippy::too_many_arguments)]
    pub fn draw_run(
        &mut self,
        pix: &mut Pixmap,
        text: &str,
        font: FontId,
        px: f32,
        x: f32,
        baseline: f32,
        letter_spacing: f32,
        color: Color,
        alpha: f32,
        clip: Option<ClipRect>,
    ) {
        if alpha <= 0.0 || text.is_empty() || color.a == 0 {
            return;
        }
        let eff_a = ((alpha.clamp(0.0, 1.0) * (color.a as f32 / 255.0)) * 255.0).round() as u32;
        if eff_a == 0 {
            return;
        }
        let pw = pix.width() as i32;
        let ph = pix.height() as i32;
        let (cx0, cy0, cx1, cy1) = match clip {
            Some(c) => (
                (c.x.floor() as i32).max(0),
                (c.y.floor() as i32).max(0),
                ((c.x + c.w).ceil() as i32).min(pw),
                ((c.y + c.h).ceil() as i32).min(ph),
            ),
            None => (0, 0, pw, ph),
        };
        if cx0 >= cx1 || cy0 >= cy1 {
            return;
        }
        let half = Self::half_px(px);
        let base = baseline.round() as i32;
        let pw_usize = pw as usize;
        let (cr, cg, cb) = (color.r as u32, color.g as u32, color.b as u32);
        let opaque = [color.r, color.g, color.b, 255];
        let mut pen = x;
        for ch in text.chars() {
            let (m, bitmap) = self.font_glyph(font, ch, half);
            let m = *m;
            let gx = pen.round() as i32 + m.xmin;
            let gtop = base - (m.height as i32 + m.ymin);
            pen += m.advance_width + letter_spacing;
            if m.width == 0 || m.height == 0 {
                continue;
            }
            let r0 = (cy0 - gtop).max(0);
            let r1 = (cy1 - gtop).min(m.height as i32);
            let c0 = (cx0 - gx).max(0);
            let c1 = (cx1 - gx).min(m.width as i32);
            if r0 >= r1 || c0 >= c1 {
                continue;
            }
            let pixels = pix.data_mut().as_chunks_mut::<4>().0;
            let (r0, r1, c0, c1) = (r0 as usize, r1 as usize, c0 as usize, c1 as usize);
            let gw = m.width;
            for row in r0..r1 {
                let y = (gtop + row as i32) as usize;
                let dst_row = &mut pixels[y * pw_usize + (gx + c0 as i32) as usize
                    ..y * pw_usize + (gx + c1 as i32) as usize];
                let src_row = &bitmap[row * gw + c0..row * gw + c1];
                if eff_a == 255 {
                    for (dst, &cov) in dst_row.iter_mut().zip(src_row) {
                        if cov == 0 {
                            continue;
                        }
                        if cov == 255 {
                            *dst = opaque;
                        } else {
                            let a = cov as u32;
                            let inv = 255 - a;
                            let vr = dst[0] as u32 * inv + cr * a + 128;
                            let vg = dst[1] as u32 * inv + cg * a + 128;
                            let vb = dst[2] as u32 * inv + cb * a + 128;
                            *dst = [
                                ((vr + (vr >> 8)) >> 8) as u8,
                                ((vg + (vg >> 8)) >> 8) as u8,
                                ((vb + (vb >> 8)) >> 8) as u8,
                                255,
                            ];
                        }
                    }
                } else {
                    for (dst, &cov) in dst_row.iter_mut().zip(src_row) {
                        if cov == 0 {
                            continue;
                        }
                        let t = cov as u32 * eff_a + 128;
                        let a = (t + (t >> 8)) >> 8;
                        if a == 0 {
                            continue;
                        }
                        let inv = 255 - a;
                        let vr = dst[0] as u32 * inv + cr * a + 128;
                        let vg = dst[1] as u32 * inv + cg * a + 128;
                        let vb = dst[2] as u32 * inv + cb * a + 128;
                        *dst = [
                            ((vr + (vr >> 8)) >> 8) as u8,
                            ((vg + (vg >> 8)) >> 8) as u8,
                            ((vb + (vb >> 8)) >> 8) as u8,
                            255,
                        ];
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::p2::font::FontId;
    use rackscreen_core::scene::ClipRect;
    use rackscreen_core::theme::WHITE;

    #[test]
    fn draw_run_places_left_edge_and_baseline() {
        let mut t = TextRenderer::new().unwrap();
        let mut p = Pixmap::new(120, 60).unwrap();
        p.fill(tiny_skia::Color::BLACK);
        t.draw_run(
            &mut p,
            "H",
            FontId::Bold,
            20.0,
            10.0,
            40.0,
            0.0,
            WHITE,
            1.0,
            None,
        );
        let (x0, _, _, y1) = lit_bbox(&p).expect("drawn");
        assert!((10..=13).contains(&x0), "left edge near x: {x0}");
        assert!((38..=40).contains(&y1), "bottom on the baseline: {y1}");
    }

    #[test]
    fn draw_run_letter_spacing_and_clip() {
        let mut t = TextRenderer::new().unwrap();
        let mut a = Pixmap::new(120, 60).unwrap();
        a.fill(tiny_skia::Color::BLACK);
        t.draw_run(
            &mut a,
            "HH",
            FontId::Bold,
            20.0,
            10.0,
            40.0,
            0.0,
            WHITE,
            1.0,
            None,
        );
        let mut b = Pixmap::new(120, 60).unwrap();
        b.fill(tiny_skia::Color::BLACK);
        t.draw_run(
            &mut b,
            "HH",
            FontId::Bold,
            20.0,
            10.0,
            40.0,
            4.0,
            WHITE,
            1.0,
            None,
        );
        let wa = lit_bbox(&a).unwrap().2;
        let wb = lit_bbox(&b).unwrap().2;
        assert_eq!(wb - wa, 4, "one gap of 4 px");
        let mut c = Pixmap::new(120, 60).unwrap();
        c.fill(tiny_skia::Color::BLACK);
        let clip = ClipRect {
            x: 0.0,
            y: 0.0,
            w: 16.0,
            h: 60.0,
        };
        t.draw_run(
            &mut c,
            "HH",
            FontId::Bold,
            20.0,
            10.0,
            40.0,
            0.0,
            WHITE,
            1.0,
            Some(clip),
        );
        assert!(lit_bbox(&c).unwrap().2 <= 15, "clipped at x = 16");
        t.draw_run(
            &mut c,
            "HH",
            FontId::Medium,
            20.0,
            10.0,
            40.0,
            0.0,
            WHITE,
            0.0,
            None,
        );
    }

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
}
