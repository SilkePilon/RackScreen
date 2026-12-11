//! Pure scene description: what to draw on one screen at one instant.

use crate::anim::Secs;
use crate::model::Model;
pub use crate::p2::font::FontId;
use crate::p2::screen::compose;
use crate::p2::ui::ScreenUi;
use crate::shows::world::WorldFrame;
use crate::theme::{Color, Role, BLACK};

/// An axis-aligned clip in screen pixels for text runs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ClipRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Drawable {
    Clear(Color),
    Icon {
        name: &'static str,
        cx: f32,
        cy: f32,
        size: f32,
        color: Color,
        alpha: f32,
        scale: f32,
        dy: f32,
    },
    /// A stroked arc with round caps; angles clockwise from 12 o'clock.
    Arc {
        cx: f32,
        cy: f32,
        r: f32,
        width: f32,
        start_deg: f32,
        sweep_deg: f32,
        color: Color,
        alpha: f32,
    },
    RoundRect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        r: f32,
        color: Color,
        alpha: f32,
    },
    Polygon {
        points: Vec<(f32, f32)>,
        color: Color,
        alpha: f32,
    },
    Ellipse {
        cx: f32,
        cy: f32,
        rx: f32,
        ry: f32,
        color: Color,
        alpha: f32,
    },
    /// Open stroked path with round joins and caps. The points are shared:
    /// a scene is rebuilt every frame, a long path (the ISS track) is not.
    Polyline {
        points: Points,
        width: f32,
        color: Color,
        alpha: f32,
    },
    /// A `Polyline` drawn as round-capped dashes, `on` px long and `off` px
    /// apart along the path.
    Dashed {
        points: Points,
        width: f32,
        on: f32,
        off: f32,
        color: Color,
        alpha: f32,
    },
    /// The outline of an icon's shape, `width` px outside it: drawn under
    /// the same `Icon` it keeps the icon readable on a busy background.
    IconOutline {
        name: &'static str,
        cx: f32,
        cy: f32,
        size: f32,
        width: f32,
        color: Color,
        alpha: f32,
    },
    /// The Earth as an orthographic globe of radius `r` at the screen
    /// centre, seen from above `(cam_lat, cam_lon)` and lit by a sun above
    /// `(sun_lat, sun_lon)`; degrees. Costly to rasterise: keep it in the
    /// scene's base so its raster is reused while the parameters are equal.
    Globe {
        cam_lat: f32,
        cam_lon: f32,
        sun_lat: f32,
        sun_lon: f32,
        r: f32,
    },
    /// Text placed by core: left edge `x`, baseline `baseline`.
    Run {
        x: f32,
        baseline: f32,
        text: String,
        font: FontId,
        px: f32,
        letter_spacing: f32,
        color: Color,
        alpha: f32,
        clip: Option<ClipRect>,
    },
    /// Album art scaled into a `size` square at `(x, y)` with corner radius `r`.
    Cover {
        cover: crate::event::CoverRef,
        x: f32,
        y: f32,
        size: f32,
        r: f32,
        alpha: f32,
    },
    /// A pixel-show world: columns `x0..x0 + 60` of `frame`, scaled ×4.
    World {
        frame: WorldRef,
        x0: u32,
    },
    /// Frame `frame` of a decoded GIF, copied over the whole screen.
    Image {
        frames: crate::gif::GifRef,
        frame: u16,
    },
    /// A live video picture, copied over the whole screen.
    Video(crate::video::VideoRef),
}

/// The points of a path, shared so a copy of the drawable copies no points.
pub type Points = std::sync::Arc<[(f32, f32)]>;

/// A shared world frame, compared by identity: all screens of one tick hold
/// the same `Arc`, and a new frame is a new `Arc`.
#[derive(Clone)]
pub struct WorldRef(pub std::sync::Arc<WorldFrame>);

impl PartialEq for WorldRef {
    fn eq(&self, other: &Self) -> bool {
        std::sync::Arc::ptr_eq(&self.0, &other.0)
    }
}

impl std::fmt::Debug for WorldRef {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "WorldRef({}x60 @ {:p})",
            self.0.width,
            std::sync::Arc::as_ptr(&self.0)
        )
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Scene {
    pub items: Vec<Drawable>,
    /// `items[..base_len]` rarely change (clear, ring track, top icon, card
    /// background); the renderer may reuse a cached raster of them.
    pub base_len: usize,
    /// Brightness of the whole frame, 1.0 = normal; below 1 during a screen
    /// change (crossfade via black).
    pub fade: f32,
}

impl Default for Scene {
    fn default() -> Self {
        Scene::new()
    }
}

impl Scene {
    pub fn new() -> Self {
        Self {
            items: vec![Drawable::Clear(BLACK)],
            base_len: 0,
            fade: 1.0,
        }
    }
    pub fn push(&mut self, d: Drawable) {
        self.items.push(d);
    }
}

/// What one screen shows this frame: a scene, or two blended by a
/// transition style (`scene` is the outgoing one).
#[derive(Clone, Debug, PartialEq)]
pub struct ScreenFrame {
    pub scene: Scene,
    pub blend: Option<Blend>,
}

/// The incoming side of a two-frame transition at `t` (0 = all `scene`,
/// 1 = all `to`).
#[derive(Clone, Debug, PartialEq)]
pub struct Blend {
    pub to: Scene,
    pub kind: crate::transition::Kind,
    pub t: f32,
}

impl ScreenFrame {
    pub fn single(scene: Scene) -> Self {
        ScreenFrame { scene, blend: None }
    }
}

impl From<Scene> for ScreenFrame {
    fn from(scene: Scene) -> Self {
        ScreenFrame::single(scene)
    }
}

pub fn role_scene(model: &Model, role: Role, now: Secs, ui: &mut ScreenUi) -> Scene {
    // `sen` keeps the widget state of whichever screen it draws (its own or
    // the ISS globe's)
    if role == Role::Sen {
        return model.sen_scene(now, ui);
    }
    ui.for_role(role);
    match role {
        Role::PowerMix => crate::p2::roles::power_mix::power_mix_scene(model, now, ui),
        Role::Music => crate::p2::roles::music::music_scene(model, now, ui),
        Role::Iss => crate::p2::roles::iss::iss_scene(model, now, ui),
        Role::PortWatch => crate::p2::roles::portwatch::portwatch_scene(model, now, ui),
        Role::AiModels => crate::p2::roles::ai_models::ai_models_scene(model, now, ui),
        Role::Gif(index) => model.gif_scene(index, now, ui),
        // `sen` returned above
        _ => {
            let screen = crate::p2::roles::screen(model, role, now)
                .expect("every other role has a P2 builder");
            compose(&screen, ui, now)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::event::{Event, LinkTarget, Torrent};
    use crate::model::Thresholds;

    fn model_with_cpu(pct: f32) -> Model {
        let mut m = Model::new(Thresholds::default());
        m.apply(
            Event::Metrics {
                cpu_pct: pct,
                mem_pct: 10.0,
                mem_used_gb: 1.0,
                mem_total_gb: 8.0,
                hot_cpu: None,
                hot_mem: None,
            },
            0.0,
        );
        m
    }
    fn icons(s: &Scene) -> Vec<&'static str> {
        s.items
            .iter()
            .filter_map(|d| match d {
                Drawable::Icon { name, .. } => Some(*name),
                _ => None,
            })
            .collect()
    }
    fn has_run(s: &Scene, t: &str) -> bool {
        s.items
            .iter()
            .any(|d| matches!(d, Drawable::Run { text, .. } if text == t))
    }
    #[test]
    fn cpu_scene_is_a_p2_tile() {
        let m = model_with_cpu(42.0);
        let s = role_scene(&m, Role::Cpu, 5.0, &mut ScreenUi::new());
        assert!(matches!(s.items[0], Drawable::Clear(_)));
        assert_eq!(icons(&s), vec!["ms-memory"], "the top icon and no other");
    }
    #[test]
    fn health_scene_switches_to_torrent_mode() {
        let mut m = Model::new(Thresholds::default());
        m.apply(
            Event::NodeSnapshot {
                ready: 2,
                total: 2,
                not_ready: vec![],
            },
            0.0,
        );
        let nodes = role_scene(&m, Role::Health, 0.0, &mut ScreenUi::new());
        assert_eq!(icons(&nodes), vec!["ms-monitor_heart"]);
        assert!(!has_run(&nodes, "dl-a"));
        m.apply(
            Event::Link {
                target: LinkTarget::QBittorrent,
                up: true,
            },
            0.0,
        );
        m.apply(
            Event::Torrents(vec![Torrent {
                name: "dl-a".into(),
                progress: 50.0,
                eta_secs: 60,
                speed_bps: 2_097_152,
            }]),
            0.0,
        );
        let dl = role_scene(&m, Role::Health, 1.0, &mut ScreenUi::new());
        assert_eq!(icons(&dl), vec!["ms-monitor_heart"], "same role, same icon");
        assert!(
            has_run(&dl, "Downloads · dl-a"),
            "Downloads and the torrent's name in the pill"
        );
    }
}
