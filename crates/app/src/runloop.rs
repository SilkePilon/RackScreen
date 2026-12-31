//! The 30 Hz render loop: drain events, advance the model, render four scenes,
//! orient, diff, hand frames to display threads. Also night mode.

use rackscreen_core::p2::ui::ScreenUi;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;
use chrono::Timelike;
use rackscreen_core::anim::Secs;
use rackscreen_core::event::{Event, LinkTarget};
use rackscreen_core::links::{Fault, Reason};
use rackscreen_core::model::Model;
use rackscreen_core::night::is_night;
use rackscreen_core::p2::status::night_scene;
use rackscreen_core::power::Mode;
use rackscreen_core::shows::schedule::Request;
use rackscreen_core::theme::Role;
use rackscreen_display::{DisplayCmd, Mailbox, PushStats};
use rackscreen_render::frame::Orient;

use crate::hub::{
    gif_status, Apply, Control, GifStatus, HoldStatus, Hub, LinkInfo, LinkStatus, NightStatus,
    PlayStatus, ScreenStat, ScreenStatus, StatusSnapshot,
};
use crate::live::LiveConfig;
use crate::night::{NightFrame, NightPhase};
use crate::worker::{Job, ScreenWorker};

pub struct ScreenSlot {
    /// Physical position, top to bottom; the model is asked for `scene(index, now)`.
    pub index: usize,
    /// Role this panel was opened as (calibrate pattern, logging); the model owns
    /// which role is actually shown.
    pub role: Role,
    pub orient: Orient,
    pub mailbox: Mailbox,
    /// Rolls, glides and marquees of whatever role this panel is showing.
    pub ui: ScreenUi,
}

impl ScreenSlot {
    pub fn new(index: usize, role: Role, orient: Orient, mailbox: Mailbox) -> Self {
        Self {
            index,
            role,
            orient,
            mailbox,
            ui: ScreenUi::new(),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct NightWindow {
    pub enabled: bool,
    pub start_min: u32,
    pub end_min: u32,
}

/// Which links the config has turned on, so the status can say `off` for
/// the rest instead of `down`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkCfg {
    pub k8s: bool,
    pub qbit: bool,
    pub electricity: bool,
    pub weather: bool,
    pub rain: bool,
    pub github: bool,
    pub argocd: bool,
    /// `--source fake`: every link reports `ok`, detail `simulated`.
    pub simulated: bool,
}

/// The calibration pattern on every panel: `identify` for a few seconds,
/// or `pattern` until turned off.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PatternKind {
    Identify,
    Pattern,
}

impl PatternKind {
    fn showing(self) -> &'static str {
        match self {
            PatternKind::Identify => "identify",
            PatternKind::Pattern => "pattern",
        }
    }
}

/// How long `pattern on` stays without being turned off.
pub const PATTERN_MAX: Duration = Duration::from_secs(600);
/// The longest `identify`.
pub const IDENTIFY_MAX_SECS: f64 = 60.0;

/// How often the status snapshot goes to the hub.
const STATUS_EVERY: Duration = Duration::from_secs(1);

/// The link rows of the status, from what the config turned on and what the
/// links reported since the start.
pub fn link_rows(cfg: LinkCfg, model: &Model) -> Vec<LinkStatus> {
    let link = model.link();
    let heard = |t| model.links().get(t).is_some();
    let st = model.state();
    let rows: [(LinkTarget, &'static str, bool, bool, String); 8] = [
        (
            LinkTarget::K8sApi,
            "Kubernetes",
            cfg.k8s,
            link.api,
            if st.have_nodes {
                format!("{} nodes", st.nodes_total)
            } else {
                String::new()
            },
        ),
        (
            LinkTarget::Prometheus,
            "Prometheus",
            cfg.k8s,
            link.prom,
            if st.have_metrics {
                format!("{} alerts", st.alerts.len())
            } else {
                String::new()
            },
        ),
        (
            LinkTarget::QBittorrent,
            "qBittorrent",
            cfg.k8s && cfg.qbit,
            link.qbit,
            if link.qbit {
                format!("{} torrents", st.torrents.len())
            } else {
                String::new()
            },
        ),
        (
            LinkTarget::Electricity,
            "Electricity Maps",
            cfg.electricity,
            link.electricity,
            if model.electricity().have {
                model.electricity().zone.clone()
            } else {
                String::new()
            },
        ),
        (
            LinkTarget::Weather,
            "Weather",
            cfg.weather,
            link.weather,
            if model.weather().have {
                format!("{:.1} °C", model.weather().temp_c)
            } else {
                String::new()
            },
        ),
        (LinkTarget::Rain, "Rain", cfg.rain, link.rain, String::new()),
        (
            LinkTarget::Github,
            "GitHub",
            cfg.github,
            link.github,
            if model.github().have {
                format!("{} today", model.github().today())
            } else {
                String::new()
            },
        ),
        (
            LinkTarget::ArgoCd,
            "Argo CD",
            cfg.k8s && cfg.argocd,
            link.argocd,
            if model.apps().have {
                format!("{} apps", model.apps().apps.len())
            } else {
                String::new()
            },
        ),
    ];
    if cfg.simulated {
        return rows
            .into_iter()
            .map(|(_, name, ..)| LinkStatus {
                name,
                state: "ok",
                detail: "simulated".into(),
            })
            .collect();
    }
    rows.into_iter()
        .map(|(target, name, on, up, detail)| LinkStatus {
            name,
            state: if !on {
                "off"
            } else if up {
                "ok"
            } else if heard(target) {
                "down"
            } else {
                "warn"
            },
            detail: if !on {
                String::new()
            } else if !up && !heard(target) {
                "waiting".into()
            } else {
                detail
            },
        })
        .collect()
}

fn merge_push(acc: &mut PushStats, p: PushStats) {
    acc.frames += p.frames;
    acc.total_ms += p.total_ms;
    acc.max_ms = acc.max_ms.max(p.max_ms);
    acc.bytes += p.bytes;
}

/// Status times to a tenth of a second.
fn tenths(secs: Secs) -> f64 {
    (secs * 10.0).round() / 10.0
}

/// The next frame deadline: one tick after the last, or `now` when the loop
/// fell more than a tick behind it (no burst of catch-up frames).
pub fn advance(deadline: Instant, tick: Duration, now: Instant) -> Instant {
    let next = deadline + tick;
    if next + tick < now {
        now
    } else {
        next
    }
}

/// Local wall clock as `(minutes since midnight, unix seconds, seconds east of UTC)`;
/// one clock read per tick.
fn clock() -> (u32, i64, i32) {
    let t = chrono::Local::now();
    (
        t.hour() * 60 + t.minute(),
        t.timestamp(),
        t.offset().local_minus_utc(),
    )
}

/// Sends `Quit` to every display thread and raises `stop` when dropped, so an
/// early return (renderer setup failure) or a panic in the render loop never
/// leaves display threads blocked in `Mailbox::take` or main waiting for a
/// signal that will not come.
pub struct ShutdownGuard {
    mailboxes: Vec<Mailbox>,
    stop: Arc<AtomicBool>,
}

impl ShutdownGuard {
    pub fn new(mailboxes: Vec<Mailbox>, stop: Arc<AtomicBool>) -> Self {
        Self { mailboxes, stop }
    }
}

impl Drop for ShutdownGuard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        for mb in &self.mailboxes {
            mb.put(DisplayCmd::Quit);
        }
    }
}

pub struct RenderLoop {
    pub rx: Receiver<Event>,
    pub screens: Vec<ScreenSlot>,
    /// The settings that can change while running.
    pub live: LiveConfig,
    pub fps: u32,
    pub stop: Arc<AtomicBool>,
    /// The play-now request file; `None` when there is no home directory.
    pub play_path: Option<PathBuf>,
    /// Controls from the web UI (identify, pattern, jump, play).
    pub control_rx: Receiver<Control>,
    /// Where the status snapshot goes and the live frames come from.
    pub hub: Option<Arc<Hub>>,
    /// Raised while the SEN stream should run (`Model::sen_wanted`).
    pub sen_demand: tokio::sync::watch::Sender<bool>,
}

/// How often the Spotify token file is looked for, so a login made in
/// setup shows without a restart.
const LOGIN_POLL: Duration = Duration::from_secs(5);

/// upsd's reading for the model; `None` while upsd is not answering (the
/// controller keeps its last reading then), so Prometheus takes over again.
fn nut_event(st: &crate::power::PowerStatus) -> Event {
    Event::UpsNut(st.ups.clone().filter(|_| st.nut_ok))
}

/// The UPS link from the power controller. A Pi without a UPS asks a server
/// that is not there: that is no trouble, so nothing is reported.
fn ups_link(st: &crate::power::PowerStatus, model: &mut Model, now: Secs) {
    let expected = st.setup.nut_setup || st.ups.is_some() || st.mode == Mode::Armed;
    match &st.nut_error {
        None if st.nut_ok => model.apply(Event::link_up(LinkTarget::Ups), now),
        Some(e) if expected => {
            let reason = Reason::new(
                Fault::Unreachable,
                format!("The UPS server (NUT) gives no reading: {e}"),
            );
            model.apply(Event::link_down(LinkTarget::Ups, reason), now);
        }
        _ => model.forget_link(LinkTarget::Ups),
    }
}

/// The music role has a source: the configured ones, or a Spotify login.
pub fn music_ready(configured: bool, spotify_token: Option<&Path>) -> bool {
    configured || spotify_token.is_some_and(crate::spotify::logged_in)
}

/// How often the play-now request file is checked.
const PLAY_POLL: Duration = Duration::from_secs(1);

/// Consume a play-now request, if one is waiting.
fn poll_play(path: &Path, model: &mut Model, phase: NightPhase) {
    let req = match crate::play::take(path) {
        None => return,
        Some(Err(e)) => {
            tracing::warn!("play request ignored: {e:#}");
            return;
        }
        Some(Ok(r)) => r,
    };
    apply_play(req, model, phase);
}

/// Start a show now: refused at night (it is dropped, not kept for the
/// morning), while one plays, and with fewer than two screens.
fn apply_play(req: Request, model: &mut Model, phase: NightPhase) {
    let name = match req {
        Request::Id(d) => d.id,
        Request::Random => "random",
    };
    if phase != NightPhase::Day {
        tracing::info!("play request {name} dropped: night mode");
    } else if model.show_run().is_some() {
        tracing::info!("play request {name} dropped: a show is already playing");
    } else if model.request_show(req) {
        tracing::info!("play request: {name}");
    } else {
        tracing::info!("play request {name} dropped: shows need at least two screens");
    }
}

/// How often the local wall clock (`chrono::Local::now()`) is re-read;
/// avoiding 60 `localtime_r` calls/sec while keeping 1-second accuracy.
const CLOCK_POLL: Duration = Duration::from_millis(500);

impl RenderLoop {
    pub fn run(mut self) -> Result<()> {
        rackscreen_sources::mem::set_timer_slack_ns(1_000);
        let _guard = ShutdownGuard::new(
            self.screens.iter().map(|s| s.mailbox.clone()).collect(),
            self.stop.clone(),
        );
        // Declared after `_guard`, so the render threads are joined before the
        // guard sends `Quit` to the display threads.
        let tap = self.hub.as_ref().map(|h| h.frames.clone());
        let workers: Vec<ScreenWorker> = self
            .screens
            .iter()
            .map(|s| {
                ScreenWorker::spawn(
                    s.index,
                    s.orient,
                    s.mailbox.clone(),
                    self.live.brightness,
                    tap.clone(),
                )
            })
            .collect::<Result<_>>()?;
        let mut force_full = true;
        let start = Instant::now();
        let mut model = Model::new(self.live.thresholds);
        self.live.start(&mut model);
        // A fresh seed per boot, so the screens do not cycle in the same order
        // after every restart.
        model.set_rng_seed(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos() as u64)
                .unwrap_or(1)
                | 1,
        );
        let mut next_login_poll = Instant::now() + LOGIN_POLL;
        let mut next_play_poll = Instant::now();
        let mut show_started: Option<Secs> = None;
        let tick = Duration::from_secs_f64(1.0 / self.fps.max(1) as f64);
        let mut phase = NightPhase::Day;
        let mut stats = crate::stats::FrameStats::new(self.screens.len(), 60.0, 0.0);
        let mut deadline = Instant::now();
        // push stats accumulate per second for the status and per minute for the log
        let mut push_acc: Vec<PushStats> = vec![PushStats::default(); self.screens.len()];
        let mut web_stats: Vec<ScreenStat> = (0..self.screens.len())
            .map(|index| ScreenStat {
                index,
                ..ScreenStat::default()
            })
            .collect();
        let mut next_status = Instant::now();
        let mut last_status = Instant::now();
        let mut pattern: Option<(PatternKind, Instant)> = None;
        let mut power_seen = 0u64;
        let mut cached_clock = clock();
        let mut next_clock = Instant::now() + CLOCK_POLL;
        let mut p95_scratch: Vec<f32> = Vec::new();

        while !self.stop.load(Ordering::Relaxed) {
            let tick_now = Instant::now();
            let now = tick_now.duration_since(start).as_secs_f64();
            // the clock first: events bucketed by local day and hour read it
            if tick_now >= next_clock {
                cached_clock = clock();
                next_clock = tick_now + CLOCK_POLL;
            }
            let (minutes, unix, offset) = cached_clock;
            model.set_unix_now(unix);
            model.set_utc_offset_secs(offset);
            // the countdown changes on the second itself
            if let Ok(t) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
                model.set_wall(t.as_secs_f64());
            }
            self.drain_events(&mut model, now);
            // someone is watching what they asked for: report it at once
            let mut report = false;
            while let Ok(c) = self.control_rx.try_recv() {
                report = true;
                match c {
                    Control::Identify { secs } => {
                        let secs = secs.clamp(1.0, IDENTIFY_MAX_SECS);
                        tracing::info!("identify: panels show their number for {secs:.0} s");
                        pattern = Some((
                            PatternKind::Identify,
                            Instant::now() + Duration::from_secs_f64(secs),
                        ));
                    }
                    Control::Pattern { on: true } => {
                        tracing::info!("test pattern on");
                        pattern = Some((PatternKind::Pattern, Instant::now() + PATTERN_MAX));
                    }
                    Control::Pattern { on: false } => {
                        if pattern.is_some() {
                            tracing::info!("test pattern off");
                        }
                        pattern = None;
                    }
                    Control::Jump { screen, role } => {
                        if model.jump_to(screen, role, now) {
                            tracing::info!("screen {} jumps to {}", screen + 1, role.name());
                        } else {
                            tracing::warn!(
                                "screen {} cannot jump to {}: not in its list, or a show plays",
                                screen + 1,
                                role.name()
                            );
                        }
                    }
                    Control::Play(req) => apply_play(req, &mut model, phase),
                    Control::Apply(change) => self.take_over(*change, &mut model, &workers, now),
                    Control::Stop => {
                        tracing::info!("stop: held widgets and the show end");
                        model.end_holds(now);
                        model.stop_show(now);
                    }
                    Control::TransitionTest { screen } => {
                        let which = match screen {
                            Some(i) => format!("screen {}", i + 1),
                            None => "every screen".to_string(),
                        };
                        if phase != NightPhase::Day {
                            tracing::info!("transition test dropped: night mode");
                        } else if model.force_transition(screen, now) {
                            tracing::info!("transition test: {which} changes role now");
                        } else {
                            tracing::info!(
                                "transition test dropped: a show plays, or {which} has one role"
                            );
                        }
                    }
                }
            }
            if let Some((_, until)) = pattern {
                if tick_now >= until {
                    pattern = None;
                    tracing::info!("test pattern off");
                }
            }

            if let Some(hub) = &self.hub {
                if let Some(v) = hub.power_version() {
                    if v != power_seen {
                        power_seen = v;
                        if let Some(st) = hub.power_status() {
                            let nut = nut_event(&st);
                            model.apply(Event::PowerView(st.view.clone()), now);
                            model.apply(nut, now);
                            // the simulated UPS has its own
                            if !self.live.links.simulated {
                                ups_link(&st, &mut model, now);
                            }
                        }
                    }
                }
            }

            let raw_night = match model.night_override() {
                Some(v) => v,
                None => {
                    self.live.night.enabled
                        && is_night(minutes, self.live.night.start_min, self.live.night.end_min)
                }
            };
            // an outage wakes the panels, dimmed at night
            model.set_power_dim(raw_night && model.power_takeover());
            let night = raw_night && !model.power_takeover();

            let prev = phase;
            phase = phase.step(night, now);
            if phase != prev {
                tracing::info!("night mode: {prev:?} -> {phase:?}");
            }
            if self.live.spotify_token.is_some() && tick_now >= next_login_poll {
                next_login_poll = tick_now + LOGIN_POLL;
                model.set_music_configured(music_ready(
                    self.live.music_configured,
                    self.live.spotify_token.as_deref(),
                ));
            }
            if let Some(path) = &self.play_path {
                if tick_now >= next_play_poll {
                    next_play_poll = tick_now + PLAY_POLL;
                    poll_play(path, &mut model, phase);
                }
            }
            // Shows start only in `Day`; the phase is known before the tick,
            // so none starts on the tick the night fade begins.
            model.set_night_day(phase == NightPhase::Day);
            model.set_night_moon(phase.shows_icon());
            model.tick(now);
            // only by day and with the roles on the panels
            let want = phase == NightPhase::Day && pattern.is_none() && model.sen_wanted(now);
            self.sen_demand
                .send_if_modified(|on| std::mem::replace(on, want) != want);
            if let Some(hub) = &self.hub {
                let due = tick_now >= next_status;
                if due {
                    let t = tick_now;
                    let secs = t.duration_since(last_status).as_secs_f32().max(1e-3);
                    last_status = t;
                    next_status = t + STATUS_EVERY;
                    hub.history.record(unix, &model.rack_sample());
                    for (i, s) in self.screens.iter().enumerate() {
                        let p = s.mailbox.take_push_stats();
                        let st = stats.screen(i);
                        web_stats[i] = ScreenStat {
                            index: i,
                            render_ms: st.render.avg(),
                            render_p95_ms: st.render.p95_cached(&mut p95_scratch),
                            push_ms: if p.frames > 0 {
                                (p.total_ms / p.frames as f64) as f32
                            } else {
                                0.0
                            },
                            fps: p.frames as f32 / secs,
                        };
                        merge_push(&mut push_acc[i], p);
                    }
                }
                if due || report {
                    hub.publish_status(self.snapshot(&model, phase, now, pattern, &web_stats));
                }
            }
            if let Some((_, _)) = pattern {
                for (i, s) in self.screens.iter().enumerate() {
                    workers[i].send(Job::single(
                        crate::calibrate::test_pattern(s.index, s.role),
                        None,
                        force_full,
                    ))?;
                }
                force_full = false;
                for w in &workers {
                    w.wait()?;
                }
                let end_now = Instant::now();
                deadline = advance(deadline, tick, end_now);
                if let Some(d) = deadline.checked_duration_since(end_now) {
                    std::thread::sleep(d);
                }
                continue;
            }
            let run = model.show_run().copied();
            if run.map(|r| r.started) != show_started {
                if let Some(r) = run {
                    tracing::info!("show: {} ({:.1} s)", r.def.id, r.total());
                }
                show_started = run.map(|r| r.started);
            }
            // The moon is up and still. The same scene goes to every worker each
            // idle tick: it is skipped for free, but a panel whose last push
            // failed (`needs_full`) gets a full frame again within 500 ms.
            // Not while the New Year countdown runs.
            let doze = !model.new_year_awake();
            if doze && prev == NightPhase::Icon && phase == NightPhase::Icon {
                for w in &workers {
                    w.send(Job::single(night_scene(1.0), None, false))?;
                }
                for w in &workers {
                    w.wait()?;
                }
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
            if prev == NightPhase::Icon && phase != NightPhase::Icon {
                // the hours under the moon belong to no stats period
                for (i, s) in self.screens.iter().enumerate() {
                    let _ = s.mailbox.take_push_stats();
                    push_acc[i] = PushStats::default();
                }
                stats.reset(now);
            }
            if prev.shows_icon() && phase == NightPhase::Day {
                for (i, s) in self.screens.iter().enumerate() {
                    // pushes from before the night belong to no period
                    let _ = s.mailbox.take_push_stats();
                    push_acc[i] = PushStats::default();
                }
                force_full = true;
                // the night is not part of the stats period
                stats.reset(now);
                // the first frame after the night is not late
                deadline = Instant::now();
                model.tick(now);
            }
            let frame = phase.frame(now);

            for (i, s) in self.screens.iter_mut().enumerate() {
                let t = Instant::now();
                // the turn of the year and its countdown go over the night
                let awake = model.new_year_live() || model.new_year_screen() == Some(s.index);
                let night = if awake { NightFrame::Day } else { frame };
                let fade = match night {
                    NightFrame::Fade(f) => Some(f),
                    NightFrame::Day | NightFrame::Icon(_) => None,
                };
                let frame = match night {
                    NightFrame::Icon(a) => night_scene(a).into(),
                    NightFrame::Day | NightFrame::Fade(_) => model.frame(s.index, now, &mut s.ui),
                };
                stats
                    .screen(i)
                    .build
                    .push(t.elapsed().as_secs_f32() * 1000.0);
                workers[i].send(Job {
                    scene: frame.scene,
                    blend: frame.blend,
                    fade,
                    force_full,
                })?;
            }
            force_full = false;
            for (i, w) in workers.iter().enumerate() {
                let d = w.wait()?;
                let st = stats.screen(i);
                if d.skipped {
                    st.skipped += 1;
                } else {
                    st.render.push(d.render_ms);
                    st.flush.push(d.flush_ms);
                }
            }
            if stats.due(now) {
                for (i, s) in self.screens.iter().enumerate() {
                    let mut p = std::mem::take(&mut push_acc[i]);
                    merge_push(&mut p, s.mailbox.take_push_stats());
                    tracing::info!("{}", stats.line(i, p, stats.elapsed(now)));
                }
                stats.reset(now);
            }

            let end_now = Instant::now();
            deadline = advance(deadline, tick, end_now);
            if let Some(d) = deadline.checked_duration_since(end_now) {
                std::thread::sleep(d);
            }
        }
        // `_guard` sends Quit to every mailbox and sets `stop` on drop.
        Ok(())
    }

    fn drain_events(&self, model: &mut Model, now: Secs) {
        while let Ok(ev) = self.rx.try_recv() {
            model.apply(ev, now);
        }
    }

    /// Change over to new settings between two frames.
    fn take_over(&mut self, change: Apply, model: &mut Model, workers: &[ScreenWorker], now: Secs) {
        // what the stopped sources sent last belongs to the old settings:
        // GIF and entity events carry places in the old lists
        self.drain_events(model, now);
        model.forget(&change.forget);
        if let Some(live) = change.live {
            live.update(&self.live, model, now);
            for w in workers {
                w.set_brightness(live.brightness);
            }
            for (s, e) in self.screens.iter_mut().zip(&live.entries) {
                s.role = e.first().map_or(s.role, |e| e.role);
            }
            self.live = live;
            tracing::info!("settings applied");
        }
        let refused = change.hold.and_then(|h| {
            let name = self.role_name(h.role);
            let held = model.hold(h.screen, h.role, h.secs as Secs, now);
            match held {
                Ok(()) => tracing::info!("show now: {name} for {} s", h.secs),
                Err(why) => tracing::info!("show now: {name} refused: {}", why.message()),
            }
            held.err()
        });
        let _ = change.done.send(refused);
    }

    /// The name a role has in the config: `gif:<name>` for a GIF.
    fn role_name(&self, role: Role) -> String {
        match role {
            Role::Gif(i) => format!(
                "{}{}",
                crate::config::GIF_ROLE_PREFIX,
                self.live
                    .gifs
                    .get(i as usize)
                    .map_or("?", |g| g.name.as_str())
            ),
            Role::Ha(i) => format!(
                "{}{}",
                crate::config::HA_ROLE_PREFIX,
                self.live
                    .entities
                    .get(i as usize)
                    .map_or("?", |e| e.name.as_str())
            ),
            r => r.name().to_string(),
        }
    }

    /// Where each configured GIF stands; only the ones a screen shows are
    /// downloaded, the rest are `off`.
    fn gif_rows(&self, model: &Model) -> Vec<GifStatus> {
        self.live
            .gifs
            .iter()
            .enumerate()
            .map(|(i, gif)| {
                let i = i.min(u16::MAX as usize) as u16;
                gif_status(&gif.name, model.on_screen(Role::Gif(i)), model.gif(i))
            })
            .collect()
    }

    /// The running show, or the widget that every screen of a rack holds.
    fn playing(&self, model: &Model, now: Secs) -> Option<PlayStatus> {
        if let Some(run) = model.show_run() {
            return Some(PlayStatus {
                id: run.def.id.to_string(),
                title: run.def.name.to_string(),
                kind: "show",
                left_secs: tenths(run.left(now)),
            });
        }
        let holds: Vec<_> = (0..self.screens.len())
            .map(|i| model.hold_on(i))
            .collect::<Option<_>>()?;
        let last = holds.last()?;
        if holds.len() < 2 || holds.iter().any(|h| h.role != last.role) {
            return None;
        }
        let id = self.role_name(last.role);
        let gif = matches!(last.role, Role::Gif(_));
        Some(PlayStatus {
            title: match id.split_once(':') {
                Some((_, name)) => name.to_string(),
                None => last.role.title().to_string(),
            },
            kind: if gif { "gif" } else { "widget" },
            left_secs: tenths(holds.iter().map(|h| h.left(now)).fold(0.0, f64::max)),
            id,
        })
    }

    fn snapshot(
        &self,
        model: &Model,
        phase: NightPhase,
        now: Secs,
        pattern: Option<(PatternKind, Instant)>,
        stats: &[ScreenStat],
    ) -> StatusSnapshot {
        let show_on = model.show_run().is_some_and(|r| r.phase(now).is_some());
        // the turn of the year goes over the night
        let asleep = phase != NightPhase::Day && !model.new_year_live();
        let showing = match pattern {
            Some((k, _)) => k.showing(),
            None if asleep => "night",
            None if show_on => "show",
            None => "role",
        };
        let screens = self
            .screens
            .iter()
            .map(|s| {
                let st = model.screen(s.index);
                let role = model.current_role(s.index);
                let place = model.place(s.index, now);
                ScreenStatus {
                    index: s.index,
                    role: self.role_name(role),
                    title: role.title().to_string(),
                    roles: st.map_or_else(Vec::new, |st| {
                        st.entries()
                            .iter()
                            .map(|e| self.role_name(e.role))
                            .collect()
                    }),
                    cycle_secs: st.map_or(0, |st| st.cycle_secs().round() as u64),
                    cycle_progress: place.map_or(0.0, |p| p.progress),
                    showing,
                    entry: place.and_then(|p| p.entry),
                    elapsed_secs: place.map_or(0.0, |p| tenths(p.elapsed)),
                    dwell_secs: place.map_or(0.0, |p| p.dwell),
                    waiting: place.is_some_and(|p| p.waiting),
                    next: place.and_then(|p| p.next),
                    hold: model.hold_on(s.index).map(|h| HoldStatus {
                        role: self.role_name(h.role),
                        left_secs: tenths(h.left(now)),
                    }),
                    pinned: (model.new_year_screen() == Some(s.index))
                        .then(|| self.role_name(Role::NewYear)),
                }
            })
            .collect();
        StatusSnapshot {
            night: NightStatus {
                mode: crate::hub::night_mode_name(model.night_override()),
                active: asleep,
            },
            screens,
            play: self.playing(model, now),
            next_show_secs: model.next_show_in(now).map(tenths),
            links: link_rows(self.live.links, model),
            stats: stats.to_vec(),
            tiles: model.tiles().into_iter().map(Into::into).collect(),
            gifs: self.gif_rows(model),
            link_table: link_table(model, now),
            blocked: Role::ALL
                .into_iter()
                .filter_map(|r| Some((r, model.blocked(r)?)))
                .collect(),
            ups_from_prometheus: model.ups_from_prometheus(),
        }
    }
}

/// Every link that reported, its age on the process's clock.
fn link_table(model: &Model, now: Secs) -> Vec<LinkInfo> {
    let at = Instant::now();
    model
        .links()
        .iter()
        .map(|(target, l)| LinkInfo {
            target,
            up: l.up,
            reason: l.reason.clone(),
            good_at: l
                .good_at
                .and_then(|t| at.checked_sub(Duration::from_secs_f64((now - t).max(0.0)))),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::model::Thresholds;

    #[test]
    fn a_stale_upsd_reading_is_not_passed_on() {
        let reading = rackscreen_core::power::UpsReading::default();
        let mut st = crate::power::PowerStatus {
            nut_ok: true,
            ups: Some(reading.clone()),
            ..Default::default()
        };
        assert_eq!(nut_event(&st), Event::UpsNut(Some(reading)));
        st.nut_ok = false;
        assert_eq!(nut_event(&st), Event::UpsNut(None));
    }

    #[test]
    fn the_ups_link_is_silent_without_a_ups() {
        let mut m = Model::new(Thresholds::default());
        let mut st = crate::power::PowerStatus {
            nut_error: Some("connect 127.0.0.1:3493: refused".into()),
            ..Default::default()
        };
        ups_link(&st, &mut m, 1.0);
        assert!(m.links().get(LinkTarget::Ups).is_none());
        (st.nut_ok, st.nut_error) = (true, None);
        st.ups = Some(Default::default());
        ups_link(&st, &mut m, 2.0);
        assert!(m.links().up(LinkTarget::Ups));
        // the controller keeps the last reading when upsd goes away
        (st.nut_ok, st.nut_error) = (false, Some("no answer within 5 s".into()));
        ups_link(&st, &mut m, 3.0);
        let link = m.links().get(LinkTarget::Ups).unwrap();
        assert_eq!((link.up, link.good_at), (false, Some(2.0)));
        assert_eq!(
            link.reason.as_ref().unwrap().text(),
            "The UPS server (NUT) gives no reading: no answer within 5 s."
        );
    }

    #[test]
    fn music_is_ready_with_jellyfin_or_a_spotify_login() {
        use rackscreen_sources::spotify::{write_token, TokenFile};
        let dir = tempfile::tempdir().unwrap();
        let path = crate::spotify::token_path_in(dir.path());
        assert!(music_ready(true, None));
        assert!(!music_ready(false, None));
        assert!(!music_ready(false, Some(&path)), "no login yet");
        let tok = TokenFile {
            access_token: "a".into(),
            refresh_token: "r".into(),
            expires_at: 1,
            display_name: None,
            error: None,
        };
        write_token(&path, &tok, None).unwrap();
        assert!(music_ready(false, Some(&path)), "picked up once written");
    }

    #[test]
    fn advance_keeps_cadence_and_resyncs_when_far_behind() {
        let t0 = Instant::now();
        let tick = Duration::from_millis(16);
        assert_eq!(advance(t0, tick, t0 + Duration::from_millis(5)), t0 + tick);
        // one tick late: keep the cadence, the next sleep is short
        assert_eq!(advance(t0, tick, t0 + Duration::from_millis(20)), t0 + tick);
        // more than a tick behind the next deadline: start over from now
        let late = t0 + Duration::from_millis(50);
        assert_eq!(advance(t0, tick, late), late);
    }

    #[test]
    fn shutdown_guard_quits_mailboxes_and_sets_stop() {
        let a = Mailbox::new();
        let b = Mailbox::new();
        let stop = Arc::new(AtomicBool::new(false));
        let guard = ShutdownGuard::new(vec![a.clone(), b.clone()], stop.clone());
        assert!(a.try_take().is_none());
        drop(guard);
        assert!(stop.load(Ordering::Relaxed));
        assert!(matches!(a.take(), DisplayCmd::Quit));
        assert!(matches!(b.take(), DisplayCmd::Quit));
    }

    #[test]
    fn link_rows_distinguish_off_waiting_ok_and_down() {
        let mut model = Model::new(Thresholds {
            hot_cpu: 90.0,
            hot_mem: 90.0,
            hot_temp: 70.0,
        });
        let cfg = LinkCfg {
            k8s: true,
            qbit: false,
            electricity: true,
            ..LinkCfg::default()
        };
        let rows = link_rows(cfg, &model);
        let by = |rows: &[LinkStatus], n: &str| rows.iter().find(|r| r.name == n).cloned().unwrap();
        assert_eq!(rows.len(), 8);
        assert_eq!(by(&rows, "Kubernetes").state, "warn");
        assert_eq!(by(&rows, "Kubernetes").detail, "waiting");
        assert_eq!(by(&rows, "qBittorrent").state, "off");
        assert_eq!(by(&rows, "Weather").state, "off");
        assert_eq!(by(&rows, "Electricity Maps").state, "warn");
        model.apply(Event::link_up(LinkTarget::K8sApi), 0.0);
        model.apply(
            Event::NodeSnapshot {
                ready: 3,
                total: 3,
                not_ready: vec![],
            },
            0.0,
        );
        model.apply(Event::link_down(LinkTarget::Electricity, None), 0.0);
        let rows = link_rows(cfg, &model);
        assert_eq!(by(&rows, "Kubernetes").state, "ok");
        assert_eq!(by(&rows, "Kubernetes").detail, "3 nodes");
        assert_eq!(by(&rows, "Electricity Maps").state, "down");
    }

    #[test]
    fn fake_source_reports_every_link_simulated() {
        let model = Model::new(Thresholds {
            hot_cpu: 90.0,
            hot_mem: 90.0,
            hot_temp: 70.0,
        });
        let cfg = LinkCfg {
            simulated: true,
            ..LinkCfg::default()
        };
        let rows = link_rows(cfg, &model);
        assert_eq!(rows.len(), 8);
        assert!(rows
            .iter()
            .all(|r| r.state == "ok" && r.detail == "simulated"));
    }

    /// A render loop on two panels nobody looks at.
    struct Rig {
        hub: Arc<Hub>,
        events: std::sync::mpsc::Sender<Event>,
        control: std::sync::mpsc::Sender<Control>,
        stop: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl Rig {
        fn start(cfg: &crate::config::Config) -> Rig {
            let hub = Arc::new(Hub::new(
                "/tmp/none.yaml".into(),
                true,
                "0",
                crate::logs::LogSink::new(5),
                cfg.screens.len(),
            ));
            let (events, rx) = std::sync::mpsc::channel();
            let (control, control_rx) = std::sync::mpsc::channel();
            let stop = Arc::new(AtomicBool::new(false));
            let mut live = LiveConfig::from_config(cfg, true).unwrap();
            // these run on today's date, which can be the last of the year
            live.new_year.enabled = false;
            let screens = (0..cfg.screens.len())
                .map(|i| ScreenSlot::new(i, Role::Cpu, Orient::identity(), Mailbox::new()))
                .collect();
            let render = RenderLoop {
                rx,
                screens,
                live,
                fps: 30,
                stop: stop.clone(),
                play_path: None,
                control_rx,
                hub: Some(hub.clone()),
                sen_demand: tokio::sync::watch::channel(false).0,
            };
            let thread = std::thread::spawn(move || render.run().unwrap());
            Rig {
                hub,
                events,
                control,
                stop,
                thread: Some(thread),
            }
        }

        fn apply(
            &self,
            mut live: Option<LiveConfig>,
            forget: Vec<rackscreen_core::source_id::SourceId>,
            hold: Option<crate::hub::HoldRequest>,
        ) {
            if let Some(live) = &mut live {
                live.new_year.enabled = false;
            }
            let (done, ack) = std::sync::mpsc::channel();
            self.control
                .send(Control::Apply(Box::new(Apply {
                    live,
                    forget,
                    hold,
                    done,
                })))
                .unwrap();
            ack.recv_timeout(Duration::from_secs(5)).unwrap();
        }

        /// The first status that is `ok`, within a few seconds.
        fn until(&self, what: &str, ok: impl Fn(&StatusSnapshot) -> bool) -> StatusSnapshot {
            let end = Instant::now() + Duration::from_secs(8);
            loop {
                let s = self.hub.status();
                if ok(&s) {
                    return s;
                }
                assert!(Instant::now() < end, "never: {what}; last {s:?}");
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
        }
    }

    fn two_screens() -> crate::config::Config {
        let mut c = crate::config::Config::default();
        c.screens.truncate(2);
        c.shows.enabled = false;
        c.night.enabled = false;
        c.screens[0].roles = vec!["cpu".into(), "mem".into()];
        c.screens[0].cycle_secs = 60;
        c.screens[1].roles = vec!["pods".into()];
        c
    }

    #[test]
    fn the_loop_publishes_links_and_feeds_the_history() {
        let r = Rig::start(&two_screens());
        for ev in rackscreen_sources::fake::FakeState::new(1).initial() {
            r.events.send(ev).unwrap();
        }
        let s = r.until("every link", |s| s.link_table.len() > 10);
        assert!(s.link_table.iter().all(|l| l.up && l.good_at.is_some()));
        let day = r.hub.history.view(crate::hub::unix_now() as i64);
        assert_eq!(day.cpu.iter().flatten().count(), 1);
    }

    #[test]
    fn settings_change_while_the_loop_runs() {
        let cfg = two_screens();
        let r = Rig::start(&cfg);
        r.until("a first status", |s| s.screens.len() == 2);
        let mut new = cfg.clone();
        new.screens[0].roles = vec!["moon".into(), "cpu".into()];
        new.screens[1].roles = vec!["rain".into()];
        new.display.brightness = 0.4;
        r.apply(
            Some(LiveConfig::from_config(&new, true).unwrap()),
            vec![],
            None,
        );
        let s = r.until("the new loop", |s| s.screens[0].roles == ["moon", "cpu"]);
        assert_eq!(s.screens[0].role, "cpu", "the picture stays");
        r.until("the other screen changed", |s| s.screens[1].role == "rain");
        assert!(!r.stop.load(Ordering::Relaxed));
    }

    #[test]
    fn events_sent_before_a_change_are_applied_before_it() {
        use rackscreen_core::source_id::SourceId;
        let r = Rig::start(&two_screens());
        r.until("a first status", |s| s.screens.len() == 2);
        // the last words of a source that was stopped
        r.events
            .send(Event::PodSnapshot {
                running: 3,
                pending: 0,
                failed: 0,
                total: 3,
            })
            .unwrap();
        r.apply(None, vec![SourceId::Pods], None);
        let at = r.hub.status_age_ms();
        std::thread::sleep(Duration::from_millis(1100 - at.min(1000)));
        let s = r.hub.status();
        assert!(
            s.tiles.iter().all(|t| t.key != "pods" || t.value != "3"),
            "{:?}",
            s.tiles
        );
    }

    #[test]
    fn a_hold_and_a_stop_show_in_the_status() {
        let mut cfg = two_screens();
        cfg.gifs = vec![crate::config::GifCfg {
            name: "cat".into(),
            url: "https://example.com/cat.gif".into(),
        }];
        let r = Rig::start(&cfg);
        let s = r.until("a first status", |s| s.screens.len() == 2);
        assert_eq!((s.screens[0].entry, s.screens[0].next), (Some(0), Some(1)));
        assert_eq!((s.screens[1].next, s.screens[1].dwell_secs), (None, 15.0));
        assert_eq!((s.play, s.next_show_secs), (None, None));
        let hold = |screen, role| {
            let secs = 20;
            Some(crate::hub::HoldRequest { screen, role, secs })
        };
        r.apply(None, vec![], hold(Some(0), Role::Weather));
        let s = r.until("one hold", |s| s.screens[0].hold.is_some());
        let h = s.screens[0].hold.as_ref().unwrap();
        assert_eq!(h.role, "weather");
        assert!(h.left_secs > 15.0 && h.left_secs <= 20.0, "{h:?}");
        assert_eq!(s.screens[0].role, "cpu", "the loop's role stays reported");
        assert!(s.screens[1].hold.is_none() && s.play.is_none());
        r.apply(None, vec![], hold(None, Role::Gif(0)));
        let s = r.until("a GIF on the rack", |s| s.play.is_some());
        let play = s.play.unwrap();
        assert_eq!((play.id.as_str(), play.kind), ("gif:cat", "gif"));
        assert_eq!(play.title, "cat");
        r.control.send(Control::Stop).unwrap();
        r.until("the loops again", |s| {
            s.play.is_none() && s.screens.iter().all(|s| s.hold.is_none())
        });
    }
}
