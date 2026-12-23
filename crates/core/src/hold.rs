//! "Show now": a widget held on one screen over its loop for a while. Pure
//! timing; the model decides when one starts and what is under it.

use crate::anim::Secs;
use crate::theme::Role;
use crate::transition::Spec;

pub const MIN_HOLD_SECS: u32 = 3;
pub const MAX_HOLD_SECS: u32 = 300;
pub const DEFAULT_HOLD_SECS: u32 = 30;

/// Why a widget cannot be held right now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HoldRefused {
    Show,
    Night,
    Power,
    NoScreen,
}

impl HoldRefused {
    /// For the person who asked.
    pub fn message(self) -> &'static str {
        match self {
            HoldRefused::Show => "Wait for the show to finish first.",
            HoldRefused::Night => "The panels are asleep: switch night mode off first.",
            HoldRefused::Power => "The panels show the power outage until it is over.",
            HoldRefused::NoScreen => "There is no such screen.",
        }
    }
}

/// What a screen with a hold shows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HoldView {
    /// The loop: the hold waits for its turn.
    Loop,
    /// The change to the held widget at `t`, or back from it.
    Mix {
        t: f32,
        back: bool,
    },
    Held,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hold {
    pub role: Role,
    /// The widget this hold took over from, when the screen already had one.
    pub over: Option<Role>,
    /// Since when a hold covers the loop (an earlier one when it took over).
    pub covers_from: Secs,
    pub started: Secs,
    /// When the change back starts.
    until: Secs,
    pub spec: Spec,
}

impl Hold {
    /// Hold `role` from `start` for `secs`, the change to it included.
    pub fn new(role: Role, start: Secs, secs: Secs, spec: Spec) -> Hold {
        Hold {
            role,
            over: None,
            covers_from: start,
            started: start,
            until: start + secs.max(spec.secs),
            spec,
        }
    }

    /// The same hold, taking over from `prev` on the same screen.
    pub fn taking_over(mut self, prev: &Hold, now: Secs) -> Hold {
        if now >= prev.started {
            self.over = Some(prev.role);
            self.covers_from = prev.covers_from;
        }
        self
    }

    /// When the loop has the screen back.
    pub fn end(&self) -> Secs {
        self.until + self.spec.secs
    }

    /// Seconds until the change back.
    pub fn left(&self, now: Secs) -> Secs {
        (self.until - now.max(self.started)).max(0.0)
    }

    /// `None` once it is over.
    pub fn view(&self, now: Secs) -> Option<HoldView> {
        // a hair of slack, so `start + secs` lands in the next part
        let now = now + 1e-9;
        let t = |from: Secs| ((now - from) / self.spec.secs) as f32;
        Some(if now < self.started {
            HoldView::Loop
        } else if t(self.started) < 1.0 {
            HoldView::Mix {
                t: t(self.started),
                back: false,
            }
        } else if now < self.until {
            HoldView::Held
        } else if t(self.until) < 1.0 {
            HoldView::Mix {
                t: t(self.until),
                back: true,
            }
        } else {
            return None;
        })
    }

    /// Change back at `at`, or right after the change to the widget when
    /// that still runs then. Never later than planned.
    pub fn release(&mut self, at: Secs) {
        self.until = self.until.min(at.max(self.started + self.spec.secs));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hold_goes_in_stays_and_goes_back() {
        let h = Hold::new(Role::Cpu, 10.0, 30.0, Spec::default());
        assert_eq!(h.view(9.9), Some(HoldView::Loop));
        assert_eq!(h.left(9.0), 30.0, "it has not started");
        let mix = |v: Option<HoldView>| match v {
            Some(HoldView::Mix { t, back }) => ((t * 100.0).round() as i32, back),
            v => panic!("not a mix: {v:?}"),
        };
        assert_eq!(mix(h.view(10.1)), (25, false));
        assert_eq!(h.view(10.4), Some(HoldView::Held));
        assert_eq!(h.left(20.0), 20.0);
        assert_eq!(mix(h.view(40.0)), (0, true));
        assert_eq!(mix(h.view(40.2)), (50, true));
        assert_eq!(h.left(40.2), 0.0);
        assert_eq!(h.view(40.4), None);
        assert!((h.end() - 40.4).abs() < 1e-9);
    }

    #[test]
    fn release_ends_it_early_but_never_mid_change() {
        let mut h = Hold::new(Role::Cpu, 10.0, 30.0, Spec::default());
        h.release(20.0);
        assert!((h.end() - 20.4).abs() < 1e-9);
        h.release(25.0);
        assert!((h.end() - 20.4).abs() < 1e-9, "never later");
        let mut h = Hold::new(Role::Cpu, 10.0, 30.0, Spec::default());
        h.release(10.1);
        assert_eq!(
            h.view(10.3)
                .map(|v| matches!(v, HoldView::Mix { back: false, .. })),
            Some(true)
        );
        assert_eq!(
            h.view(10.5)
                .map(|v| matches!(v, HoldView::Mix { back: true, .. })),
            Some(true)
        );
    }
}
