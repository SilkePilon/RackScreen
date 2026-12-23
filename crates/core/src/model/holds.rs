//! Held widgets ("show now") over the loops.

use super::Model;
use crate::anim::Secs;
use crate::hold::{Hold, HoldRefused, HoldView};
use crate::theme::Role;

impl Model {
    /// The hold on `screen`, if any (also one that is still going out).
    pub fn hold_on(&self, screen: usize) -> Option<&Hold> {
        self.holds.get(screen)?.as_ref()
    }

    /// Hold `role` on `screen` (or on every one, from the left) for `secs`,
    /// in the transition the loops use. The loop under it waits and goes on
    /// where it was.
    pub fn hold(
        &mut self,
        screen: Option<usize>,
        role: Role,
        secs: Secs,
        now: Secs,
    ) -> Result<(), HoldRefused> {
        if self.power_takeover() {
            return Err(HoldRefused::Power);
        }
        if !self.night_day {
            return Err(HoldRefused::Night);
        }
        if self.shows.current().is_some() || self.show_request.is_some() {
            return Err(HoldRefused::Show);
        }
        let screens: Vec<usize> = match screen {
            Some(i) if i >= self.screens.len() => return Err(HoldRefused::NoScreen),
            Some(i) => vec![i],
            None => (0..self.screens.len()).collect(),
        };
        // a running change is not cut off: with serialised transitions any
        // screen's, else only the screen's own
        let busy = |m: &Model, i: usize| m.screens[i].busy_until().unwrap_or(now);
        let all_busy = (0..self.screens.len()).fold(now, |t, i| t.max(busy(self, i)));
        let step = self.stagger_secs();
        for &i in &screens {
            let free = if self.one_at_a_time {
                all_busy
            } else {
                busy(self, i).max(now)
            };
            let turn = if screens.len() > 1 {
                self.show_position(i) as Secs * step
            } else {
                0.0
            };
            let spec = self.next_screen_spec();
            let mut hold = Hold::new(role, free + turn, secs, spec);
            if let Some(prev) = &self.holds[i] {
                hold = hold.taking_over(prev, now);
            }
            self.holds[i] = Some(hold);
        }
        Ok(())
    }

    /// End every hold, one screen after the other. One that has not started
    /// is dropped.
    pub fn end_holds(&mut self, now: Secs) {
        let step = self.stagger_secs();
        for i in 0..self.holds.len() {
            let at = now + self.show_position(i) as Secs * step;
            match &mut self.holds[i] {
                Some(h) if now < h.started && h.over.is_none() => self.holds[i] = None,
                Some(h) => h.release(at),
                None => {}
            }
        }
    }

    /// Take the hold off `screen`; its loop goes on where it was.
    pub(super) fn drop_hold(&mut self, screen: usize, now: Secs) {
        if let Some(h) = self.holds.get_mut(screen).and_then(Option::take) {
            self.screens[screen].shift_dwell((now - h.covers_from).max(0.0));
        }
    }

    /// Drop the holds that are over.
    pub(super) fn tick_holds(&mut self, now: Secs) {
        for i in 0..self.holds.len() {
            if let Some(end) = self.holds[i]
                .as_ref()
                .filter(|h| h.view(now).is_none())
                .map(Hold::end)
            {
                self.drop_hold(i, end);
            }
        }
    }

    /// A screen changes to or from its held widget now or in a moment, so
    /// with serialised transitions no loop may take the slot.
    pub(super) fn hold_changing(&self, now: Secs) -> bool {
        let soon = self.transitions.screens.secs + crate::screens::TRANSITION_GAP_SECS;
        self.holds
            .iter()
            .flatten()
            .any(|h| h.view(now) != Some(HoldView::Held) || h.left(now) < soon)
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use crate::hold::{HoldRefused, HoldView};
    use crate::shows::schedule::Request;

    fn model(screens: usize) -> Model {
        let mut m = Model::new(Thresholds::default());
        m.set_screens(
            vec![vec![Role::Cpu, Role::Mem]; screens],
            vec![15.0; screens],
        );
        for s in &mut m.screens {
            s.set_since(0.0);
        }
        m.set_one_at_a_time(true);
        m
    }

    fn run(m: &mut Model, from: Secs, to: Secs) {
        let mut now = from;
        while now < to {
            m.tick(now);
            now += 0.05;
        }
        m.tick(to);
    }

    #[test]
    fn the_loop_waits_under_a_hold_and_goes_on() {
        let mut m = model(1);
        run(&mut m, 0.0, 5.0);
        m.hold(Some(0), Role::Weather, 30.0, 5.0).unwrap();
        run(&mut m, 5.0, 30.0);
        assert_eq!(m.hold_on(0).unwrap().view(30.0), Some(HoldView::Held));
        assert!(!m.screen(0).unwrap().transitioning(), "15 s are long over");
        run(&mut m, 30.0, 35.5);
        assert!(m.hold_on(0).is_none());
        let s = m.screen(0).unwrap();
        assert_eq!(s.current(), Role::Cpu);
        assert!((s.elapsed(35.5) - 5.1).abs() < 0.01, "{}", s.elapsed(35.5));
    }

    #[test]
    fn holds_on_every_screen_start_one_after_the_other() {
        let mut m = model(3);
        m.tick(1.0);
        m.hold(None, Role::Weather, 10.0, 1.0).unwrap();
        for i in 0..3 {
            let at = m.hold_on(i).unwrap().started;
            assert!((at - (1.0 + i as Secs * 0.95)).abs() < 1e-6, "{i}: {at}");
        }
        let mut now = 1.0;
        while now < 20.0 {
            m.tick(now);
            let changing = (0..3)
                .filter(|&i| {
                    matches!(
                        m.hold_on(i).and_then(|h| h.view(now)),
                        Some(HoldView::Mix { .. })
                    ) || m.screen(i).unwrap().transitioning()
                })
                .count();
            assert!(changing <= 1, "{changing} screens change at {now}");
            now += 0.05;
        }
        assert!((0..3).all(|i| m.hold_on(i).is_none()));
    }

    #[test]
    fn a_hold_waits_for_a_running_change() {
        let mut m = model(2);
        m.tick(0.0);
        assert!(m.force_transition(Some(1), 1.0));
        m.tick(1.0);
        assert!(m.screen(1).unwrap().transitioning());
        m.hold(Some(0), Role::Weather, 10.0, 1.1).unwrap();
        assert!((m.hold_on(0).unwrap().started - 1.4).abs() < 1e-6);
    }

    #[test]
    fn a_second_hold_takes_over_from_the_first() {
        let mut m = model(1);
        run(&mut m, 0.0, 5.0);
        m.hold(Some(0), Role::Weather, 30.0, 5.0).unwrap();
        run(&mut m, 5.0, 10.0);
        m.hold(Some(0), Role::Moon, 10.0, 10.0).unwrap();
        let h = m.hold_on(0).unwrap();
        assert_eq!(
            (h.role, h.over, h.covers_from),
            (Role::Moon, Some(Role::Weather), 5.0)
        );
        run(&mut m, 10.0, 20.5);
        assert!((m.screen(0).unwrap().elapsed(20.5) - 5.1).abs() < 0.01);
    }

    #[test]
    fn a_jump_or_a_stop_ends_a_hold() {
        let mut m = model(2);
        m.tick(1.0);
        m.hold(Some(0), Role::Weather, 30.0, 1.0).unwrap();
        m.tick(3.0);
        assert!(!m.force_transition(Some(0), 3.0), "the loop is covered");
        assert!(m.jump_to(0, Role::Mem, 3.0));
        assert!(m.hold_on(0).is_none());
        m.hold(Some(0), Role::Weather, 30.0, 4.0).unwrap();
        m.tick(6.0);
        m.end_holds(6.0);
        assert!(m.hold_on(0).is_some(), "goes out in its transition");
        m.tick(6.41);
        assert!(m.hold_on(0).is_none());
    }

    #[test]
    fn a_show_ends_every_hold_before_it_starts() {
        let mut m = model(2);
        m.tick(1.0);
        m.hold(None, Role::Weather, 60.0, 1.0).unwrap();
        run(&mut m, 1.0, 5.0);
        assert!(m.request_show(Request::Random));
        let mut now = 5.0;
        while m.show_run().is_none() {
            m.tick(now);
            now += 0.05;
            assert!(now < 8.0, "the show never started");
        }
        assert!(m.hold_on(0).is_none() && m.hold_on(1).is_none());
        assert_eq!(
            m.hold(Some(0), Role::Weather, 30.0, now),
            Err(HoldRefused::Show)
        );
    }

    #[test]
    fn refusals_say_why() {
        let mut m = model(2);
        m.tick(1.0);
        assert_eq!(
            m.hold(Some(2), Role::Cpu, 30.0, 1.0),
            Err(HoldRefused::NoScreen)
        );
        m.hold(Some(0), Role::Weather, 60.0, 1.0).unwrap();
        m.tick(3.0);
        m.set_night_day(false);
        assert_eq!(
            m.hold(Some(0), Role::Cpu, 30.0, 3.0),
            Err(HoldRefused::Night)
        );
        m.tick(3.5);
        assert!(m.hold_on(0).is_none(), "the night ends holds");
        m.set_night_day(true);
        m.power = Some(crate::power::machine::PowerView {
            stage: crate::power::machine::Stage::StoppingApps,
            takeover: true,
            dry: false,
            ups: crate::power::UpsReading::default(),
            next: None,
            trigger: None,
            progress: crate::power::machine::Progress::default(),
            full_runtime_secs: None,
        });
        assert_eq!(
            m.hold(Some(0), Role::Cpu, 30.0, 4.0),
            Err(HoldRefused::Power)
        );
    }

    #[test]
    fn a_schedule_that_never_plays_does_not_end_a_hold() {
        // one screen plays no shows, so the schedule stays due
        let mut m = model(1);
        let shows = vec![&crate::shows::SHOWS[0]];
        m.configure_shows(
            true,
            2,
            shows,
            crate::shows::world::Layout { panels: 1, gap: 0 },
            vec![0],
            0.0,
        );
        m.tick(500.0);
        m.hold(Some(0), Role::Weather, 30.0, 500.0).unwrap();
        run(&mut m, 500.0, 510.0);
        assert_eq!(m.hold_on(0).unwrap().view(510.0), Some(HoldView::Held));
    }
}
