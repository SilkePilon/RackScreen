//! The supervisor `rackscreen run` runs on its main thread: start the
//! monitor, wait for a signal or a request from the web UI, and restart the
//! monitor in-process on request (the web server lives on across that).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::Result;

use crate::config::Config;
use crate::hub::{Hub, SupervisorCmd};
use crate::run::{Monitor, RunOptions};

/// Why the wait ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Wake {
    /// SIGINT or SIGTERM.
    Signal,
    /// The render loop stopped on its own (window closed, renderer error).
    MonitorStopped,
    Cmd(SupervisorCmd),
    /// `due` has come.
    Due,
}

/// What the supervisor loop decided to do when it returned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Exit {
    /// Normal end: a signal, or in `--sim` the window was closed.
    Clean,
    /// The `web:` block changed: exit 0 so systemd starts us again.
    RestartProcess,
    /// The monitor died on the Pi: exit non-zero so systemd restarts us.
    MonitorDied,
}

/// Wait for a signal, a supervisor command, `due` or the stop flag of the
/// running monitor (`None` when it failed to start: then only signals and
/// commands).
async fn wait(
    stop: Option<&AtomicBool>,
    rx: &Receiver<SupervisorCmd>,
    due: Option<Instant>,
) -> Wake {
    let poll = async {
        loop {
            if stop.is_some_and(|s| s.load(Ordering::Relaxed)) {
                return Wake::MonitorStopped;
            }
            match rx.try_recv() {
                Ok(cmd) => return Wake::Cmd(cmd),
                Err(TryRecvError::Disconnected) => {
                    // the hub went away: nothing else can wake us but a signal
                    std::future::pending::<()>().await;
                }
                Err(TryRecvError::Empty) => {}
            }
            if due.is_some_and(|d| Instant::now() >= d) {
                return Wake::Due;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {
            tracing::info!("SIGINT, stopping");
            Wake::Signal
        }
        _ = crate::run::sigterm() => {
            tracing::info!("SIGTERM, stopping");
            Wake::Signal
        }
        w = poll => w,
    }
}

/// Run until a signal. `load` reads the config for each (re)start; the
/// first start uses `first` so a config that was already loaded (and
/// printed its warnings) is not parsed twice.
pub fn supervise(
    hub: Arc<Hub>,
    first: Config,
    opts: RunOptions,
    load: impl Fn() -> Result<Config>,
) -> Result<Exit> {
    let rx = hub.supervisor_mailbox();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut cfg = Some(first);
    loop {
        let config = match cfg.take() {
            Some(c) => Ok(c),
            None => load(),
        };
        let monitor =
            config.and_then(|c| Monitor::start_with_hub(&c, opts.clone(), Some(hub.clone())));
        let (mut monitor, stop) = match monitor {
            Ok(m) => {
                hub.set_monitor("running", None);
                let stop = m.stop_flag();
                (Some(m), Some(stop))
            }
            Err(e) => {
                let msg = format!("{e:#}");
                tracing::error!("monitor: {msg}");
                hub.set_monitor("error", Some(msg));
                (None, None)
            }
        };
        // Most edits change the running monitor; the rest leaves this loop.
        let wake = loop {
            let due = monitor.as_ref().and_then(Monitor::next_due);
            let wake = runtime.block_on(wait(stop.as_deref(), &rx, due));
            let changed = match (&mut monitor, &wake) {
                (Some(m), Wake::Cmd(SupervisorCmd::Apply)) => match load() {
                    Ok(c) if m.needs_restart(&c) => break wake,
                    c => c.and_then(|c| m.apply(&c)),
                },
                (Some(m), Wake::Cmd(SupervisorCmd::Hold { screen, role, secs })) => {
                    m.hold(*screen, role, *secs)
                }
                (Some(m), Wake::Cmd(SupervisorCmd::Stop)) => m.end_all(),
                (None, Wake::Cmd(SupervisorCmd::Stop)) => Ok(()),
                (Some(m), Wake::Due) => m.end_due_holds(),
                _ => break wake,
            };
            if let Err(e) = changed {
                tracing::warn!("cannot change the running monitor, restarting it: {e:#}");
                break Wake::Cmd(SupervisorCmd::RestartMonitor);
            }
        };
        // The monitor is dropped (and its threads joined) before anything else.
        drop(monitor);
        match wake {
            Wake::Signal => {
                hub.set_monitor("stopped", None);
                return Ok(Exit::Clean);
            }
            Wake::MonitorStopped => {
                if opts.sim {
                    tracing::info!("simulator window closed, exiting");
                    hub.set_monitor("stopped", None);
                    return Ok(Exit::Clean);
                }
                tracing::error!("the render loop stopped; exiting so the service restarts");
                hub.set_monitor("error", Some("the render loop stopped".into()));
                return Ok(Exit::MonitorDied);
            }
            // without a running monitor an edit may be what gets it going
            Wake::Cmd(
                SupervisorCmd::RestartMonitor
                | SupervisorCmd::Apply
                | SupervisorCmd::Hold { .. }
                | SupervisorCmd::Stop,
            )
            | Wake::Due => {
                tracing::info!("restarting the monitor");
                hub.set_monitor("starting", None);
            }
            Wake::Cmd(SupervisorCmd::RestartProcess) => {
                if opts.sim {
                    tracing::warn!(
                        "the web: block changed; restart `rackscreen run` by hand to apply it"
                    );
                    hub.set_monitor("starting", None);
                    continue;
                }
                tracing::info!("the web: block changed; exiting so the service restarts");
                hub.set_monitor("stopped", None);
                return Ok(Exit::RestartProcess);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[tokio::test]
    async fn wait_wakes_on_stop_flag_and_commands() {
        let (tx, rx) = mpsc::channel();
        let stop = AtomicBool::new(false);
        tx.send(SupervisorCmd::RestartMonitor).unwrap();
        assert_eq!(
            wait(Some(&stop), &rx, None).await,
            Wake::Cmd(SupervisorCmd::RestartMonitor)
        );
        stop.store(true, Ordering::Relaxed);
        assert_eq!(wait(Some(&stop), &rx, None).await, Wake::MonitorStopped);
        // without a monitor the stop flag is not consulted
        tx.send(SupervisorCmd::RestartProcess).unwrap();
        assert_eq!(
            wait(None, &rx, None).await,
            Wake::Cmd(SupervisorCmd::RestartProcess)
        );
        // a command goes before something that is due
        let past = Some(Instant::now());
        tx.send(SupervisorCmd::Apply).unwrap();
        assert_eq!(wait(None, &rx, past).await, Wake::Cmd(SupervisorCmd::Apply));
        assert_eq!(wait(None, &rx, past).await, Wake::Due);
    }
}
