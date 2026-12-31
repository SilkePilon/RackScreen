//! New Year's Eve: one screen stays on the countdown, and the last minute and
//! the party take every panel, also at night.

use super::Model;
use crate::anim::Secs;
use crate::new_year::moment;
use crate::shows::new_year::{COUNTDOWN, ID, PARTY, SHOW};
use crate::transition::Spec;

/// The config's `new_year:` block.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NewYearPlan {
    pub enabled: bool,
    /// How long before midnight the screen goes to the countdown.
    pub hours: u32,
    /// Config index of that screen; `None` is the rightmost.
    pub screen: Option<usize>,
}

/// Regular shows leave the panels alone this long before the last minute.
const CLEAR_SECS: f64 = 60.0;
/// A start this close to the end of the party is not worth it.
const TAIL_SECS: f64 = 10.0;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Pin {
    pub screen: usize,
    pub since: Secs,
    pub spec: Spec,
}

#[derive(Default)]
pub(super) struct NewYear {
    plan: Option<NewYearPlan>,
    pin: Option<Pin>,
    /// The year the running (or last) show counts down to.
    year: i32,
    /// The year whose show was stopped by hand: it stays off.
    stopped: Option<i32>,
    /// The panels have the moon on them, so that is what the show gives way to.
    moon: bool,
}

impl Model {
    pub fn set_new_year(&mut self, plan: NewYearPlan) {
        self.new_year.plan = plan.enabled.then_some(plan);
    }

    /// The exact time, in seconds since the epoch: the countdown needs more
    /// than the whole seconds of `set_unix_now`.
    pub fn set_wall(&mut self, unix: f64) {
        self.wall = unix;
    }

    /// Fed by the run loop: the panels show the moon of the night.
    pub fn set_night_moon(&mut self, moon: bool) {
        self.new_year.moon = moon;
    }

    pub(crate) fn night_moon(&self) -> bool {
        self.new_year.moon
    }

    /// The turn of the year and the seconds since it, below 0 before it.
    fn new_year_moment(&self) -> (i32, f64) {
        moment(self.wall + self.utc_offset_secs as f64, PARTY)
    }

    /// The coming year and the seconds to it, for the widget.
    pub fn new_year_left(&self) -> (i32, f64) {
        let (year, since) = moment(self.wall + self.utc_offset_secs as f64, 0.0);
        (year, -since)
    }

    /// The seconds that the widget's ring stands for.
    pub fn new_year_span(&self) -> f64 {
        self.new_year.plan.map_or(24, |p| p.hours.max(1)) as f64 * 3600.0
    }

    /// The year on the panels during the show.
    pub(super) fn new_year_shown(&self) -> i32 {
        self.new_year.year
    }

    /// The real show runs, not a preview: it goes over the night.
    pub fn new_year_live(&self) -> bool {
        self.shows
            .current()
            .is_some_and(|r| std::ptr::eq(r.def, &SHOW))
    }

    /// The last minute is close: other shows stay away.
    pub(super) fn new_year_near(&self) -> bool {
        self.new_year.plan.is_some()
            && self.new_year_moment().1 >= -(COUNTDOWN + CLEAR_SECS)
            && self.new_year_moment().1 < 0.0
    }

    /// Something of it is on a panel or about to be, so the run loop must not
    /// doze through the night.
    pub fn new_year_awake(&self) -> bool {
        self.new_year.pin.is_some() || self.new_year_live() || self.new_year_near()
    }

    /// The screen that stays on the countdown now.
    pub fn new_year_screen(&self) -> Option<usize> {
        self.new_year.pin.map(|p| p.screen)
    }

    pub(crate) fn new_year_pin(&self, screen: usize) -> Option<Pin> {
        self.new_year.pin.filter(|p| p.screen == screen)
    }

    /// The pinned screen is the last one from the left, so a regular show can
    /// play on the others as on a shorter rack.
    pub(super) fn new_year_at_the_end(&self) -> bool {
        self.new_year
            .pin
            .is_some_and(|p| self.show_position(p.screen) as usize + 1 == self.screens.len())
    }

    fn wanted_screen(&self, plan: NewYearPlan) -> usize {
        let last = self.screens.len() - 1;
        plan.screen
            .filter(|&s| s <= last)
            .unwrap_or_else(|| self.show_order.get(last).copied().unwrap_or(last))
    }

    /// Put the screen on the countdown and start the show in time.
    pub(super) fn tick_new_year(&mut self, now: Secs) {
        let Some(plan) = self.new_year.plan else {
            self.new_year.pin = None;
            return;
        };
        let (year, since) = self.new_year_moment();
        let screen = self.wanted_screen(plan);
        let on = since < 0.0 && -since <= plan.hours as f64 * 3600.0;
        if !on || self.new_year.pin.is_some_and(|p| p.screen != screen) {
            self.new_year.pin = None;
        }
        if on
            && self.new_year.pin.is_none()
            && self.shows.current().is_none()
            && self.hold_on(screen).is_none()
            && !self.screens.iter().any(|s| s.transitioning())
            && now >= self.transition_free_at
        {
            let spec = self.next_screen_spec();
            self.transition_free_at = now + spec.secs + crate::screens::TRANSITION_GAP_SECS;
            self.new_year.pin = Some(Pin {
                screen,
                since: now,
                spec,
            });
        }

        if self.new_year_live() || self.new_year.stopped == Some(year) {
            return;
        }
        let r = self.next_show_rand();
        let spec = self.transitions.for_show(r);
        let run = crate::shows::schedule::ShowRun {
            def: &SHOW,
            started: now,
            spec,
            panels: self.screens.len() as u32,
            stopped: None,
        };
        // the panels change over just before 23:59, or in the middle of it
        // all after a restart
        let into = since + COUNTDOWN + run.play_start();
        if into < 0.0 || since >= PARTY - TAIL_SECS {
            return;
        }
        for i in 0..self.holds.len() {
            self.drop_hold(i, now);
        }
        self.show_request = None;
        self.new_year.year = year;
        let run = crate::shows::schedule::ShowRun {
            started: now - into,
            ..run
        };
        for s in &mut self.screens {
            s.extend_dwell(now, run.left(now));
        }
        self.shows.begin(run);
    }

    /// The show of `id` started: which year it is about.
    pub(super) fn new_year_started(&mut self, id: &str) {
        if id == ID {
            self.new_year.year = self.new_year_moment().0;
        }
    }

    /// The running show was stopped by hand.
    pub(super) fn new_year_stopped(&mut self) {
        if self.new_year_live() {
            self.new_year.stopped = Some(self.new_year.year);
        }
    }

    fn next_show_rand(&self) -> u64 {
        // a look at the dice without a throw: this runs every frame
        let mut rng = self.rng;
        super::xorshift(&mut rng)
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use super::*;
    use crate::p2::ui::ScreenUi;
    use crate::scene::Drawable;
    use crate::shows::new_year::PREVIEW;
    use crate::shows::schedule::ShowPhase;

    /// 2027-01-01 00:00 in Amsterdam.
    const MIDNIGHT: f64 = 1_798_761_600.0 - 3600.0;
    const PLAN: NewYearPlan = NewYearPlan {
        enabled: true,
        hours: 24,
        screen: None,
    };

    /// A rack whose own clock (`now`) is 0 at `left` seconds to midnight.
    struct Eve {
        m: Model,
        left: f64,
    }
    impl Eve {
        fn new(left: f64) -> Eve {
            let mut m = Model::new(Thresholds::default());
            m.set_screens(vec![vec![Role::Cpu, Role::Mem]; 4], vec![15.0; 4]);
            m.set_utc_offset_secs(3600);
            // wired from right to left
            let layout = Layout { panels: 4, gap: 46 };
            m.set_shows(
                ShowScheduler::new(true, 2, crate::shows::SHOWS.iter().collect()),
                layout,
                vec![3, 2, 1, 0],
            );
            m.set_new_year(PLAN);
            Eve { m, left }
        }
        fn tick(&mut self, now: Secs) {
            self.m.set_wall(MIDNIGHT - self.left + now);
            self.m.tick(now);
        }
        fn run(&mut self, from: Secs, to: Secs) {
            let mut now = from;
            while now < to {
                self.tick(now);
                now += 0.1;
            }
            self.tick(to);
        }
        fn frame(&self, screen: usize, now: Secs) -> Vec<Drawable> {
            self.m.frame(screen, now, &mut ScreenUi::new()).scene.items
        }
        fn world(&self, screen: usize, now: Secs) -> bool {
            let items = self.frame(screen, now);
            items.iter().any(|d| matches!(d, Drawable::World { .. }))
        }
        fn says(&self, screen: usize, now: Secs, what: &str) -> bool {
            let items = self.frame(screen, now);
            items
                .iter()
                .any(|d| matches!(d, Drawable::Run { text, .. } if text == what))
        }
    }

    #[test]
    fn the_rightmost_screen_stays_on_the_countdown() {
        let mut e = Eve::new(8.0 * 3600.0);
        e.tick(0.0);
        assert_eq!(e.m.new_year_screen(), Some(0), "right to left");
        e.run(0.0, 40.0);
        assert!(e.says(0, 40.0, "until 2027"));
        assert!((1..4).all(|i| !e.says(i, 40.0, "until 2027")));
        assert!(!e.m.screen(0).unwrap().transitioning(), "its loop waits");
        assert_eq!(e.m.place(0, 40.0).unwrap().elapsed, 0.0);
        // a regular show takes the other three
        e.run(40.0, 125.0);
        assert!(e.m.show_run().is_some());
        assert!(e.says(0, 125.0, "until 2027"));
        assert!((1..4).all(|i| e.world(i, 125.0)));
    }

    #[test]
    fn it_waits_for_its_time_and_for_the_setting() {
        let mut e = Eve::new(25.0 * 3600.0);
        e.run(0.0, 1.0);
        assert_eq!(e.m.new_year_screen(), None);
        let mut e = Eve::new(3600.0);
        e.m.set_new_year(NewYearPlan {
            screen: Some(2),
            ..PLAN
        });
        e.run(0.0, 1.0);
        assert_eq!(e.m.new_year_screen(), Some(2));
        e.m.set_new_year(NewYearPlan {
            enabled: false,
            ..PLAN
        });
        e.tick(1.1);
        assert_eq!(e.m.new_year_screen(), None);
        assert!(!e.m.new_year_awake());
    }

    #[test]
    fn the_show_is_on_the_second_and_goes_over_the_night() {
        let mut e = Eve::new(180.0);
        e.m.set_night_day(false);
        e.m.set_night_moon(true);
        e.run(0.0, 118.0);
        assert!(e.m.show_run().is_none(), "no regular show this close");
        assert!(e.m.new_year_awake());
        e.run(118.0, 120.0);
        assert!(e.m.new_year_live());
        let run = *e.m.show_run().unwrap();
        // 23:59:00 is the first second of the show, midnight its 60th
        assert!(run.local_t(120.0) < 0.05);
        assert!((run.local_t(150.0) - 30.0).abs() < 1e-3);
        assert!((run.local_t(180.0) - 60.0).abs() < 1e-3);
        e.run(120.0, 182.0);
        assert!((0..4).all(|i| e.world(i, 182.0)));
        assert_eq!(e.m.new_year_shown(), 2027);
        assert_eq!(e.m.new_year_screen(), None, "midnight is over");
        // after the party the moon has the panels back, and nothing starts again
        let end = run.started + run.total();
        e.run(182.0, end - 0.3);
        assert_eq!(run.phase(end - 0.3), Some(ShowPhase::Out));
        e.run(end - 0.3, end + 30.0);
        assert!(e.m.show_run().is_none() && !e.m.new_year_awake());
    }

    #[test]
    fn a_restart_joins_in_the_middle() {
        let mut e = Eve::new(20.0);
        e.tick(0.0);
        assert!((e.m.show_run().unwrap().local_t(0.0) - 40.0).abs() < 1e-3);
        assert!(e.world(1, 0.0));
        // also after midnight, about the year that began
        let mut e = Eve::new(-100.0);
        e.tick(0.0);
        assert!((e.m.show_run().unwrap().local_t(0.0) - 160.0).abs() < 1e-3);
        assert_eq!(e.m.new_year_shown(), 2027);
        let mut e = Eve::new(-299.0);
        e.run(0.0, 5.0);
        assert!(e.m.show_run().is_none());
    }

    #[test]
    fn stopping_the_party_keeps_it_off() {
        let mut e = Eve::new(-30.0);
        e.run(0.0, 2.0);
        e.m.stop_show(2.0);
        e.run(2.0, 60.0);
        assert!(!e.m.new_year_live());
    }

    #[test]
    fn a_preview_plays_on_every_panel_and_the_countdown_comes_back() {
        let mut e = Eve::new(6.0 * 3600.0);
        e.run(0.0, 5.0);
        assert!(e.m.request_show(Request::Id(&PREVIEW)));
        e.run(5.0, 10.0);
        assert!((0..4).all(|i| e.world(i, 10.0)));
        assert!(!e.m.new_year_live());
        assert_eq!(e.m.new_year_shown(), 2027);
        e.m.stop_show(10.0);
        e.run(10.0, 12.0);
        assert!(e.says(0, 12.0, "until 2027"));
        // too close to the real thing
        let mut e = Eve::new(100.0);
        e.m.request_show(Request::Id(&PREVIEW));
        e.run(0.0, 1.0);
        assert!(e.m.show_run().is_none());
    }

    #[test]
    fn the_real_one_takes_over_from_a_preview() {
        let mut e = Eve::new(170.0);
        e.run(0.0, 1.0);
        assert!(e.m.request_show(Request::Id(&PREVIEW)));
        e.run(1.0, 60.0);
        assert!(e.m.show_run().is_some() && !e.m.new_year_live());
        e.run(60.0, 111.0);
        assert!(e.m.new_year_live());
    }
}
