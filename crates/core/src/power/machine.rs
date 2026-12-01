//! The outage state machine (spec section 2). Pure: inputs in, actions out.

use serde::{Deserialize, Serialize};

use super::{Mode, Settings, Trigger, UpsReading};

/// How long "Power back" stays on the panels.
pub const POWER_BACK_SECS: f64 = 10.0;
/// After a failed FSD on battery: wait this long, then send it again.
pub const FSD_RETRY_SECS: f64 = 30.0;
/// After a failed restore (with `restore.auto`): wait this long, then try again.
pub const RESTORE_RETRY_SECS: f64 = 300.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunKind {
    Real,
    Dry,
    /// Stop the apps and put them back; never FSD.
    AppStopTest,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum State {
    #[default]
    Idle,
    OnBattery {
        since: f64,
    },
    StoppingApps {
        kind: RunKind,
        trigger: Trigger,
        started: f64,
    },
    WaitingVolumes {
        kind: RunKind,
        trigger: Trigger,
        started: f64,
    },
    /// FSD sent (in a dry run: would have been).
    Fsd {
        kind: RunKind,
        trigger: Trigger,
        at: f64,
    },
    Restoring {
        started: f64,
    },
    RestoreFailed {
        error: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Manual {
    ShutdownNow,
    DryRun,
    AppStopTest,
    Cancel,
    Restore,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Ups(UpsReading),
    Tick,
    /// The running step (stop apps, wait volumes, restore) finished.
    /// Only from the step the last action started; never from an aborted one.
    StepDone {
        ok: bool,
        error: Option<String>,
    },
    Manual(Manual),
    /// The process started with a restore file on disk.
    PendingRestore,
    /// The real FSD did not reach upsd.
    FsdFailed {
        error: String,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    StopApps {
        dry: bool,
    },
    WaitVolumes {
        dry: bool,
    },
    /// Stop the running step without waiting for it.
    /// The controller drops the step task; an aborted step never reports `StepDone`.
    AbortStep,
    Fsd {
        dry: bool,
    },
    Restore,
    Log(String),
}

/// Counts the controller fills in for the view.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progress {
    pub apps_stopped: u32,
    pub apps_total: u32,
    pub volumes_left: u32,
    pub hosts_up: u32,
    pub hosts_expected: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    OnBattery,
    StoppingApps,
    WaitingVolumes,
    Fsd,
    PowerBack,
    Restoring,
    RestoreFailed,
}

/// What the panels and the web UI show about an outage.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PowerView {
    pub stage: Stage,
    /// All panels show the outage view.
    pub takeover: bool,
    pub dry: bool,
    pub ups: UpsReading,
    pub next: Option<(Trigger, u32)>,
    pub trigger: Option<Trigger>,
    pub progress: Progress,
    pub full_runtime_secs: Option<u32>,
}

pub struct Machine {
    state: State,
    settings: Settings,
    ups: Option<UpsReading>,
    on_battery_since: Option<f64>,
    power_back_until: Option<f64>,
    /// The last FSD failed with this error; cleared by the next attempt.
    fsd_error: Option<String>,
    /// When to send the failed FSD again (on battery only).
    fsd_retry_at: Option<f64>,
    /// A restore file is on disk (the controller keeps this up to date).
    restore_pending: bool,
    /// When to try a failed restore again.
    restore_retry_at: Option<f64>,
}

impl Machine {
    pub fn new(settings: Settings) -> Machine {
        Machine {
            state: State::Idle,
            settings,
            ups: None,
            on_battery_since: None,
            power_back_until: None,
            fsd_error: None,
            fsd_retry_at: None,
            restore_pending: false,
            restore_retry_at: None,
        }
    }

    /// Whether a restore file is on disk: a failed restore is tried again
    /// only while there is something to restore.
    pub fn set_restore_pending(&mut self, pending: bool) {
        self.restore_pending = pending;
    }

    pub fn state(&self) -> &State {
        &self.state
    }

    pub fn settings(&self) -> &Settings {
        &self.settings
    }

    /// New settings. Leaving `Armed` before FSD stops an automatic real run
    /// and puts the apps back; a manual "Shut down now" and anything after
    /// FSD go on.
    pub fn set_settings(&mut self, now: f64, settings: Settings) -> Vec<Action> {
        let disarmed = self.settings.mode == Mode::Armed && settings.mode != Mode::Armed;
        self.settings = settings;
        let mut out = Vec::new();
        if disarmed {
            if let State::StoppingApps {
                kind: RunKind::Real,
                trigger,
                ..
            }
            | State::WaitingVolumes {
                kind: RunKind::Real,
                trigger,
                ..
            } = self.state
            {
                if trigger != Trigger::Manual {
                    out.push(Action::AbortStep);
                    out.push(Action::Log(
                        "cancelled: power.mode is no longer armed; restoring".into(),
                    ));
                    self.state = State::Restoring { started: now };
                    out.push(Action::Restore);
                }
            }
        }
        out
    }

    /// Why the last real FSD failed, while it is being sent again.
    pub fn fsd_error(&self) -> Option<&str> {
        self.fsd_error.as_deref()
    }

    pub fn ups(&self) -> Option<&UpsReading> {
        self.ups.as_ref()
    }

    pub fn on_battery_for(&self, now: f64) -> f64 {
        self.on_battery_since.map(|s| now - s).unwrap_or(0.0)
    }

    fn on_battery(&self) -> bool {
        self.ups.as_ref().is_some_and(|u| u.on_battery)
    }

    fn run_kind(&self) -> RunKind {
        if self.settings.mode == Mode::Armed {
            RunKind::Real
        } else {
            RunKind::Dry
        }
    }

    /// Whether the panels show the outage view at `now`.
    fn takeover_shown(&self, now: f64) -> bool {
        match &self.state {
            State::OnBattery { since } => now - since >= self.settings.takeover_delay_secs as f64,
            State::StoppingApps { kind, .. } | State::WaitingVolumes { kind, .. } => {
                *kind != RunKind::AppStopTest
            }
            State::Fsd { .. } => true,
            _ => false,
        }
    }

    pub fn allowed(&self, m: Manual) -> Result<(), &'static str> {
        let idle = matches!(self.state, State::Idle | State::OnBattery { .. });
        match m {
            Manual::ShutdownNow if self.settings.mode != Mode::Armed => {
                Err("arm the shutdown first (power.mode: armed)")
            }
            Manual::ShutdownNow | Manual::DryRun if idle => Ok(()),
            Manual::ShutdownNow | Manual::DryRun => Err("a run is already going"),
            Manual::AppStopTest if self.settings.mode == Mode::Off => {
                Err("power.mode is off; set it to Dry run or Armed first")
            }
            Manual::AppStopTest if self.on_battery() => Err("not while on battery"),
            Manual::AppStopTest if self.state == State::Idle => Ok(()),
            Manual::AppStopTest => Err("a run is already going"),
            Manual::Cancel => match self.state {
                State::StoppingApps { .. } | State::WaitingVolumes { .. } => Ok(()),
                State::Fsd { .. } if self.fsd_error.is_some() => {
                    Err("FSD failed; it is sent again while on battery")
                }
                State::Fsd { .. } => Err("FSD was sent; there is no way back"),
                _ => Err("nothing to cancel"),
            },
            Manual::Restore => match self.state {
                State::Idle | State::RestoreFailed { .. } => Ok(()),
                _ => Err("not while a run is going"),
            },
        }
    }

    pub fn step(&mut self, now: f64, input: Input) -> Vec<Action> {
        let mut out = Vec::new();
        match input {
            Input::Ups(r) => {
                let was_on = self.on_battery();
                let on = r.on_battery;
                if on && !was_on {
                    self.on_battery_since = Some(now);
                    self.power_back_until = None;
                    out.push(Action::Log("on battery".into()));
                }
                if !on && was_on {
                    if self.takeover_shown(now) {
                        self.power_back_until = Some(now + POWER_BACK_SECS);
                    }
                    self.on_battery_since = None;
                    out.push(Action::Log("mains back".into()));
                    self.ups = Some(r.clone());
                    self.mains_back(now, &mut out);
                }
                self.ups = Some(r);
            }
            Input::Tick => self.timeouts(now, &mut out),
            Input::StepDone { ok, error } => self.step_done(now, ok, error, &mut out),
            Input::Manual(m) => match self.allowed(m) {
                Ok(()) => self.manual(now, m, &mut out),
                Err(why) => out.push(Action::Log(format!("refused {m:?}: {why}"))),
            },
            Input::FsdFailed { error } => self.fsd_failed(now, error, &mut out),
            Input::PendingRestore => {
                if matches!(self.state, State::Idle | State::OnBattery { .. }) {
                    self.state = State::Restoring { started: now };
                    out.push(Action::Log(
                        "restore pending from before the shutdown".into(),
                    ));
                    out.push(Action::Restore);
                }
            }
        }
        self.settle(now, &mut out);
        out
    }

    fn start(&mut self, now: f64, kind: RunKind, trigger: Trigger, out: &mut Vec<Action>) {
        self.state = State::StoppingApps {
            kind,
            trigger,
            started: now,
        };
        out.push(Action::Log(format!(
            "shutdown started: {trigger:?} ({kind:?})"
        )));
        out.push(Action::StopApps {
            dry: kind == RunKind::Dry,
        });
    }

    /// The FSD step: what each kind of run does once the apps are down.
    fn finish(&mut self, now: f64, kind: RunKind, trigger: Trigger, out: &mut Vec<Action>) {
        match kind {
            RunKind::Real => {
                self.state = State::Fsd {
                    kind,
                    trigger,
                    at: now,
                };
                self.fsd_error = None;
                self.fsd_retry_at = None;
                out.push(Action::Log("sending FSD".into()));
                out.push(Action::Fsd { dry: false });
            }
            RunKind::Dry => {
                out.push(Action::Log("dry run: would send FSD now".into()));
                out.push(Action::Fsd { dry: true });
                self.state = if trigger == Trigger::Manual {
                    State::Idle
                } else {
                    State::Fsd {
                        kind,
                        trigger,
                        at: now,
                    }
                };
            }
            RunKind::AppStopTest => {
                self.state = State::Restoring { started: now };
                out.push(Action::Restore);
            }
        }
    }

    fn mains_back(&mut self, now: f64, out: &mut Vec<Action>) {
        match self.state.clone() {
            State::OnBattery { .. } => self.state = State::Idle,
            State::StoppingApps { kind, trigger, .. }
            | State::WaitingVolumes { kind, trigger, .. }
                if trigger != Trigger::Manual =>
            {
                out.push(Action::AbortStep);
                out.push(Action::Log("cancelled: mains back before FSD".into()));
                if kind == RunKind::Real {
                    self.state = State::Restoring { started: now };
                    out.push(Action::Restore);
                } else {
                    self.state = State::Idle;
                }
            }
            State::Fsd {
                kind: RunKind::Dry, ..
            } => self.state = State::Idle,
            // The FSD never reached upsd: nothing powered off, so the apps
            // must be able to come back.
            State::Fsd {
                kind: RunKind::Real,
                ..
            } => {
                if let Some(e) = self.fsd_error.take() {
                    self.fsd_retry_at = None;
                    out.push(Action::Log(format!(
                        "FSD failed ({e}) and mains is back; restore the apps"
                    )));
                    self.state = State::RestoreFailed {
                        error: format!("FSD failed: {e}"),
                    };
                    self.restore_retry_at = Some(now);
                }
            }
            _ => {}
        }
    }

    fn fsd_failed(&mut self, now: f64, error: String, out: &mut Vec<Action>) {
        if !matches!(
            self.state,
            State::Fsd {
                kind: RunKind::Real,
                ..
            }
        ) {
            return;
        }
        if self.on_battery() {
            out.push(Action::Log(format!(
                "FSD failed ({error}); sending it again in {FSD_RETRY_SECS} s"
            )));
            self.fsd_error = Some(error);
            self.fsd_retry_at = Some(now + FSD_RETRY_SECS);
        } else {
            out.push(Action::Log(format!(
                "FSD failed ({error}) on mains; giving up"
            )));
            self.fsd_error = None;
            self.fsd_retry_at = None;
            self.state = State::RestoreFailed {
                error: format!("FSD failed: {error}"),
            };
            self.restore_retry_at = Some(now);
        }
    }

    fn timeouts(&mut self, now: f64, out: &mut Vec<Action>) {
        match self.state.clone() {
            State::StoppingApps {
                kind,
                trigger,
                started,
            } if now - started >= self.settings.app_stop_timeout_secs as f64 => {
                out.push(Action::AbortStep);
                out.push(Action::Log("stopping apps timed out; going on".into()));
                self.finish(now, kind, trigger, out);
            }
            State::WaitingVolumes {
                kind,
                trigger,
                started,
            } if now - started >= self.settings.volume_detach_timeout_secs as f64 => {
                out.push(Action::AbortStep);
                out.push(Action::Log("volumes still attached; going on".into()));
                self.finish(now, kind, trigger, out);
            }
            State::Fsd {
                kind: RunKind::Real,
                ..
            } if self.fsd_retry_at.is_some_and(|t| now >= t) && self.on_battery() => {
                // a new attempt: it counts as sent unless `FsdFailed` follows
                self.fsd_retry_at = None;
                self.fsd_error = None;
                out.push(Action::Log("sending FSD again".into()));
                out.push(Action::Fsd { dry: false });
            }
            State::RestoreFailed { .. }
                if self.settings.restore_auto
                    && self.restore_pending
                    && self.restore_retry_at.is_some_and(|t| now >= t) =>
            {
                self.restore_retry_at = None;
                out.push(Action::Log("restore failed earlier; trying again".into()));
                self.state = State::Restoring { started: now };
                out.push(Action::Restore);
            }
            _ => {}
        }
    }

    fn step_done(&mut self, now: f64, ok: bool, error: Option<String>, out: &mut Vec<Action>) {
        if let Some(e) = &error {
            out.push(Action::Log(format!("step failed: {e}")));
        }
        match self.state.clone() {
            State::StoppingApps { kind, trigger, .. } => {
                self.state = State::WaitingVolumes {
                    kind,
                    trigger,
                    started: now,
                };
                out.push(Action::WaitVolumes {
                    dry: kind == RunKind::Dry,
                });
            }
            State::WaitingVolumes { kind, trigger, .. } => self.finish(now, kind, trigger, out),
            State::Restoring { .. } => {
                if ok {
                    out.push(Action::Log("restore done".into()));
                    self.state = State::Idle;
                } else {
                    self.state = State::RestoreFailed {
                        error: error.unwrap_or_else(|| "restore failed".into()),
                    };
                    self.restore_retry_at = Some(now + RESTORE_RETRY_SECS);
                }
            }
            _ => {}
        }
    }

    fn manual(&mut self, now: f64, m: Manual, out: &mut Vec<Action>) {
        match m {
            Manual::ShutdownNow => self.start(now, RunKind::Real, Trigger::Manual, out),
            Manual::DryRun => self.start(now, RunKind::Dry, Trigger::Manual, out),
            Manual::AppStopTest => self.start(now, RunKind::AppStopTest, Trigger::Manual, out),
            Manual::Cancel => {
                let kind = match self.state {
                    State::StoppingApps { kind, .. } | State::WaitingVolumes { kind, .. } => kind,
                    _ => return,
                };
                out.push(Action::AbortStep);
                out.push(Action::Log("cancelled from the web UI".into()));
                if kind == RunKind::Dry {
                    self.state = State::Idle;
                } else {
                    self.state = State::Restoring { started: now };
                    out.push(Action::Restore);
                }
            }
            Manual::Restore => {
                self.state = State::Restoring { started: now };
                out.push(Action::Restore);
            }
        }
    }

    /// Automatic moves after every input: enter `OnBattery`, fire triggers.
    fn settle(&mut self, now: f64, out: &mut Vec<Action>) {
        if self.settings.mode == Mode::Off {
            if matches!(self.state, State::OnBattery { .. }) {
                self.state = State::Idle;
            }
            return;
        }
        if self.state == State::Idle && self.on_battery() {
            self.state = State::OnBattery {
                since: self.on_battery_since.unwrap_or(now),
            };
        }
        // A flicker shorter than the takeover delay never reaches the triggers.
        let fired = match (&self.ups, self.on_battery_since) {
            (Some(u), Some(since)) if now - since >= self.settings.takeover_delay_secs as f64 => {
                self.settings.triggers.fired(u, now - since)
            }
            _ => None,
        };
        let Some(trigger) = fired else { return };
        let real = self.run_kind() == RunKind::Real;
        match self.state {
            State::OnBattery { .. } => self.start(now, self.run_kind(), trigger, out),
            // A dry run touches nothing, so it never cuts a restore short:
            // the restore finishes, then the dry run starts from OnBattery.
            State::RestoreFailed { .. } if real => self.start(now, RunKind::Real, trigger, out),
            State::Restoring { .. } if real => {
                out.push(Action::AbortStep);
                self.start(now, RunKind::Real, trigger, out);
            }
            // A real outage outranks an App stop test or a manual dry run.
            // In dry mode the App stop test already scaled the apps down for
            // real, so they are put back first.
            State::StoppingApps {
                kind: RunKind::AppStopTest,
                trigger: Trigger::Manual,
                ..
            }
            | State::WaitingVolumes {
                kind: RunKind::AppStopTest,
                trigger: Trigger::Manual,
                ..
            } if !real => {
                out.push(Action::AbortStep);
                out.push(Action::Log(
                    "app stop test stopped by an outage; restoring".into(),
                ));
                self.state = State::Restoring { started: now };
                out.push(Action::Restore);
            }
            State::StoppingApps {
                kind,
                trigger: Trigger::Manual,
                ..
            }
            | State::WaitingVolumes {
                kind,
                trigger: Trigger::Manual,
                ..
            } if kind != RunKind::Real => {
                out.push(Action::AbortStep);
                self.start(now, self.run_kind(), trigger, out);
            }
            _ => {}
        }
    }

    pub fn view(
        &self,
        now: f64,
        progress: Progress,
        full_runtime: Option<u32>,
    ) -> Option<PowerView> {
        let ups = self.ups.clone().unwrap_or_default();
        let next = self
            .on_battery_since
            .and_then(|s| self.settings.triggers.next(&ups, now - s, full_runtime));
        let running = matches!(
            self.state,
            State::StoppingApps { .. } | State::WaitingVolumes { .. } | State::Fsd { .. }
        );
        let make = |stage, takeover, dry, trigger| {
            Some(PowerView {
                stage,
                takeover,
                dry,
                ups: ups.clone(),
                next,
                trigger,
                progress,
                full_runtime_secs: full_runtime,
            })
        };
        if !running && self.power_back_until.is_some_and(|t| now < t) {
            return make(Stage::PowerBack, true, false, None);
        }
        let takeover = self.takeover_shown(now);
        match &self.state {
            State::Idle => None,
            State::RestoreFailed { .. } => make(Stage::RestoreFailed, false, false, None),
            State::OnBattery { .. } if self.settings.mode == Mode::Off => None,
            State::OnBattery { .. } => make(
                Stage::OnBattery,
                takeover,
                self.settings.mode == Mode::Dry,
                None,
            ),
            State::StoppingApps { kind, trigger, .. } => make(
                Stage::StoppingApps,
                takeover,
                *kind == RunKind::Dry,
                Some(*trigger),
            ),
            State::WaitingVolumes { kind, trigger, .. } => make(
                Stage::WaitingVolumes,
                takeover,
                *kind == RunKind::Dry,
                Some(*trigger),
            ),
            State::Fsd { kind, trigger, .. } => {
                make(Stage::Fsd, true, *kind == RunKind::Dry, Some(*trigger))
            }
            State::Restoring { .. } => make(Stage::Restoring, false, false, None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::power::{Mode, Settings, Trigger, Triggers, UpsReading};

    fn settings(mode: Mode) -> Settings {
        Settings {
            mode,
            triggers: Triggers {
                runtime_left_secs: Some(360),
                on_battery_secs: Some(600),
                charge_pct: None,
            },
            takeover_delay_secs: 5,
            app_stop_timeout_secs: 180,
            volume_detach_timeout_secs: 120,
            restore_auto: true,
        }
    }

    fn ups(on_battery: bool, runtime: u32) -> Input {
        Input::Ups(UpsReading {
            on_battery,
            charge_pct: Some(50.0),
            runtime_secs: Some(runtime),
            load_pct: 7.0,
            nominal_w: 900.0,
            offdelay_secs: 20,
            ..UpsReading::default()
        })
    }

    /// The actions without the log lines.
    fn acts(v: Vec<Action>) -> Vec<Action> {
        v.into_iter()
            .filter(|a| !matches!(a, Action::Log(_)))
            .collect()
    }

    fn done(m: &mut Machine, now: f64) -> Vec<Action> {
        acts(m.step(
            now,
            Input::StepDone {
                ok: true,
                error: None,
            },
        ))
    }

    #[test]
    fn on_battery_then_takeover_after_the_delay() {
        let mut m = Machine::new(settings(Mode::Armed));
        assert_eq!(acts(m.step(0.0, ups(false, 1500))), vec![]);
        assert_eq!(m.view(0.0, Progress::default(), None), None);
        assert_eq!(acts(m.step(10.0, ups(true, 1500))), vec![]);
        assert_eq!(m.state(), &State::OnBattery { since: 10.0 });
        let v = m.view(12.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::OnBattery, false));
        let v = m.view(15.0, Progress::default(), None).unwrap();
        assert!(v.takeover);
        // runtime 1500 - 360 = 1140 s, battery 600 - 5 = 595 s
        assert_eq!(v.next, Some((Trigger::OnBattery, 595)));
    }

    #[test]
    fn armed_run_goes_to_fsd_and_stays() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 1500));
        assert_eq!(
            acts(m.step(5.0, ups(true, 300))),
            vec![Action::StopApps { dry: false }]
        );
        assert!(matches!(
            m.state(),
            State::StoppingApps {
                kind: RunKind::Real,
                trigger: Trigger::RuntimeLeft,
                ..
            }
        ));
        assert_eq!(done(&mut m, 40.0), vec![Action::WaitVolumes { dry: false }]);
        assert_eq!(done(&mut m, 60.0), vec![Action::Fsd { dry: false }]);
        assert!(matches!(
            m.state(),
            State::Fsd {
                kind: RunKind::Real,
                ..
            }
        ));
        // no way back once FSD is out
        assert_eq!(acts(m.step(70.0, ups(false, 1500))), vec![]);
        assert!(matches!(m.state(), State::Fsd { .. }));
        assert_eq!(
            m.allowed(Manual::Cancel),
            Err("FSD was sent; there is no way back")
        );
    }

    #[test]
    fn dry_run_from_an_outage_waits_for_mains_then_shows_power_back() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(true, 1500));
        assert_eq!(
            acts(m.step(601.0, Input::Tick)),
            vec![Action::StopApps { dry: true }]
        );
        assert_eq!(done(&mut m, 602.0), vec![Action::WaitVolumes { dry: true }]);
        assert_eq!(done(&mut m, 603.0), vec![Action::Fsd { dry: true }]);
        assert!(matches!(
            m.state(),
            State::Fsd {
                kind: RunKind::Dry,
                ..
            }
        ));
        let v = m.view(604.0, Progress::default(), None).unwrap();
        assert!(v.dry && v.takeover);
        assert_eq!(acts(m.step(700.0, ups(false, 1500))), vec![]);
        assert_eq!(m.state(), &State::Idle);
        let v = m.view(705.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::PowerBack, true));
        assert_eq!(m.view(711.0, Progress::default(), None), None);
    }

    #[test]
    fn mains_back_before_fsd_cancels_and_restores() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 1500));
        m.step(5.0, ups(true, 100));
        assert!(matches!(m.state(), State::StoppingApps { .. }));
        assert_eq!(
            acts(m.step(20.0, ups(false, 1500))),
            vec![Action::AbortStep, Action::Restore]
        );
        assert!(matches!(m.state(), State::Restoring { .. }));
        // power back is shown for 10 s even though a restore runs
        let v = m.view(25.0, Progress::default(), None).unwrap();
        assert_eq!(v.stage, Stage::PowerBack);
        let v = m.view(31.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::Restoring, false));
        assert_eq!(done(&mut m, 90.0), vec![]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn timeouts_go_on_to_fsd() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        m.step(5.0, Input::Tick);
        assert_eq!(acts(m.step(184.0, Input::Tick)), vec![]);
        assert_eq!(
            acts(m.step(185.0, Input::Tick)),
            vec![Action::AbortStep, Action::Fsd { dry: false }]
        );

        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        m.step(5.0, Input::Tick);
        done(&mut m, 10.0);
        assert!(matches!(m.state(), State::WaitingVolumes { .. }));
        assert_eq!(
            acts(m.step(130.0, Input::Tick)),
            vec![Action::AbortStep, Action::Fsd { dry: false }]
        );
    }

    #[test]
    fn app_stop_test_restores_without_fsd() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(true, 1500));
        assert_eq!(m.allowed(Manual::AppStopTest), Err("not while on battery"));
        m.step(1.0, ups(false, 1500));
        assert_eq!(m.allowed(Manual::AppStopTest), Ok(()));
        assert_eq!(
            acts(m.step(2.0, Input::Manual(Manual::AppStopTest))),
            vec![Action::StopApps { dry: false }]
        );
        // the test does not take the panels over
        assert!(!m.view(3.0, Progress::default(), None).unwrap().takeover);
        assert_eq!(done(&mut m, 30.0), vec![Action::WaitVolumes { dry: false }]);
        assert_eq!(done(&mut m, 40.0), vec![Action::Restore]);
        assert_eq!(done(&mut m, 80.0), vec![]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn cancel_and_shutdown_now_rules() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(false, 1500));
        assert_eq!(m.allowed(Manual::Cancel), Err("nothing to cancel"));
        assert_eq!(
            m.allowed(Manual::ShutdownNow),
            Err("arm the shutdown first (power.mode: armed)")
        );
        m.set_settings(0.5, settings(Mode::Armed));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::ShutdownNow))),
            vec![Action::StopApps { dry: false }]
        );
        assert_eq!(
            m.allowed(Manual::ShutdownNow),
            Err("a run is already going")
        );
        // mains is on: a manual run is not cancelled by a mains reading
        assert_eq!(acts(m.step(2.0, ups(false, 1500))), vec![]);
        assert_eq!(
            acts(m.step(3.0, Input::Manual(Manual::Cancel))),
            vec![Action::AbortStep, Action::Restore]
        );
    }

    #[test]
    fn manual_dry_run_takes_over_and_ends_idle() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::DryRun))),
            vec![Action::StopApps { dry: true }]
        );
        assert!(m.view(1.0, Progress::default(), None).unwrap().takeover);
        done(&mut m, 2.0);
        assert_eq!(done(&mut m, 3.0), vec![Action::Fsd { dry: true }]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn mode_off_ignores_outages() {
        let mut m = Machine::new(settings(Mode::Off));
        assert_eq!(acts(m.step(0.0, ups(true, 10))), vec![]);
        assert_eq!(m.state(), &State::Idle);
        assert_eq!(m.view(100.0, Progress::default(), None), None);
    }

    #[test]
    fn second_outage_during_a_restore_starts_a_new_run() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(0.0, Input::PendingRestore)),
            vec![Action::Restore]
        );
        m.step(5.0, ups(true, 1500));
        assert!(matches!(m.state(), State::Restoring { .. }));
        assert_eq!(acts(m.step(6.0, ups(true, 100))), vec![]);
        assert_eq!(
            acts(m.step(10.0, ups(true, 100))),
            vec![Action::AbortStep, Action::StopApps { dry: false }]
        );
    }

    #[test]
    fn failed_restore_waits_for_the_button() {
        let mut s = settings(Mode::Armed);
        s.restore_auto = false;
        let mut m = Machine::new(s);
        m.step(0.0, ups(false, 1500));
        m.step(0.0, Input::PendingRestore);
        let a = m.step(
            50.0,
            Input::StepDone {
                ok: false,
                error: Some("scale plane/Deployment/web: forbidden".into()),
            },
        );
        assert_eq!(acts(a), vec![]);
        assert_eq!(
            m.state(),
            &State::RestoreFailed {
                error: "scale plane/Deployment/web: forbidden".into()
            }
        );
        assert_eq!(
            m.view(51.0, Progress::default(), None).unwrap().stage,
            Stage::RestoreFailed
        );
        assert_eq!(
            acts(m.step(60.0, Input::Manual(Manual::Restore))),
            vec![Action::Restore]
        );
    }

    #[test]
    fn outage_during_app_stop_test_escalates() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::AppStopTest))),
            vec![Action::StopApps { dry: false }]
        );
        assert_eq!(acts(m.step(2.0, ups(true, 100))), vec![]);
        assert_eq!(
            acts(m.step(7.0, Input::Tick)),
            vec![Action::AbortStep, Action::StopApps { dry: false }]
        );
        assert!(matches!(
            m.state(),
            State::StoppingApps {
                kind: RunKind::Real,
                trigger: Trigger::RuntimeLeft,
                ..
            }
        ));
    }

    #[test]
    fn outage_during_manual_dry_run_escalates_in_armed_mode() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::DryRun))),
            vec![Action::StopApps { dry: true }]
        );
        assert_eq!(acts(m.step(2.0, ups(true, 100))), vec![]);
        assert_eq!(
            acts(m.step(7.0, Input::Tick)),
            vec![Action::AbortStep, Action::StopApps { dry: false }]
        );
    }

    #[test]
    fn manual_shutdown_is_not_restarted_by_an_outage() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::ShutdownNow))),
            vec![Action::StopApps { dry: false }]
        );
        assert_eq!(acts(m.step(2.0, ups(true, 100))), vec![]);
        assert_eq!(acts(m.step(7.0, Input::Tick)), vec![]);
    }

    #[test]
    fn dry_mode_outage_during_app_stop_test_restores() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::AppStopTest))),
            vec![Action::StopApps { dry: false }]
        );
        assert_eq!(acts(m.step(2.0, ups(true, 100))), vec![]);
        assert_eq!(
            acts(m.step(7.0, Input::Tick)),
            vec![Action::AbortStep, Action::Restore]
        );
        assert!(matches!(m.state(), State::Restoring { .. }));
        // the restore finishes, then the trigger still holds: the dry run starts
        assert_eq!(done(&mut m, 30.0), vec![Action::StopApps { dry: true }]);
        assert!(matches!(
            m.state(),
            State::StoppingApps {
                kind: RunKind::Dry,
                trigger: Trigger::RuntimeLeft,
                ..
            }
        ));
    }

    #[test]
    fn dry_mode_outage_does_not_abort_a_restore() {
        let mut m = Machine::new(settings(Mode::Dry));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(0.0, Input::PendingRestore)),
            vec![Action::Restore]
        );
        assert_eq!(acts(m.step(5.0, ups(true, 100))), vec![]);
        assert!(matches!(m.state(), State::Restoring { .. }));
    }

    #[test]
    fn outage_during_app_stop_test_escalates_from_waiting_volumes() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::AppStopTest))),
            vec![Action::StopApps { dry: false }]
        );
        assert_eq!(done(&mut m, 10.0), vec![Action::WaitVolumes { dry: false }]);
        assert!(matches!(m.state(), State::WaitingVolumes { .. }));
        assert_eq!(acts(m.step(12.0, ups(true, 100))), vec![]);
        assert_eq!(
            acts(m.step(17.0, Input::Tick)),
            vec![Action::AbortStep, Action::StopApps { dry: false }]
        );
    }

    #[test]
    fn a_flicker_shorter_than_the_takeover_delay_never_fires() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        // 2 s on battery with only 100 s of runtime left: the runtime rule holds
        assert_eq!(acts(m.step(10.0, ups(true, 100))), vec![]);
        assert_eq!(acts(m.step(11.0, Input::Tick)), vec![]);
        assert_eq!(acts(m.step(12.0, ups(true, 100))), vec![]);
        assert_eq!(acts(m.step(12.5, ups(false, 1500))), vec![]);
        assert_eq!(m.state(), &State::Idle);
        // a real outage fires once the delay has passed
        assert_eq!(acts(m.step(20.0, ups(true, 100))), vec![]);
        assert_eq!(acts(m.step(24.9, Input::Tick)), vec![]);
        assert_eq!(
            acts(m.step(25.0, Input::Tick)),
            vec![Action::StopApps { dry: false }]
        );
    }

    #[test]
    fn leaving_armed_before_fsd_cancels_an_automatic_run() {
        for to in [Mode::Dry, Mode::Off] {
            // while stopping apps
            let mut m = Machine::new(settings(Mode::Armed));
            m.step(0.0, ups(true, 100));
            m.step(5.0, Input::Tick);
            assert!(matches!(m.state(), State::StoppingApps { .. }));
            assert_eq!(
                acts(m.set_settings(6.0, settings(to))),
                vec![Action::AbortStep, Action::Restore]
            );
            assert!(matches!(m.state(), State::Restoring { .. }));
            // while waiting for volumes
            let mut m = Machine::new(settings(Mode::Armed));
            m.step(0.0, ups(true, 100));
            m.step(5.0, Input::Tick);
            done(&mut m, 10.0);
            assert!(matches!(m.state(), State::WaitingVolumes { .. }));
            assert_eq!(
                acts(m.set_settings(11.0, settings(to))),
                vec![Action::AbortStep, Action::Restore]
            );
            assert!(matches!(m.state(), State::Restoring { .. }));
        }
        // in dry mode the trigger still holds: once the apps are back the dry run starts
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        m.step(5.0, Input::Tick);
        m.set_settings(6.0, settings(Mode::Dry));
        assert_eq!(done(&mut m, 30.0), vec![Action::StopApps { dry: true }]);
    }

    #[test]
    fn leaving_armed_keeps_a_manual_shutdown_and_anything_after_fsd() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        m.step(1.0, Input::Manual(Manual::ShutdownNow));
        assert_eq!(acts(m.set_settings(2.0, settings(Mode::Dry))), vec![]);
        assert!(matches!(
            m.state(),
            State::StoppingApps {
                kind: RunKind::Real,
                ..
            }
        ));
        // after FSD nothing stops it
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        m.step(5.0, Input::Tick);
        done(&mut m, 10.0);
        done(&mut m, 20.0);
        assert!(matches!(m.state(), State::Fsd { .. }));
        assert_eq!(acts(m.set_settings(21.0, settings(Mode::Off))), vec![]);
        assert!(matches!(m.state(), State::Fsd { .. }));
        // staying armed changes nothing
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 100));
        m.step(5.0, Input::Tick);
        assert_eq!(acts(m.set_settings(6.0, settings(Mode::Armed))), vec![]);
        assert!(matches!(m.state(), State::StoppingApps { .. }));
    }

    fn to_fsd(m: &mut Machine) {
        m.step(0.0, ups(true, 100));
        m.step(5.0, Input::Tick);
        done(m, 10.0);
        assert_eq!(done(m, 20.0), vec![Action::Fsd { dry: false }]);
    }

    fn fsd_failed(m: &mut Machine, now: f64) -> Vec<Action> {
        acts(m.step(
            now,
            Input::FsdFailed {
                error: "ERR ACCESS-DENIED".into(),
            },
        ))
    }

    #[test]
    fn a_failed_fsd_is_retried_while_on_battery() {
        let mut m = Machine::new(settings(Mode::Armed));
        to_fsd(&mut m);
        assert_eq!(fsd_failed(&mut m, 21.0), vec![]);
        assert!(matches!(m.state(), State::Fsd { .. }));
        assert_eq!(acts(m.step(50.0, Input::Tick)), vec![]);
        assert_eq!(
            acts(m.step(51.0, Input::Tick)),
            vec![Action::Fsd { dry: false }]
        );
        // only once per failure
        assert_eq!(acts(m.step(52.0, Input::Tick)), vec![]);
        // the retry went through: nothing more to do, no way back
        assert_eq!(acts(m.step(200.0, Input::Tick)), vec![]);
        assert_eq!(acts(m.step(210.0, ups(false, 1500))), vec![]);
        assert!(matches!(m.state(), State::Fsd { .. }));
    }

    #[test]
    fn mains_back_after_a_failed_fsd_leaves_a_way_back() {
        let mut m = Machine::new(settings(Mode::Armed));
        to_fsd(&mut m);
        fsd_failed(&mut m, 21.0);
        assert_eq!(m.allowed(Manual::Restore), Err("not while a run is going"));
        m.step(30.0, ups(false, 1500));
        assert_eq!(
            m.state(),
            &State::RestoreFailed {
                error: "FSD failed: ERR ACCESS-DENIED".into()
            }
        );
        assert_eq!(m.allowed(Manual::Restore), Ok(()));
        assert_eq!(
            acts(m.step(31.0, Input::Manual(Manual::Restore))),
            vec![Action::Restore]
        );
    }

    #[test]
    fn a_failed_fsd_on_mains_gives_up_at_once() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(false, 1500));
        m.step(1.0, Input::Manual(Manual::ShutdownNow));
        done(&mut m, 10.0);
        assert_eq!(done(&mut m, 20.0), vec![Action::Fsd { dry: false }]);
        assert_eq!(fsd_failed(&mut m, 21.0), vec![]);
        assert_eq!(
            m.state(),
            &State::RestoreFailed {
                error: "FSD failed: ERR ACCESS-DENIED".into()
            }
        );
    }

    fn restore_failed(m: &mut Machine, now: f64) {
        m.step(
            now,
            Input::StepDone {
                ok: false,
                error: Some("connection refused".into()),
            },
        );
        assert!(matches!(m.state(), State::RestoreFailed { .. }));
    }

    #[test]
    fn a_failed_restore_is_retried_while_auto_is_on_and_a_restore_file_exists() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.set_restore_pending(true);
        m.step(0.0, ups(false, 1500));
        m.step(0.0, Input::PendingRestore);
        restore_failed(&mut m, 50.0);
        assert_eq!(
            acts(m.step(50.0 + RESTORE_RETRY_SECS - 1.0, Input::Tick)),
            vec![]
        );
        assert_eq!(
            acts(m.step(50.0 + RESTORE_RETRY_SECS, Input::Tick)),
            vec![Action::Restore]
        );
        assert!(matches!(m.state(), State::Restoring { .. }));
        // fails again: the next try is another RESTORE_RETRY_SECS away
        restore_failed(&mut m, 400.0);
        assert_eq!(acts(m.step(401.0, Input::Tick)), vec![]);
        assert_eq!(
            acts(m.step(400.0 + RESTORE_RETRY_SECS, Input::Tick)),
            vec![Action::Restore]
        );
        assert_eq!(done(&mut m, 800.0), vec![]);
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn a_failed_restore_waits_without_auto_or_without_a_restore_file() {
        let mut s = settings(Mode::Armed);
        s.restore_auto = false;
        let mut m = Machine::new(s);
        m.set_restore_pending(true);
        m.step(0.0, Input::PendingRestore);
        restore_failed(&mut m, 50.0);
        assert_eq!(acts(m.step(10_000.0, Input::Tick)), vec![]);

        let mut m = Machine::new(settings(Mode::Armed));
        m.set_restore_pending(false);
        m.step(0.0, Input::PendingRestore);
        restore_failed(&mut m, 50.0);
        assert_eq!(acts(m.step(10_000.0, Input::Tick)), vec![]);
        // the file shows up again (e.g. read back after an error): retried
        m.set_restore_pending(true);
        assert_eq!(acts(m.step(10_001.0, Input::Tick)), vec![Action::Restore]);
    }

    #[test]
    fn mains_back_after_a_failed_fsd_restores_at_the_next_tick() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.set_restore_pending(true);
        to_fsd(&mut m);
        fsd_failed(&mut m, 21.0);
        m.step(30.0, ups(false, 1500));
        assert!(matches!(m.state(), State::RestoreFailed { .. }));
        assert_eq!(acts(m.step(31.0, Input::Tick)), vec![Action::Restore]);
    }

    #[test]
    fn restore_failed_shows_on_the_third_panel_only() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, Input::PendingRestore);
        restore_failed(&mut m, 50.0);
        let v = m.view(51.0, Progress::default(), None).unwrap();
        assert_eq!((v.stage, v.takeover), (Stage::RestoreFailed, false));
    }

    #[test]
    fn app_stop_test_is_refused_in_mode_off() {
        let mut m = Machine::new(settings(Mode::Off));
        m.step(0.0, ups(false, 1500));
        assert_eq!(
            m.allowed(Manual::AppStopTest),
            Err("power.mode is off; set it to Dry run or Armed first")
        );
        assert_eq!(
            acts(m.step(1.0, Input::Manual(Manual::AppStopTest))),
            vec![]
        );
        assert_eq!(m.state(), &State::Idle);
    }

    #[test]
    fn a_zero_takeover_delay_fires_on_the_first_reading() {
        let mut s = settings(Mode::Armed);
        s.takeover_delay_secs = 0;
        let mut m = Machine::new(s);
        assert_eq!(
            acts(m.step(0.0, ups(true, 100))),
            vec![Action::StopApps { dry: false }]
        );
    }

    #[test]
    fn new_outage_right_after_power_back_shows_on_battery() {
        let mut m = Machine::new(settings(Mode::Armed));
        m.step(0.0, ups(true, 1500));
        assert!(m.view(10.0, Progress::default(), None).unwrap().takeover);
        m.step(11.0, ups(false, 1500));
        assert_eq!(
            m.view(11.0, Progress::default(), None).unwrap().stage,
            Stage::PowerBack
        );
        m.step(12.0, ups(true, 1500));
        m.step(20.0, ups(true, 1500));
        let v = m.view(20.0, Progress::default(), None).unwrap();
        assert_eq!(v.stage, Stage::OnBattery);
    }
}
