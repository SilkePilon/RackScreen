//! Where each loop stands, for the web UI's timeline.

use super::Model;
use crate::anim::Secs;

/// A screen's place in its loop. Under a held widget or a show the loop
/// stands still, and so does this.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    /// The current entry; `None` while a role that left the loop is still up.
    pub entry: Option<usize>,
    /// Seconds the current entry has been up, and how long it stays.
    pub elapsed: Secs,
    pub dwell: Secs,
    /// `elapsed` of `dwell`, 0..=1; a static screen stays at 0.
    pub progress: f64,
    /// The time is over; the screen waits for its turn to change.
    pub waiting: bool,
    /// The entry that comes, without the ones that cannot show now.
    pub next: Option<usize>,
}

impl Model {
    pub fn place(&self, screen: usize, now: Secs) -> Option<Place> {
        let s = self.screens.get(screen)?;
        // a show moved the dwell past its end when it began; a hold will
        // when it is over
        let show_end = self.shows.current().map(|r| r.started + r.total());
        // the loop waits under the New Year countdown too
        let covered = self
            .hold_on(screen)
            .map(|h| h.covers_from)
            .or_else(|| self.new_year_pin(screen).map(|p| p.since));
        let at = match (show_end, covered) {
            (Some(end), _) => end.max(now),
            (None, Some(from)) => from.min(now),
            (None, None) => now,
        };
        let next = s.coming(|r| self.role_available(r));
        Some(Place {
            entry: s.entry(),
            elapsed: s.elapsed(at),
            dwell: s.cycle_secs(),
            progress: s.progress(at),
            waiting: at == now && next.is_some() && s.ready_to_transition(now),
            next,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use crate::shows::schedule::Request;

    fn model(roles: Vec<Role>) -> Model {
        let mut m = Model::new(Thresholds::default());
        m.set_screens(vec![roles; 2], vec![15.0; 2]);
        for s in &mut m.screens {
            s.set_since(0.0);
        }
        m
    }

    #[test]
    fn a_place_follows_the_loop() {
        let mut m = model(vec![Role::Cpu, Role::Mem, Role::Cpu]);
        m.tick(5.0);
        let p = m.place(0, 5.0).unwrap();
        assert_eq!((p.entry, p.next), (Some(0), Some(1)));
        assert_eq!((p.elapsed, p.dwell), (5.0, 15.0));
        assert!(!p.waiting);
        // one at a time: the other screen waits
        m.set_one_at_a_time(true);
        m.tick(15.1);
        let p: Vec<_> = (0..2).map(|i| m.place(i, 15.1).unwrap()).collect();
        assert_eq!(p.iter().filter(|p| p.waiting).count(), 1);
        assert!(p.iter().all(|p| p.next == Some(1)), "also in the change");
        assert_eq!(m.place(9, 15.1), None);
    }

    #[test]
    fn a_role_that_cannot_show_is_not_next() {
        let mut m = model(vec![Role::Cpu, Role::Sen, Role::Mem]);
        m.tick(5.0);
        assert_eq!(m.place(0, 5.0).unwrap().next, Some(2));
        let m = model(vec![Role::Cpu]);
        assert_eq!(m.place(0, 5.0).unwrap().next, None);
    }

    #[test]
    fn a_place_stands_still_under_a_hold() {
        let mut m = model(vec![Role::Cpu, Role::Mem]);
        m.tick(5.0);
        m.hold(Some(0), Role::Weather, 30.0, 5.0).unwrap();
        for now in [6.0, 20.0, 34.0] {
            m.tick(now);
            let p = m.place(0, now).unwrap();
            assert_eq!((p.elapsed, p.waiting), (5.0, false), "at {now}");
            assert!((p.progress - 5.0 / 15.0).abs() < 1e-9);
        }
        m.tick(40.0);
        let p = m.place(0, 40.0).unwrap();
        assert!((p.elapsed - 9.6).abs() < 1e-6, "{}", p.elapsed);
    }

    #[test]
    fn a_place_stands_still_during_a_show() {
        let mut m = model(vec![Role::Cpu, Role::Mem]);
        m.tick(5.0);
        assert!(m.request_show(Request::Random));
        m.tick(5.05);
        assert!(m.show_run().is_some());
        let before = m.place(0, 5.05).unwrap().elapsed;
        assert!((before - 5.05).abs() < 1e-6, "{before}");
        m.tick(12.0);
        assert!((m.place(0, 12.0).unwrap().elapsed - before).abs() < 1e-6);
        m.stop_show(12.0);
        assert!((m.place(0, 12.0).unwrap().elapsed - before).abs() < 1e-6);
    }
}
