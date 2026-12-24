//! A day of cpu, memory, temperature and power for the web UI's graphs: the
//! mean of every five minutes on the wall clock, kept in the state dir.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{ensure, Context, Result};
use rackscreen_core::history::RackSample;
use serde::{Deserialize, Serialize};

use crate::hub::Hub;

pub const STEP_SECS: i64 = 300;
pub const BUCKETS: usize = 288;
const SAVE_EVERY: Duration = Duration::from_secs(30 * 60);
const VERSION: u32 = 1;
/// A full file is about 40 KB.
const MAX_FILE: u64 = 512 * 1024;

/// The sum and count of one value within a bucket.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Sum(f64, u32);

impl Sum {
    fn add(&mut self, v: Option<f32>) {
        if let Some(v) = v.filter(|v| v.is_finite()) {
            self.0 += v as f64;
            self.1 += 1;
        }
    }

    /// The mean to a tenth.
    fn mean(self) -> Option<f64> {
        (self.1 > 0).then(|| (self.0 / self.1 as f64 * 10.0).round() / 10.0)
    }
}

/// Five minutes; `id` counts them since the epoch.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Bucket {
    id: i64,
    cpu: Sum,
    mem: Sum,
    temp: Sum,
    power: Sum,
}

/// What `GET /api/history` answers: `BUCKETS` values per list, oldest first,
/// `None` without data. The last bucket is the running one; it ends at
/// `end_unix`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct HistoryView {
    pub step_secs: i64,
    pub end_unix: i64,
    pub cpu: Vec<Option<f64>>,
    pub mem: Vec<Option<f64>>,
    pub temp: Vec<Option<f64>>,
    pub power: Vec<Option<f64>>,
}

/// The buckets, each at its `id` modulo the length, so an old one makes way
/// for the one a day later. A clock that jumps only leaves a gap: buckets
/// outside the day asked for are never shown.
#[derive(Clone, Debug, PartialEq)]
pub struct Ring(Vec<Option<Bucket>>);

impl Default for Ring {
    fn default() -> Self {
        Ring(vec![None; BUCKETS])
    }
}

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u32,
    step_secs: i64,
    buckets: Vec<Bucket>,
}

fn slot(id: i64) -> usize {
    id.rem_euclid(BUCKETS as i64) as usize
}

impl Ring {
    pub fn record(&mut self, unix: i64, s: &RackSample) {
        // nothing to add, and nothing to push an older bucket out for
        if [s.cpu_pct, s.mem_pct, s.temp_c, s.watts]
            .iter()
            .all(Option::is_none)
        {
            return;
        }
        let id = unix.div_euclid(STEP_SECS);
        let at = &mut self.0[slot(id)];
        if at.is_none_or(|b| b.id != id) {
            *at = None;
        }
        let b = at.get_or_insert(Bucket {
            id,
            ..Bucket::default()
        });
        b.cpu.add(s.cpu_pct);
        b.mem.add(s.mem_pct);
        b.temp.add(s.temp_c);
        b.power.add(s.watts);
    }

    /// The day up to `unix`.
    pub fn view(&self, unix: i64) -> HistoryView {
        let last = unix.div_euclid(STEP_SECS);
        let list = |of: fn(&Bucket) -> Sum| {
            (last - BUCKETS as i64 + 1..=last)
                .map(|id| {
                    self.0[slot(id)]
                        .filter(|b| b.id == id)
                        .and_then(|b| of(&b).mean())
                })
                .collect()
        };
        HistoryView {
            step_secs: STEP_SECS,
            end_unix: (last + 1) * STEP_SECS,
            cpu: list(|b| b.cpu),
            mem: list(|b| b.mem),
            temp: list(|b| b.temp),
            power: list(|b| b.power),
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        use rackscreen_sources::owned_fs::{create_dir_all_owned, write_new_owned};
        let bytes = serde_json::to_vec(&Saved {
            version: VERSION,
            step_secs: STEP_SECS,
            buckets: self.0.iter().flatten().copied().collect(),
        })?;
        // under sudo the state dir is the invoking user's
        let owner = crate::config::sudo_user().map(|u| (u.uid.as_raw(), u.gid.as_raw()));
        create_dir_all_owned(path.parent().context("no directory")?, owner)?;
        write_new_owned(path, &path.with_extension("tmp"), &bytes, 0o644, owner)
    }

    pub fn load(path: &Path) -> Result<Ring> {
        let len = std::fs::metadata(path)?.len();
        ensure!(len <= MAX_FILE, "{len} bytes is too large");
        let saved: Saved = serde_json::from_slice(&std::fs::read(path)?)?;
        ensure!(
            saved.version == VERSION && saved.step_secs == STEP_SECS,
            "version {} is not known",
            saved.version
        );
        let mut ring = Ring::default();
        for b in saved.buckets {
            ring.0[slot(b.id)] = Some(b);
        }
        Ok(ring)
    }
}

/// The ring the render loop feeds and the web server reads, and its file.
#[derive(Default)]
pub struct HistoryStore {
    ring: Mutex<Ring>,
    /// `None` keeps the history in memory only.
    path: Mutex<Option<PathBuf>>,
}

impl HistoryStore {
    pub fn record(&self, unix: i64, s: &RackSample) {
        self.ring.lock().unwrap().record(unix, s);
    }

    pub fn fill(&self, samples: &[(i64, RackSample)]) {
        let mut ring = self.ring.lock().unwrap();
        for (unix, s) in samples {
            ring.record(*unix, s);
        }
    }

    pub fn view(&self, unix: i64) -> HistoryView {
        self.ring.lock().unwrap().view(unix)
    }

    /// Continue with the file at `path` and save there from now on. A file
    /// that cannot be read is ignored, and replaced by the next save.
    pub fn keep_at(&self, path: PathBuf) {
        if path.exists() {
            match Ring::load(&path) {
                Ok(r) => *self.ring.lock().unwrap() = r,
                Err(e) => tracing::warn!("history: {} ignored: {e:#}", path.display()),
            }
        }
        *self.path.lock().unwrap() = Some(path);
    }

    pub fn save(&self) {
        // held while writing: two saves share a temp file
        let path = self.path.lock().unwrap();
        let Some(path) = path.as_deref() else {
            return;
        };
        let ring = self.ring.lock().unwrap().clone();
        if let Err(e) = ring.save(path) {
            tracing::warn!("history not saved: {e:#}");
        }
    }
}

/// The file under a state dir.
pub fn path_in(state: &Path) -> PathBuf {
    state.join("rackscreen").join("history.json")
}

/// Save every half hour, so a power cut costs no more than that.
pub fn save_regularly(hub: Arc<Hub>) {
    let spawned = std::thread::Builder::new()
        .name("history".into())
        .spawn(move || loop {
            std::thread::sleep(SAVE_EVERY);
            hub.history.save();
        });
    if let Err(e) = spawned {
        tracing::warn!("history is saved on a clean stop only: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: i64 = 1_798_000_200; // a multiple of 300

    fn cpu(v: f32) -> RackSample {
        RackSample {
            cpu_pct: Some(v),
            ..Default::default()
        }
    }

    #[test]
    fn a_sample_with_nothing_pushes_nothing_out() {
        let mut r = Ring::default();
        let day = STEP_SECS * BUCKETS as i64;
        let some = RackSample {
            cpu_pct: Some(5.0),
            ..RackSample::default()
        };
        r.record(day, &some);
        r.record(0, &RackSample::default());
        assert_eq!(r.view(day).cpu.last(), Some(&Some(5.0)));
    }

    #[test]
    fn a_bucket_is_the_mean_of_its_five_minutes() {
        let mut r = Ring::default();
        r.record(T, &cpu(10.0));
        r.record(T + 299, &cpu(21.5));
        r.record(T + 300, &cpu(50.0));
        r.record(T + 301, &cpu(f32::NAN));
        r.record(T + 302, &RackSample::default());
        let v = r.view(T + 310);
        assert_eq!((v.step_secs, v.end_unix), (300, T + 600));
        assert_eq!(v.cpu.len(), 288);
        assert_eq!(v.cpu[285..], [None, Some(15.8), Some(50.0)]);
        assert!(v.mem.len() == 288 && v.mem.iter().all(Option::is_none));
    }

    #[test]
    fn a_gap_stays_empty_and_a_day_later_the_old_ones_are_gone() {
        let mut r = Ring::default();
        r.record(T, &cpu(10.0));
        r.record(T + 900, &cpu(20.0));
        let v = r.view(T + 900);
        assert_eq!(v.cpu[284..], [Some(10.0), None, None, Some(20.0)]);
        // off for a day less one bucket: the first is just out of view
        let v = r.view(T + 86_400);
        assert_eq!(v.cpu.iter().flatten().count(), 1);
        assert_eq!(v.cpu[2], Some(20.0));
        r.record(T + 86_400, &cpu(30.0));
        assert_eq!(r.view(T + 86_400).cpu[287], Some(30.0));
    }

    #[test]
    fn a_clock_that_jumps_leaves_no_trace() {
        let mut r = Ring::default();
        // a Pi without a clock starts in 1970, or has a wrong future
        r.record(5, &cpu(99.0));
        r.record(T + 400 * 86_400, &cpu(99.0));
        r.record(T, &cpu(10.0));
        let v = r.view(T);
        assert_eq!(v.cpu.iter().flatten().collect::<Vec<_>>(), [&10.0]);
    }

    #[test]
    fn it_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = path_in(dir.path());
        let a = HistoryStore::default();
        a.keep_at(path.clone());
        a.record(T, &cpu(10.0));
        a.save();
        let b = HistoryStore::default();
        b.keep_at(path.clone());
        // the same five minutes go on
        b.record(T + 60, &cpu(20.0));
        assert_eq!(b.view(T).cpu[287], Some(15.0));
        b.save();
        assert_eq!(Ring::load(&path).unwrap(), *b.ring.lock().unwrap());
        assert_eq!(
            std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1
        );
    }

    #[test]
    fn a_broken_file_is_ignored_and_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = path_in(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        for text in [
            "",
            "{\"version\":1",
            "{\"version\":9,\"step_secs\":300,\"buckets\":[]}",
        ] {
            std::fs::write(&path, text).unwrap();
            let s = HistoryStore::default();
            s.keep_at(path.clone());
            assert!(s.view(T).cpu.iter().all(Option::is_none));
            s.record(T, &cpu(1.0));
            s.save();
            assert!(Ring::load(&path).is_ok());
        }
    }

    #[test]
    fn without_a_path_nothing_is_written() {
        let s = HistoryStore::default();
        s.fill(&rackscreen_sources::fake::rack_day(T));
        s.save();
        let v = s.view(T);
        let have = v.cpu.iter().flatten().count();
        assert!((270..288).contains(&have), "a day with a gap: {have}");
        assert!(v.cpu[287].is_some() && v.power[287].is_some());
        assert!(v.cpu.iter().flatten().all(|c| (0.0..=100.0).contains(c)));
    }
}
