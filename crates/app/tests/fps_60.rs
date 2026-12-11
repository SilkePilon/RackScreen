//! End-to-end 4-screen 60 FPS hardware-bus simulation benchmark.
//!
//! Spawns the real `RenderLoop`, four `ScreenWorker` threads, and four display
//! threads sharing two simulated 50 MHz SPI buses (`SPI0` @ 5.8 MB/s for
//! screens 0 & 1, `SPI1` @ 4.4 MB/s for screens 2 & 3) and drives all four
//! screens simultaneously at 60 FPS for 3 seconds while metrics update every
//! 0.5 s (continuous ring glides, rolling heroes, and Health live pulse).
//!
//! Run in release:
//!     cargo test --release -p rackscreen-app --test fps_60 -- --ignored --nocapture

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use rackscreen_app::hub::Hub;
use rackscreen_app::logs::LogSink;
use rackscreen_app::runloop::{LinkCfg, NightWindow, RenderLoop, ScreenSlot};
use rackscreen_core::event::{Event, LinkTarget};
use rackscreen_core::model::Thresholds;
use rackscreen_core::screens::Entry;
use rackscreen_core::shows::schedule::ShowScheduler;
use rackscreen_core::shows::world::Layout;
use rackscreen_core::theme::Role;
use rackscreen_core::transition::Transitions;
use rackscreen_display::{spawn_display_thread, Display, Mailbox, PackedFrame};
use rackscreen_render::frame::Orient;

struct SimSpiDisplay {
    bus: Arc<Mutex<()>>,
    bytes_per_sec: f64,
    rect_overhead_us: f64,
}

impl Display for SimSpiDisplay {
    fn push(&mut self, frame: &PackedFrame) -> anyhow::Result<()> {
        let wire_us = (frame.bytes.len() as f64 / self.bytes_per_sec) * 1_000_000.0
            + frame.rects.len() as f64 * self.rect_overhead_us;
        let dur = Duration::from_micros(wire_us.round() as u64);
        let _lock = self.bus.lock().unwrap();
        let until = Instant::now() + dur;
        // Short sleeps + spin tail keep sub-millisecond bus timing accurate.
        if dur > Duration::from_millis(1) {
            std::thread::sleep(dur - Duration::from_micros(300));
        }
        while Instant::now() < until {
            std::hint::spin_loop();
        }
        Ok(())
    }

    fn sleep(&mut self) -> anyhow::Result<()> {
        Ok(())
    }

    fn wake(&mut self) -> anyhow::Result<()> {
        Ok(())
    }
}

fn rss_mb() -> Option<f64> {
    let text = std::fs::read_to_string("/proc/self/status").ok()?;
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            let kb: f64 = rest.split_whitespace().next()?.parse().ok()?;
            return Some(kb / 1024.0);
        }
    }
    None
}

#[test]
#[ignore]
fn four_screens_sustain_60fps_on_shared_spi_buses() {
    let roles = [Role::Cpu, Role::Mem, Role::Pods, Role::Health];
    let spi0 = Arc::new(Mutex::new(()));
    let spi1 = Arc::new(Mutex::new(()));

    let mut slots = Vec::with_capacity(4);
    let mut mailboxes = Vec::with_capacity(4);
    let mut disp_handles = Vec::with_capacity(4);

    for (i, role) in roles.into_iter().enumerate() {
        let mb = Mailbox::new();
        mailboxes.push(mb.clone());
        let (bus, rate, overhead) = if i < 2 {
            // SPI0: DMA, ~5.8 MB/s effective at 50 MHz, ~80 us window setup
            (spi0.clone(), 5_800_000.0, 80.0)
        } else {
            // SPI1: aux polling mode, ~4.4 MB/s effective at 50 MHz, ~120 us setup
            (spi1.clone(), 4_400_000.0, 120.0)
        };
        let disp = SimSpiDisplay {
            bus,
            bytes_per_sec: rate,
            rect_overhead_us: overhead,
        };
        disp_handles.push(spawn_display_thread(
            format!("sim-spi-{i}"),
            Box::new(disp),
            mb.clone(),
        ));
        slots.push(ScreenSlot::new(
            i,
            role,
            Orient::new(90, false),
            mb,
            1.0,
        ));
    }

    let (ev_tx, ev_rx) = mpsc::channel();
    let (_ctrl_tx, ctrl_rx) = mpsc::channel();
    let stop = Arc::new(AtomicBool::new(false));
    let hub = Arc::new(Hub::new(
        PathBuf::from("/tmp/rackscreen-bench.yaml"),
        false,
        "bench",
        LogSink::new(64),
        4,
    ));

    // Seed cluster data so all 4 screens render rich cards + rings + live pulse.
    for target in [LinkTarget::K8sApi, LinkTarget::Prometheus] {
        ev_tx.send(Event::Link { target, up: true }).unwrap();
    }
    ev_tx
        .send(Event::NodeSnapshot {
            ready: 7,
            total: 7,
            not_ready: vec![],
        })
        .unwrap();
    ev_tx
        .send(Event::MetricsHistory {
            cpu: (0..31).map(|i| 35.0 + (i % 7) as f32 * 3.0).collect(),
            mem: (0..31).map(|i| 58.0 + (i % 5) as f32 * 2.0).collect(),
            net_rx_mbps: vec![42.0; 31],
        })
        .unwrap();
    ev_tx
        .send(Event::Metrics {
            cpu_pct: 42.0,
            mem_pct: 64.0,
            mem_used_gb: 10.2,
            mem_total_gb: 16.0,
            hot_cpu: None,
            hot_mem: None,
        })
        .unwrap();
    ev_tx
        .send(Event::PodSnapshot {
            running: 48,
            pending: 0,
            failed: 0,
            total: 60,
        })
        .unwrap();

    let rl = RenderLoop {
        rx: ev_rx,
        screens: slots,
        screen_entries: roles
            .iter()
            .map(|&r| vec![Entry { role: r, secs: 60.0 }])
            .collect(),
        thresholds: Thresholds::default(),
        night: NightWindow {
            enabled: false,
            start_min: 0,
            end_min: 0,
        },
        fps: 60,
        stop: stop.clone(),
        token_present: false,
        location_present: false,
        github_token_present: false,
        ai_models_token_present: false,
        ai_models_page_secs: 12.0,
        arr_configured: false,
        jellyfin_configured: false,
        music_configured: false,
        spotify_token: None,
        printer_configured: false,
        ha_configured: false,
        ha_slots: vec![],
        one_at_a_time: true,
        transitions: Transitions::default(),
        shows: ShowScheduler::new(false, 15, vec![]),
        show_layout: Layout { panels: 4, gap: 8 },
        show_order: vec![0, 1, 2, 3],
        play_path: None,
        control_rx: ctrl_rx,
        hub: Some(hub.clone()),
        links: LinkCfg {
            simulated: true,
            ..LinkCfg::default()
        },
        sen_demand: None,
        gif_names: vec![],
        ha_names: vec![],
    };

    let rss_before = rss_mb();
    let loop_thread = std::thread::spawn(move || rl.run().unwrap());

    // Drive continuous updates across all 4 screens for 4.2 s, discarding the
    // first 1.1 s warmup window so steady-state 60 FPS pacing is measured cleanly.
    let run_start = Instant::now();
    let mut step = 0usize;
    let mut samples_fps: [Vec<f32>; 4] = Default::default();
    let mut samples_render: [Vec<f32>; 4] = Default::default();
    let mut samples_p95: [Vec<f32>; 4] = Default::default();
    let mut samples_push: [Vec<f32>; 4] = Default::default();
    // Discard the initial startup/warmup status window (~1.2 s), then collect
    // three steady-state 1-second snapshots.
    let mut last_sample_at = run_start + Duration::from_millis(1200);

    while run_start.elapsed() < Duration::from_millis(5400) {
        step += 1;
        let cpu = 25.0 + ((step * 17) % 65) as f32;
        let mem = 45.0 + ((step * 11) % 45) as f32;
        let running = 36 + ((step * 7) % 24) as u32;
        let _ = ev_tx.send(Event::Metrics {
            cpu_pct: cpu,
            mem_pct: mem,
            mem_used_gb: mem * 0.16,
            mem_total_gb: 16.0,
            hot_cpu: None,
            hot_mem: None,
        });
        let _ = ev_tx.send(Event::PodSnapshot {
            running,
            pending: 0,
            failed: 0,
            total: 60,
        });
        std::thread::sleep(Duration::from_millis(250));
        if Instant::now() >= last_sample_at + Duration::from_millis(1020) {
            last_sample_at = Instant::now();
            let st = hub.status();
            for sc in &st.stats {
                if sc.index < 4 && sc.fps > 0.0 {
                    samples_fps[sc.index].push(sc.fps);
                    samples_render[sc.index].push(sc.render_ms);
                    samples_p95[sc.index].push(sc.render_p95_ms);
                    samples_push[sc.index].push(sc.push_ms);
                }
            }
        }
    }

    let rss_after = rss_mb();
    stop.store(true, Ordering::Relaxed);
    loop_thread.join().unwrap();
    for h in disp_handles {
        h.join().unwrap();
    }
    let _ = mailboxes;

    println!("\n--- End-to-end 4-screen 60 FPS (shared SPI0/SPI1 buses) ---");
    let mut all_ok = true;
    for i in 0..4 {
        assert!(
            !samples_fps[i].is_empty(),
            "screen {i} recorded no steady-state FPS samples"
        );
        let avg_fps = samples_fps[i].iter().sum::<f32>() / samples_fps[i].len() as f32;
        let min_fps = samples_fps[i]
            .iter()
            .copied()
            .fold(f32::INFINITY, f32::min);
        let avg_ren = samples_render[i].iter().sum::<f32>() / samples_render[i].len() as f32;
        let avg_p95 = samples_p95[i].iter().sum::<f32>() / samples_p95[i].len() as f32;
        let avg_push = samples_push[i].iter().sum::<f32>() / samples_push[i].len() as f32;
        println!(
            "screen {i} ({:<6}): fps={avg_fps:5.1} (min={min_fps:5.1}, samples={:?}) render={avg_ren:.2}ms p95={avg_p95:.2}ms push={avg_push:.2}ms",
            roles[i].name(),
            samples_fps[i]
                .iter()
                .map(|v| (v * 10.0).round() / 10.0)
                .collect::<Vec<_>>()
        );
        if avg_fps < 58.0 || min_fps < 57.0 {
            all_ok = false;
        }
    }
    if let (Some(b), Some(a)) = (rss_before, rss_after) {
        println!(
            "process RSS: before={b:.1} MB  after={a:.1} MB  delta={:+.1} MB",
            a - b
        );
    }
    assert!(
        all_ok,
        "every screen should sustain >= 58 fps avg (>= 57 min) under active animation"
    );
}
