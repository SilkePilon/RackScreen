//! Desktop simulator: one minifb window showing every panel as a round screen.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use minifb::{Key, KeyRepeat, Window, WindowOptions};

#[cfg(test)]
use rackscreen_render::frame::Rect;

use crate::{Display, PackedFrame};

const PANEL: usize = 240;
const PAD: usize = 20;
const CELL: usize = PANEL + PAD;
const BG: u32 = 0x0a0a0a;
const BEZEL_A: u32 = 0x141414;
const BEZEL_B: u32 = 0x202020;

/// Inclusive-exclusive `[x0, x1)` of visible pixels on each row of the round
/// `PANEL × PANEL` disc (`d <= 120.0`), computed once.
fn disc_chords() -> &'static [(usize, usize); PANEL] {
    static CHORDS: OnceLock<[(usize, usize); PANEL]> = OnceLock::new();
    CHORDS.get_or_init(|| {
        let c = PANEL as f32 / 2.0 - 0.5;
        let mut out = [(0usize, 0usize); PANEL];
        for (y, slot) in out.iter_mut().enumerate() {
            let dy = y as f32 - c;
            let mut x0 = PANEL;
            let mut x1 = 0usize;
            for x in 0..PANEL {
                let dx = x as f32 - c;
                if (dx * dx + dy * dy).sqrt() <= 120.0 {
                    x0 = x0.min(x);
                    x1 = x + 1;
                }
            }
            *slot = if x0 < x1 { (x0, x1) } else { (0, 0) };
        }
        out
    })
}

pub struct SimHub {
    window: Window,
    buf: Arc<Mutex<Vec<u32>>>,
    dirty: Arc<AtomicBool>,
    w: usize,
    h: usize,
    key_tx: Sender<char>,
}

pub struct SimPanel {
    buf: Arc<Mutex<Vec<u32>>>,
    dirty: Arc<AtomicBool>,
    stride: usize,
    ox: usize,
    oy: usize,
    asleep: bool,
}

fn layout(n: usize, grid: bool) -> (usize, usize, Vec<(usize, usize)>) {
    if grid {
        let cols = 2;
        let rows = n.div_ceil(cols);
        let origins = (0..n)
            .map(|i| (PAD + (i % cols) * CELL, PAD + (i / cols) * CELL))
            .collect();
        (PAD + cols * CELL, PAD + rows * CELL, origins)
    } else {
        let origins = (0..n).map(|i| (PAD, PAD + i * CELL)).collect();
        (PAD + CELL, PAD + n * CELL, origins)
    }
}

/// The simulator's key map: everything the fake source understands.
fn key_char(key: Key) -> Option<char> {
    Some(match key {
        Key::Key1 => '1',
        Key::Key2 => '2',
        Key::Key3 => '3',
        Key::Key4 => '4',
        Key::Key5 => '5',
        Key::Key6 => '6',
        Key::Key7 => '7',
        Key::Key8 => '8',
        Key::Key9 => '9',
        Key::Key0 => '0',
        Key::T => 't',
        Key::N => 'n',
        Key::H => 'h',
        Key::P => 'p',
        Key::U => 'u',
        Key::D => 'd',
        Key::G => 'g',
        Key::R => 'r',
        Key::F => 'f',
        Key::L => 'l',
        Key::W => 'w',
        Key::I => 'i',
        Key::S => 's',
        Key::X => 'x',
        _ => return None,
    })
}

fn draw_bezel(buf: &mut [u32], stride: usize, ox: usize, oy: usize) {
    let c = PANEL as f32 / 2.0 - 0.5;
    for y in 0..PANEL {
        for x in 0..PANEL {
            let d = ((x as f32 - c).powi(2) + (y as f32 - c).powi(2)).sqrt();
            let v = if d <= 120.0 {
                0
            } else if d <= 125.0 {
                BEZEL_A
            } else if d <= 127.0 {
                BEZEL_B
            } else {
                continue;
            };
            buf[(oy + y) * stride + ox + x] = v;
        }
    }
}

impl SimHub {
    pub fn new(n: usize, grid: bool, key_tx: Sender<char>) -> Result<(SimHub, Vec<SimPanel>)> {
        let (w, h, origins) = layout(n, grid);
        let mut init = vec![BG; w * h];
        for &(ox, oy) in &origins {
            draw_bezel(&mut init, w, ox, oy);
        }
        let buf = Arc::new(Mutex::new(init));
        let dirty = Arc::new(AtomicBool::new(true));
        let window =
            Window::new("RackScreen sim", w, h, WindowOptions::default()).context("open window")?;
        let panels = origins
            .iter()
            .map(|&(ox, oy)| SimPanel {
                buf: buf.clone(),
                dirty: dirty.clone(),
                stride: w,
                ox,
                oy,
                asleep: false,
            })
            .collect();
        Ok((
            SimHub {
                window,
                buf,
                dirty,
                w,
                h,
                key_tx,
            },
            panels,
        ))
    }

    /// Blocks on the window loop until the window closes, Escape is pressed, or `stop` is set.
    pub fn run(mut self, stop: Arc<AtomicBool>) {
        self.window.set_target_fps(60);
        let mut frames = 0u32;
        let mut last = Instant::now();
        let mut snapshot = vec![BG; self.w * self.h];
        while self.window.is_open()
            && !self.window.is_key_down(Key::Escape)
            && !stop.load(Ordering::Relaxed)
        {
            for key in self.window.get_keys_pressed(KeyRepeat::No) {
                if let Some(ch) = key_char(key) {
                    let _ = self.key_tx.send(ch);
                }
            }
            if self.dirty.swap(false, Ordering::AcqRel) {
                let guard = self.buf.lock().unwrap();
                snapshot.copy_from_slice(&guard);
                drop(guard);
                if self
                    .window
                    .update_with_buffer(&snapshot, self.w, self.h)
                    .is_err()
                {
                    break;
                }
            } else {
                self.window.update();
            }
            frames += 1;
            if last.elapsed() >= Duration::from_secs(1) {
                self.window.set_title(&format!("RackScreen sim  {frames} fps  [1-8 events, 9/0 volume, h hot, t torrent, n night, b boot, u ups, d app, g push, r star, f ci, l thunder, w rain, i iss, Esc quit]"));
                frames = 0;
                last = Instant::now();
            }
        }
        stop.store(true, Ordering::Relaxed);
    }
}

impl SimPanel {
    /// For tests: a panel drawing into a caller-provided buffer.
    pub fn with_buffer(buf: Arc<Mutex<Vec<u32>>>, stride: usize, ox: usize, oy: usize) -> Self {
        Self {
            buf,
            dirty: Arc::new(AtomicBool::new(false)),
            stride,
            ox,
            oy,
            asleep: false,
        }
    }

    fn blit(&self, frame: &PackedFrame) {
        let chords = disc_chords();
        let mut buf = self.buf.lock().unwrap();
        for (r, bytes) in frame.slices() {
            let rw = r.w as usize;
            let rx = r.x as usize;
            let ry = r.y as usize;
            let rh = r.h as usize;
            let pairs = bytes.as_chunks::<2>().0;
            for row in 0..rh {
                let y = ry + row;
                if y >= PANEL {
                    break;
                }
                let (cx0, cx1) = chords[y];
                let x0 = rx.max(cx0);
                let x1 = (rx + rw).min(cx1);
                if x0 >= x1 {
                    continue;
                }
                let src_base = row * rw + (x0 - rx);
                let dst_base = (self.oy + y) * self.stride + self.ox + x0;
                let n = x1 - x0;
                for (dst, px) in buf[dst_base..dst_base + n]
                    .iter_mut()
                    .zip(&pairs[src_base..src_base + n])
                {
                    let v = u16::from_be_bytes(*px) as u32;
                    let (r5, g6, b5) = ((v >> 11) & 0x1F, (v >> 5) & 0x3F, v & 0x1F);
                    *dst = ((r5 << 3) | (r5 >> 2)) << 16
                        | ((g6 << 2) | (g6 >> 4)) << 8
                        | ((b5 << 3) | (b5 >> 2));
                }
            }
        }
        self.dirty.store(true, Ordering::Release);
    }
}

impl Display for SimPanel {
    fn push(&mut self, frame: &PackedFrame) -> anyhow::Result<()> {
        if self.asleep {
            return Ok(());
        }
        self.blit(frame);
        Ok(())
    }

    fn sleep(&mut self) -> anyhow::Result<()> {
        let chords = disc_chords();
        let mut buf = self.buf.lock().unwrap();
        for (y, &(x0, x1)) in chords.iter().enumerate() {
            if x0 < x1 {
                let base = (self.oy + y) * self.stride + self.ox;
                buf[base + x0..base + x1].fill(0);
            }
        }
        self.dirty.store(true, Ordering::Release);
        self.asleep = true;
        Ok(())
    }

    fn wake(&mut self) -> anyhow::Result<()> {
        self.asleep = false;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layouts() {
        let (w, h, o) = layout(4, false);
        assert_eq!((w, h), (280, 1060));
        assert_eq!(o[3], (20, 800));
        let (w, h, o) = layout(4, true);
        assert_eq!((w, h), (540, 540));
        assert_eq!(o[3], (280, 280));
    }

    #[test]
    fn keys_forward_every_fake_command() {
        for (key, ch) in [
            (Key::Key9, '9'),
            (Key::Key0, '0'),
            (Key::H, 'h'),
            (Key::P, 'p'),
            (Key::Key1, '1'),
            (Key::T, 't'),
            (Key::N, 'n'),
            (Key::U, 'u'),
            (Key::D, 'd'),
            (Key::G, 'g'),
            (Key::R, 'r'),
            (Key::F, 'f'),
            (Key::L, 'l'),
            (Key::W, 'w'),
            (Key::I, 'i'),
            (Key::X, 'x'),
        ] {
            assert_eq!(key_char(key), Some(ch));
        }
        assert_eq!(key_char(Key::Escape), None);
    }

    #[test]
    fn panel_masks_to_circle_and_sleeps() {
        let stride = 280;
        let buf = Arc::new(Mutex::new(vec![BG; stride * 280]));
        {
            let mut b = buf.lock().unwrap();
            draw_bezel(&mut b, stride, 20, 20);
        }
        let mut panel = SimPanel::with_buffer(buf.clone(), stride, 20, 20);
        let white = PackedFrame {
            rects: vec![Rect::full()],
            bytes: vec![0xFF; 240 * 240 * 2],
        };
        panel.push(&white).unwrap();
        {
            let b = buf.lock().unwrap();
            assert_eq!(
                b[(20 + 120) * stride + 20 + 120],
                0xffffff,
                "centre is white"
            );
            assert_eq!(
                b[(20) * stride + 20],
                BG,
                "corner outside circle keeps bezel background"
            );
        }
        panel.sleep().unwrap();
        panel.push(&white).unwrap();
        assert_eq!(
            buf.lock().unwrap()[(20 + 120) * stride + 20 + 120],
            0,
            "asleep panel ignores frames"
        );
        panel.wake().unwrap();
        panel.push(&white).unwrap();
        assert_eq!(
            buf.lock().unwrap()[(20 + 120) * stride + 20 + 120],
            0xffffff
        );
    }
}
