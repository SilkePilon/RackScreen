# UI Redesign Step 1: Live Apply Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A config change shows on the panels at once, without a dark second; the API can change single settings, says where every loop stands, and can show a widget now and stop it.

**Architecture:** Core learns to change a running model: loops keep their picture (`ScreenState::set_entries`), widgets can be held over a loop (`Hold`), GIFs and entities can move in their lists, and a source's data can be forgotten. The app gets one description of everything that can change live (`LiveConfig`) and one set of running sources (`SourceSet`); `Monitor::apply` stops what is no longer wanted, hands the change to the render loop, waits for its answer, and starts what is new. The web server's `PUT`, YAML and new `PATCH` saves share one path that asks the supervisor for a live apply, a monitor restart or a process restart.

**Tech Stack:** Rust workspace (tokio, axum, serde), `serde_ignored` (new, web crate only), small text and mock changes in the current React UI.

**Spec:** `docs/superpowers/specs/2026-12-23-web-ui-redesign-design.md`, sections "`PATCH /api/config`", "Live apply", "Status" and "Show now and stop".

## Global Constraints

- Branch `ui-redesign`. The current web UI stays and keeps working: `PUT /api/config`, the YAML endpoints, `POST /api/control/role` and every existing status field stay as they are. `restart` in a save's answer is `none` for a live change, so the current UI says "Saved.".
- `process`: anything in `web`. `monitor`: number of screens, `spi`, `cs`, `dc`, `rst`, `rotate`, `hflip`, `hz`, `display.fps`, `display.spi_chunk`. `live`: everything else. `none`: nothing changed, or only `gif_search`.
- `PATCH`: an unknown path or a bad value answers 400 and changes nothing; several paths succeed or fail together; an `expect` that does not hold answers 409 with the current config. Secrets: `null` keeps, `""` clears, and no answer ever carries one.
- A hold lasts 3 to 300 s, 30 by default. It is refused during a show, at night and during a power takeover, with the reason. A show that starts ends every hold.
- When applying fails, the supervisor logs why and restarts the monitor.
- Safety rules stay on the server: `power.mode: armed` still needs a web password, on every way to save.
- No em dashes in texts a user reads.
- Commit messages: `feat:`/`refactor:`/`docs:`/`style:`, ending with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Every task ends with `cargo fmt --all` clean and clippy without warnings for the crates it touched. The whole CI set runs in Task 10.

## How to read and use this plan

Every task was written, compiled, linted and tested in a scratch clone of commit `8fa501a`, one commit per task. The blocks below are exactly those commits, each split into the tests and the code. The failures under "Expected" are the ones that came out when only the tests were in.

A block is a normal unified diff. To put one in without retyping it, define this once per shell, in the root of the repo:

```bash
plan_apply() { # plan_apply <task> tests|code
  awk -v want="<!-- patch $1 $2 -->" '$0==want{f=1;next} f&&/^~~~~diff$/{p=1;next} p&&/^~~~~$/{exit} p' \
    docs/superpowers/plans/2026-12-23-ui-redesign-1-live-apply.md | git apply --whitespace=nowarn -
}
```

Read each block before applying it: the reviewer will ask why it is right, not only whether it applies. When the branch has moved and a block no longer applies, make the same change by hand.

## File structure

| File | What it is for |
|---|---|
| `crates/core/src/screens.rs` | One screen's loop: changing its entries while it runs |
| `crates/core/src/shows/schedule.rs` | The show schedule: changing it, stopping a show, time left |
| `crates/core/src/hold.rs` | New. Timing of one held widget; pure |
| `crates/core/src/source_id.rs` | New. A name for every data source |
| `crates/core/src/model/holds.rs` | New. When the model holds a widget, and what ends it |
| `crates/core/src/model/live.rs` | New. Changing a running model: loops, moved GIFs and entities, forgotten sources |
| `crates/core/src/model/place.rs` | New. Where each loop stands, for the status |
| `crates/core/src/model.rs`, `scene_model.rs` | Fields and drawing for the above |
| `crates/app/src/live.rs` | New. `LiveConfig`: all that can change live, for start and apply; `apply_kind` |
| `crates/app/src/sources.rs` | New. Which sources a config wants (`Spec`), and the set that runs (`SourceSet`) |
| `crates/app/src/run.rs` | `Monitor`: start, `apply`, `hold` |
| `crates/app/src/runloop.rs` | The render loop takes a change over between two frames, and reports status |
| `crates/app/src/supervisor.rs` | Applies to the running monitor, or restarts it |
| `crates/app/src/hub.rs` | Messages and status types shared with the web server |
| `crates/app/src/worker.rs` | Brightness that can change |
| `crates/sources/src/*.rs` | Settings can be compared (`PartialEq`); one task per GIF |
| `crates/web/src/config_patch.rs` | New. `PATCH` on the config; pure |
| `crates/web/src/config_api.rs`, `status.rs`, `control.rs`, `lib.rs` | Saving and applying, `config_rev`, show now and stop, routes |
| `web/src/...`, `README.md` | Texts that said a save restarts the panels |

The order around an edit, which Tasks 4 to 7 build up:

1. `web` saves the file and sends `SupervisorCmd::Apply`.
2. The supervisor loads the file and calls `Monitor::apply`.
3. `SourceSet::stop_unwanted` stops the sources that are gone or changed and waits for them.
4. The render loop gets `Control::Apply`: it reads the event queue empty, forgets the stopped sources' data, and changes the model from the old `LiveConfig` to the new one.
5. It answers; only now `SourceSet::start_missing` starts the new sources.

Events of GIFs and Home Assistant entities carry a place in a list, which is why no source with the old numbering may talk after step 4, and none with the new numbering before it.

---

### Task 1: A loop that can change while it runs

**Files:**
- Modify: `crates/core/src/screens.rs` (code and tests)

**Interfaces:**
- Consumes: the existing `ScreenState`, `Entry { role, secs }`.
- Produces, on `ScreenState`:
  - `set_entries(&mut self, entries: Vec<Entry>, now: Secs)`
  - `renumber(&mut self, role: impl Fn(Role) -> Role)`
  - `entry(&self) -> Option<usize>` (`None` while a role that left the loop is still up)
  - `holds(&self, role: Role) -> bool`
  - `shift_dwell(&mut self, secs: Secs)`, `elapsed(&self, now: Secs) -> Secs`

**Rules:**
- The current role is still in the new list: stay on it, with the same time elapsed. With the role in the list twice, the entry nearest to the old place wins.
- It is gone: it stays up as `leaving` and gives way at once through the normal transition, also when nothing else in the loop can show.
- During a transition the new list waits in `pending` until the transition is over.

- [ ] **Step 0: Format the tree in its own commit**

Commit `8fa501a` is not `cargo fmt` clean (10 files), which would put unrelated lines in every later diff.

```bash
cargo fmt --all
git commit -qam "style: cargo fmt

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

- [ ] **Step 1: Write the failing tests** (`plan_apply 1 tests`)

<!-- patch 1 tests -->
~~~~diff
diff --git a/crates/core/src/screens.rs b/crates/core/src/screens.rs
index 0d0e08f..bf576a1 100644
--- a/crates/core/src/screens.rs
+++ b/crates/core/src/screens.rs
@@ -559,4 +559,115 @@ mod tests {
         let one = ScreenState::new(each(&[Role::Cpu], 10.0));
         assert_eq!(one.upcoming(0.0, all), None);
     }
+
+    #[test]
+    fn an_edited_loop_keeps_the_entry_that_shows() {
+        let mut s = ScreenState::new(each(&[Role::Cpu, Role::Mem, Role::Pods], 10.0));
+        s.jump_to(Role::Mem, 100.0);
+        // moved, with a neighbour gone and a longer dwell: same role, same time
+        let mut edited = each(&[Role::Iss, Role::Cpu, Role::Mem], 10.0);
+        edited[2].secs = 20.0;
+        s.set_entries(edited, 104.0);
+        assert_eq!((s.current(), s.entry()), (Role::Mem, Some(2)));
+        assert_eq!((s.elapsed(104.0), s.cycle_secs()), (4.0, 20.0));
+        assert!(!s.ready_to_transition(119.9));
+        assert!(s.ready_to_transition(120.0));
+        assert_eq!(s.next_entry(all), Some(0));
+        // a shorter dwell than what has run: due now
+        s.set_entries(each(&[Role::Iss, Role::Mem], 5.0), 108.0);
+        assert_eq!(s.entry(), Some(1));
+        assert!(s.ready_to_transition(108.0));
+    }
+
+    #[test]
+    fn a_role_twice_in_a_loop_keeps_the_nearest_place() {
+        let mut s = ScreenState::new(each(&[Role::Cpu, Role::Mem, Role::Cpu], 5.0));
+        s.tick(5.0, all);
+        s.tick(5.4, all);
+        s.tick(10.4, all);
+        s.tick(10.8, all);
+        assert_eq!((s.current(), s.entry()), (Role::Cpu, Some(2)));
+        s.set_entries(
+            each(&[Role::Cpu, Role::Mem, Role::Pods, Role::Cpu], 5.0),
+            11.0,
+        );
+        assert_eq!(s.entry(), Some(3));
+    }
+
+    #[test]
+    fn a_removed_entry_gives_way_to_the_one_after_it() {
+        let mut s = ScreenState::new(each(&[Role::Cpu, Role::Mem, Role::Pods], 10.0));
+        s.jump_to(Role::Mem, 100.0);
+        s.set_entries(each(&[Role::Cpu, Role::Pods], 10.0), 103.0);
+        // still up, but no longer a place in the loop
+        assert_eq!((s.current(), s.entry()), (Role::Mem, None));
+        assert!(s.holds(Role::Mem) && s.holds(Role::Pods));
+        assert!(s.ready_to_transition(103.0), "due at once");
+        assert_eq!(s.upcoming(103.0, all), Some((Role::Pods, 0.0)));
+        s.tick(103.0, all);
+        let tr = s.transition(103.1).unwrap();
+        assert_eq!((tr.from, tr.to), (Role::Mem, Role::Pods));
+        s.tick(103.4, all);
+        assert_eq!((s.current(), s.entry()), (Role::Pods, Some(1)));
+        assert!(!s.holds(Role::Mem));
+        assert_eq!(s.elapsed(103.4), 0.0, "a full dwell from here");
+    }
+
+    #[test]
+    fn a_static_screen_takes_a_new_loop() {
+        // another single role: one normal transition, then static again
+        let mut s = ScreenState::new(each(&[Role::Cpu], 10.0));
+        s.set_entries(each(&[Role::Mem], 10.0), 500.0);
+        s.tick(500.0, all);
+        assert_eq!(s.transition(500.0).unwrap().to, Role::Mem);
+        s.tick(500.5, all);
+        assert_eq!(s.current(), Role::Mem);
+        s.tick(900.0, all);
+        assert!(!s.transitioning());
+        // a second role: the first dwell starts now, not 400 s ago
+        s.set_entries(each(&[Role::Mem, Role::Cpu], 10.0), 900.0);
+        assert!(!s.ready_to_transition(909.9));
+        assert!(s.ready_to_transition(910.0));
+        // gone, and the only role left cannot show: it takes the screen anyway
+        let mut s = ScreenState::new(each(&[Role::Cpu], 10.0));
+        s.set_entries(each(&[Role::Sen], 10.0), 5.0);
+        s.tick(5.0, |r| r != Role::Sen);
+        assert_eq!(s.transition(5.0).unwrap().to, Role::Sen);
+    }
+
+    #[test]
+    fn an_edit_during_a_transition_waits_for_its_end() {
+        let mut s = ScreenState::new(each(&[Role::Cpu, Role::Mem], 5.0));
+        s.tick(5.0, all);
+        s.set_entries(each(&[Role::Mem, Role::Pods], 5.0), 5.1);
+        let tr = s.transition(5.2).unwrap();
+        assert_eq!((tr.from, tr.to), (Role::Cpu, Role::Mem), "undisturbed");
+        s.tick(5.4, all);
+        assert_eq!((s.current(), s.entry()), (Role::Mem, Some(0)));
+        assert_eq!(s.entries().len(), 2);
+        assert_eq!(s.next_entry(all), Some(1));
+        // a jump does not wait: it goes to the new loop at once
+        s.tick(10.4, all);
+        assert!(s.transitioning());
+        s.set_entries(each(&[Role::Cpu, Role::Iss], 5.0), 10.5);
+        assert!(s.jump_to(Role::Iss, 10.6));
+        assert_eq!((s.current(), s.entry()), (Role::Iss, Some(1)));
+        assert!(!s.transitioning());
+    }
+
+    #[test]
+    fn renumbered_roles_stay_the_same_entries() {
+        let mut s = ScreenState::new(each(&[Role::Gif(1), Role::Cpu], 5.0));
+        s.set_entries(each(&[Role::Cpu], 5.0), 1.0);
+        let down = |r| match r {
+            Role::Gif(i) => Role::Gif(i - 1),
+            r => r,
+        };
+        s.renumber(down);
+        assert_eq!(s.current(), Role::Gif(0), "the one still up too");
+        let mut s = ScreenState::new(each(&[Role::Gif(1), Role::Cpu], 5.0));
+        s.renumber(down);
+        s.set_entries(each(&[Role::Cpu, Role::Gif(0)], 5.0), 2.0);
+        assert_eq!((s.entry(), s.elapsed(2.0)), (Some(1), 2.0));
+    }
 }
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
```

Expected: it does not compile, among others with

```text
error[E0599]: no method named `set_entries` found for struct `screens::ScreenState`
```

- [ ] **Step 3: Write the code** (`plan_apply 1 code`)

<!-- patch 1 code -->
~~~~diff
diff --git a/crates/core/src/screens.rs b/crates/core/src/screens.rs
index bf576a1..eadb19e 100644
--- a/crates/core/src/screens.rs
+++ b/crates/core/src/screens.rs
@@ -44,6 +44,22 @@ pub struct ScreenState {
     transition_started: Option<Secs>,
     /// The running transition's style and length, or the next one's.
     spec: Spec,
+    /// A role taken out of the loop while the panel showed it: it stays up
+    /// until the next transition is over.
+    leaving: Option<Role>,
+    /// A loop set while a transition ran: taken over when that one is over.
+    pending: Option<Vec<Entry>>,
+}
+
+/// A loop as a screen runs it: never empty, every dwell at least the floor.
+fn floored(mut entries: Vec<Entry>) -> Vec<Entry> {
+    if entries.is_empty() {
+        entries.push(Entry::new(Role::Cpu, MIN_CYCLE_SECS));
+    }
+    for e in &mut entries {
+        e.secs = e.secs.max(MIN_CYCLE_SECS);
+    }
+    entries
 }
 
 impl ScreenState {
@@ -55,14 +71,7 @@ impl ScreenState {
     /// with equal dwells do not transition on the same frame. The offset is clamped to
     /// the first dwell, so no screen waits more than two dwells for its first change.
     pub fn new_with_offset(entries: Vec<Entry>, offset: Secs) -> ScreenState {
-        let mut entries = if entries.is_empty() {
-            vec![Entry::new(Role::Cpu, MIN_CYCLE_SECS)]
-        } else {
-            entries
-        };
-        for e in &mut entries {
-            e.secs = e.secs.max(MIN_CYCLE_SECS);
-        }
+        let entries = floored(entries);
         let first = entries[0].secs;
         ScreenState {
             entries,
@@ -71,6 +80,8 @@ impl ScreenState {
             since: offset.clamp(0.0, first),
             transition_started: None,
             spec: Spec::default(),
+            leaving: None,
+            pending: None,
         }
     }
 
@@ -78,20 +89,101 @@ impl ScreenState {
         &self.entries
     }
 
+    /// Swap in an edited loop without disturbing the panel: the entry that
+    /// shows stays, with the same time elapsed. If it is gone, its role stays
+    /// up until the change to the entry that took its place, which is due
+    /// now. During a transition the new loop waits for its end.
+    pub fn set_entries(&mut self, entries: Vec<Entry>, now: Secs) {
+        let entries = floored(entries);
+        if self.transition_started.is_some() {
+            self.pending = Some(entries);
+        } else if entries != self.entries {
+            self.adopt(entries, now);
+        }
+    }
+
+    fn adopt(&mut self, entries: Vec<Entry>, now: Secs) {
+        let was_static = self.entries.len() < 2;
+        let role = self.current();
+        // a role can be in a loop twice: take the place nearest the old one
+        let at = entries
+            .iter()
+            .enumerate()
+            .filter(|(_, e)| e.role == role)
+            .min_by_key(|(i, _)| i.abs_diff(self.current))
+            .map(|(i, _)| i);
+        match at {
+            Some(i) => {
+                self.current = i;
+                self.leaving = None;
+                self.entries = entries;
+                if was_static {
+                    // a static screen has no dwell: its first one starts now
+                    self.since = now;
+                }
+            }
+            None => {
+                // the entry now at the old place comes next
+                let n = entries.len();
+                self.current = (self.current % n + n - 1) % n;
+                self.leaving = Some(role);
+                self.entries = entries;
+                self.request_leave(now);
+            }
+        }
+    }
+
+    /// Rename the roles this screen holds (the config's GIF and entity lists
+    /// changed, and with them the numbers in `Role::Gif` and `Role::Ha`).
+    pub fn renumber(&mut self, role: impl Fn(Role) -> Role) {
+        for e in self
+            .entries
+            .iter_mut()
+            .chain(self.pending.iter_mut().flatten())
+        {
+            e.role = role(e.role);
+        }
+        self.leaving = self.leaving.map(role);
+    }
+
+    /// Place of the current entry in the loop; `None` while a role that was
+    /// taken out of the loop is still up.
+    pub fn entry(&self) -> Option<usize> {
+        self.leaving.is_none().then_some(self.current)
+    }
+
+    /// There is something to change to.
+    fn cycles(&self) -> bool {
+        self.entries.len() >= 2 || self.leaving.is_some()
+    }
+
+    /// `role` is in the loop (or the one waiting to replace it) or still up.
+    pub fn holds(&self, role: Role) -> bool {
+        self.leaving == Some(role)
+            || self
+                .entries
+                .iter()
+                .chain(self.pending.iter().flatten())
+                .any(|e| e.role == role)
+    }
+
     /// The current role; during a transition the outgoing one until the
     /// transition ends (the panel already shows the incoming one from t = 0.5).
     pub fn current(&self) -> Role {
-        self.entries[self.current].role
+        self.leaving.unwrap_or(self.entries[self.current].role)
     }
 
     /// The entry a transition starting now would go to: the first one after
     /// the current entry whose role `can_show`. `None` on a static screen or
-    /// when no other entry can show.
+    /// when no other entry can show. A role that left the loop always gives
+    /// way, to an entry that cannot show if need be.
     pub fn next_entry(&self, can_show: impl Fn(Role) -> bool) -> Option<usize> {
         let n = self.entries.len();
-        (1..n)
+        let left = self.leaving.is_some();
+        (1..n + usize::from(left))
             .map(|k| (self.current + k) % n)
             .find(|&i| can_show(self.entries[i].role))
+            .or_else(|| left.then_some((self.current + 1) % n))
     }
 
     /// The current role cannot show but another entry can, so the screen
@@ -117,6 +209,10 @@ impl ScreenState {
                 self.current = self.target;
                 self.since = now;
                 self.transition_started = None;
+                self.leaving = None;
+                if let Some(entries) = self.pending.take() {
+                    self.set_entries(entries, now);
+                }
             }
         }
     }
@@ -124,9 +220,7 @@ impl ScreenState {
     /// The dwell has elapsed and nothing is in the way, so this screen would
     /// transition now if it were allowed to.
     pub fn ready_to_transition(&self, now: Secs) -> bool {
-        self.entries.len() >= 2
-            && self.transition_started.is_none()
-            && now - self.since >= self.cycle_secs()
+        self.cycles() && self.transition_started.is_none() && now - self.since >= self.cycle_secs()
     }
 
     /// Begin the transition to entry `to` (from `next_entry`) in style
@@ -134,7 +228,7 @@ impl ScreenState {
     /// stays and its dwell restarts. Ignored for a static screen or one
     /// already transitioning.
     pub fn start_transition_to(&mut self, now: Secs, spec: Spec, to: Option<usize>) -> bool {
-        if self.entries.len() < 2 || self.transition_started.is_some() {
+        if !self.cycles() || self.transition_started.is_some() {
             return false;
         }
         match to.filter(|&i| i < self.entries.len()) {
@@ -159,7 +253,7 @@ impl ScreenState {
     /// Make the dwell run out `delay` seconds from `now`, so the screen
     /// transitions then (or takes the next free slot).
     pub fn make_due(&mut self, now: Secs, delay: Secs) {
-        if self.entries.len() >= 2 && self.transition_started.is_none() {
+        if self.cycles() && self.transition_started.is_none() {
             self.since = now + delay - self.cycle_secs();
         }
     }
@@ -177,9 +271,20 @@ impl ScreenState {
         self.since = self.since.max(now - self.cycle_secs() + MIN_CYCLE_SECS) + secs;
     }
 
+    /// Move the dwell by `secs`: later when positive (a held widget covered
+    /// the loop that long), earlier when negative (a show was cut short).
+    pub fn shift_dwell(&mut self, secs: Secs) {
+        self.since += secs;
+    }
+
+    /// Seconds the current entry has been up.
+    pub fn elapsed(&self, now: Secs) -> Secs {
+        (now - self.since).max(0.0)
+    }
+
     /// How far the current dwell has run, 0..=1; a static screen stays at 0.
     pub fn progress(&self, now: Secs) -> f64 {
-        if self.entries.len() < 2 {
+        if !self.cycles() {
             return 0.0;
         }
         ((now - self.since) / self.cycle_secs()).clamp(0.0, 1.0)
@@ -206,12 +311,17 @@ impl ScreenState {
     /// Show `role` now (it must be in the list) and start its dwell afresh;
     /// a running transition is dropped. Returns whether the role was found.
     pub fn jump_to(&mut self, role: Role, now: Secs) -> bool {
+        if let Some(entries) = self.pending.take() {
+            self.transition_started = None;
+            self.adopt(entries, now);
+        }
         let Some(i) = self.entries.iter().position(|e| e.role == role) else {
             return false;
         };
         self.current = i;
         self.since = now;
         self.transition_started = None;
+        self.leaving = None;
         true
     }
 
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
cargo clippy -p rackscreen-core --all-targets -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): change a loop while it runs

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 2: Change the show schedule and stop a show

**Files:**
- Modify: `crates/core/src/shows/schedule.rs` (code and tests)
- Modify: `crates/core/src/model.rs` (code and tests)

**Interfaces:**
- Consumes: `ScreenState::shift_dwell` (Task 1).
- Produces:
  - `ShowRun.stopped: Option<Secs>`, `ShowRun::stop(&mut self, now: Secs)`
  - `ShowScheduler::configure(&mut self, enabled: bool, every_mins: u32, list: Vec<&'static ShowDef>, now: Secs)`, `due(&self, now) -> bool`, `next_in(&self, now) -> Option<Secs>`, `stop(&mut self, now) -> Secs`
  - `Model::configure_shows(&mut self, enabled, every_mins, list, layout: Layout, order: Vec<usize>, now)`, `Model::stop_show(&mut self, now)`, `Model::next_show_in(&self, now) -> Option<Secs>`

**Rules:**
- A stopped show goes out in its own transition; one that is still coming in finishes that first.
- A running show pushed every loop's dwell back by its whole length, so stopping it early takes the rest off again.
- Switching the schedule on starts counting then. Changing the interval keeps the time already counted.

- [ ] **Step 1: Write the failing tests** (`plan_apply 2 tests`)

<!-- patch 2 tests -->
~~~~diff
diff --git a/crates/core/src/model.rs b/crates/core/src/model.rs
index 37f743c..91ee285 100644
--- a/crates/core/src/model.rs
+++ b/crates/core/src/model.rs
@@ -2617,6 +2617,39 @@ mod tests {
         assert!(m.request_show(freight()), "accepted again once it is over");
     }
 
+    #[test]
+    fn a_stopped_show_gives_the_time_back_to_the_loops() {
+        use crate::shows::schedule::Request;
+        let mut m = cycling_show_model();
+        assert_eq!(m.next_show_in(20.0), Some(100.0));
+        m.tick(0.0);
+        let left = |m: &Model, now: Secs| {
+            let s = m.screen(0).unwrap();
+            s.cycle_secs() - s.elapsed(now)
+        };
+        assert_eq!(left(&m, 0.0), 15.0);
+        assert!(m.request_show(Request::Id(crate::shows::by_id("freight").unwrap())));
+        m.tick(1.0);
+        assert!(m.show_run().is_some());
+        assert_eq!(m.next_show_in(1.0), None);
+        m.tick(3.0);
+        m.stop_show(3.0);
+        let end = 1.0 + m.show_run().unwrap().total();
+        assert!((end - 3.4).abs() < 1e-6, "out in 0.4 s, got {end}");
+        m.tick(end + 0.01);
+        assert!(m.show_run().is_none());
+        // the loops lost exactly the time the show took
+        let s = m.screen(0).unwrap();
+        assert!((s.elapsed(end) - 1.0).abs() < 1e-6, "{}", s.elapsed(end));
+        // a request that has not started yet is dropped too
+        assert!(m.request_show(Request::Random));
+        m.stop_show(4.0);
+        m.tick(5.0);
+        assert!(m.show_run().is_none());
+        m.set_night_day(false);
+        assert_eq!(m.next_show_in(5.0), None);
+    }
+
     #[test]
     fn random_transitions_vary_per_change_and_keep_the_length() {
         use crate::transition::{Kind, Spec, Style, Transitions};
diff --git a/crates/core/src/shows/schedule.rs b/crates/core/src/shows/schedule.rs
index 99e627a..d3525fa 100644
--- a/crates/core/src/shows/schedule.rs
+++ b/crates/core/src/shows/schedule.rs
@@ -271,6 +271,7 @@ mod tests {
             started,
             spec,
             panels,
+            stopped: None,
         }
     }
 
@@ -504,4 +505,68 @@ mod tests {
         );
         assert!(s.tick(end + 120.0, true, None, Spec::default(), 4, &mut r));
     }
+
+    #[test]
+    fn a_stopped_show_goes_out_in_its_own_transition() {
+        let mut r = run(&A, 10.0, Spec::default(), 4);
+        r.stop(12.0);
+        assert_eq!(r.phase(11.9), Some(ShowPhase::Playing));
+        assert_eq!(r.phase(12.0), Some(ShowPhase::Out));
+        assert!((r.total() - 2.4).abs() < 1e-6, "{}", r.total());
+        let (t, from_show) = mix(r.view(12.2, 0).unwrap());
+        assert!((t - 0.5).abs() < 1e-6 && from_show);
+        assert!(
+            (r.local_t(12.3) - 1.8).abs() < 1e-6,
+            "held where it stopped"
+        );
+        assert_eq!(r.phase(12.41), None);
+        // still going in: first in, then straight out
+        let mut r = run(&A, 10.0, Spec::default(), 4);
+        r.stop(10.1);
+        assert_eq!(r.phase(10.39), Some(ShowPhase::In));
+        assert_eq!(r.phase(10.41), Some(ShowPhase::Out));
+        // already going out: nothing changes
+        let mut r = run(&A, 10.0, Spec::default(), 4);
+        let total = r.total();
+        r.stop(15.3);
+        assert_eq!((r.stopped, r.total()), (None, total));
+    }
+
+    #[test]
+    fn a_changed_schedule_keeps_the_run_and_the_count() {
+        let mut s = ShowScheduler::new(true, 2, vec![&A]);
+        let mut r = rng(7);
+        assert_eq!(s.next_in(30.0), Some(90.0));
+        assert!(s.tick(120.0, true, None, Spec::default(), 4, &mut r));
+        assert_eq!(s.next_in(121.0), None, "one plays");
+        s.configure(true, 5, vec![&B], 121.0);
+        let end = 120.0 + s.current().unwrap().total();
+        assert_eq!(s.current().unwrap().def.id, "a", "plays on");
+        s.tick(end + 0.01, true, None, Spec::default(), 4, &mut r);
+        assert!((s.next_in(end + 60.0).unwrap() - 240.0).abs() < 1e-6);
+        // off, and on again much later: the count starts over
+        s.configure(false, 5, vec![&B], end + 60.0);
+        assert_eq!(s.next_in(end + 61.0), None);
+        s.configure(true, 5, vec![&B], 5000.0);
+        assert!(!s.due(5000.0));
+        assert_eq!(s.next_in(5000.0), Some(300.0));
+        // a shorter interval that is already over is due now
+        s.configure(true, 2, vec![&B], 5200.0);
+        assert!(s.due(5200.0));
+        assert_eq!(s.next_in(5200.0), Some(0.0));
+        s.configure(true, 2, vec![], 5200.0);
+        assert_eq!(s.next_in(5200.0), None, "nothing to play");
+    }
+
+    #[test]
+    fn stopping_says_what_it_saved() {
+        let mut s = ShowScheduler::new(true, 2, vec![&A]);
+        assert_eq!(s.stop(1.0), 0.0, "nothing plays");
+        let mut r = rng(7);
+        assert!(s.tick(120.0, true, None, Spec::default(), 4, &mut r));
+        let whole = s.current().unwrap().total();
+        let saved = s.stop(122.0);
+        assert!((s.current().unwrap().total() - (whole - saved)).abs() < 1e-9);
+        assert!((saved - (whole - 2.4)).abs() < 1e-6);
+    }
 }
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
```

Expected: it does not compile, among others with

```text
error[E0599]: no method named `next_in` found for struct `schedule::ShowScheduler`
```

- [ ] **Step 3: Write the code** (`plan_apply 2 code`)

<!-- patch 2 code -->
~~~~diff
diff --git a/crates/core/src/model.rs b/crates/core/src/model.rs
index 91ee285..1befdeb 100644
--- a/crates/core/src/model.rs
+++ b/crates/core/src/model.rs
@@ -1126,6 +1126,44 @@ impl Model {
         self.show_frame = None;
     }
 
+    /// Take over a changed show schedule, world layout and order while
+    /// running (`ShowScheduler::configure`).
+    pub fn configure_shows(
+        &mut self,
+        enabled: bool,
+        every_mins: u32,
+        list: Vec<&'static crate::shows::ShowDef>,
+        layout: Layout,
+        order: Vec<usize>,
+        now: Secs,
+    ) {
+        self.shows.configure(enabled, every_mins, list, now);
+        self.show_layout = layout;
+        self.show_order = order;
+        self.show_frame = None;
+    }
+
+    /// End the running show (or a request for one) now, in its own
+    /// transition. The loops, pushed back by the whole show when it started,
+    /// come forward by what it did not play.
+    pub fn stop_show(&mut self, now: Secs) {
+        self.show_request = None;
+        let saved = self.shows.stop(now);
+        for s in &mut self.screens {
+            s.shift_dwell(-saved);
+        }
+    }
+
+    /// Seconds until the next scheduled show. `None` without a schedule, at
+    /// night (the count starts over in the morning), with one screen and
+    /// while a show plays.
+    pub fn next_show_in(&self, now: Secs) -> Option<Secs> {
+        if !self.night_day || self.screens.len() < 2 {
+            return None;
+        }
+        self.shows.next_in(now)
+    }
+
     /// Fed by the run loop: true only while the night machine is in `Day`.
     /// On waking the schedule restarts, so the first show comes `every_mins`
     /// after the night rather than at once.
diff --git a/crates/core/src/shows/schedule.rs b/crates/core/src/shows/schedule.rs
index d3525fa..3bfaafd 100644
--- a/crates/core/src/shows/schedule.rs
+++ b/crates/core/src/shows/schedule.rs
@@ -37,6 +37,9 @@ pub struct ShowRun {
     /// The transition in and out, and its per-panel stagger.
     pub spec: Spec,
     pub panels: u32,
+    /// Seconds into the run at which it was told to stop: the transition out
+    /// starts there instead of after the whole show.
+    pub stopped: Option<Secs>,
 }
 
 impl ShowRun {
@@ -60,7 +63,17 @@ impl ShowRun {
     }
 
     fn out_start(&self) -> Secs {
-        self.play_start() + self.def.secs
+        let whole = self.play_start() + self.def.secs;
+        self.stopped.map_or(whole, |s| s.min(whole))
+    }
+
+    /// Go out now, in the show's own transition; while the panels are still
+    /// going in, as soon as they are done. Too late in the run it does nothing.
+    pub fn stop(&mut self, now: Secs) {
+        let at = self.elapsed(now).max(self.phase_secs());
+        if at < self.out_start() {
+            self.stopped = Some(at);
+        }
     }
 
     /// The whole sequence: the transitions in and out plus the show itself.
@@ -129,7 +142,9 @@ impl ShowRun {
     /// The show's local time at `now`: 0 until it starts playing, held on
     /// its last frame while it goes out.
     pub fn local_t(&self, now: Secs) -> f64 {
-        let last = (self.def.secs - 1.0 / super::FPS).max(0.0);
+        let last = (self.def.secs - 1.0 / super::FPS)
+            .min(self.out_start() - self.play_start())
+            .max(0.0);
         (now - self.started - self.play_start()).clamp(0.0, last)
     }
 }
@@ -162,6 +177,50 @@ impl ShowScheduler {
         }
     }
 
+    /// Take over a changed schedule. A running show plays on, and the time
+    /// since the last one still counts; a schedule that was off starts
+    /// counting now, so switching it on does not start a show at once.
+    pub fn configure(
+        &mut self,
+        enabled: bool,
+        every_mins: u32,
+        list: Vec<&'static ShowDef>,
+        now: Secs,
+    ) {
+        if enabled && !self.enabled {
+            self.last_end = now;
+        }
+        self.enabled = enabled;
+        self.every = every_mins as Secs * 60.0;
+        self.list = list;
+    }
+
+    fn scheduled(&self) -> bool {
+        self.enabled && !self.list.is_empty()
+    }
+
+    /// The schedule wants a show now.
+    pub fn due(&self, now: Secs) -> bool {
+        self.scheduled() && now - self.last_end >= self.every
+    }
+
+    /// Seconds until the next scheduled show; `None` while one plays or
+    /// without a schedule.
+    pub fn next_in(&self, now: Secs) -> Option<Secs> {
+        (self.scheduled() && self.current.is_none())
+            .then(|| (self.last_end + self.every - now).max(0.0))
+    }
+
+    /// Stop the running show (`ShowRun::stop`) and say by how many seconds
+    /// that shortens it.
+    pub fn stop(&mut self, now: Secs) -> Secs {
+        self.current.as_mut().map_or(0.0, |run| {
+            let before = run.total();
+            run.stop(now);
+            before - run.total()
+        })
+    }
+
     /// Clear a finished run, then start one when due (or `request` is set)
     /// and `allowed`, with transition `spec` over `panels` panels; returns
     /// true when one started. A request that is not allowed is dropped here
@@ -185,7 +244,7 @@ impl ShowScheduler {
         if !allowed {
             return false;
         }
-        let due = self.enabled && !self.list.is_empty() && now - self.last_end >= self.every;
+        let due = self.due(now);
         let def = match request {
             Some(Request::Id(d)) => d,
             Some(Request::Random) => self.pick(rng),
@@ -198,6 +257,7 @@ impl ShowScheduler {
             started: now,
             spec,
             panels: panels.max(1),
+            stopped: None,
         });
         true
     }
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
cargo clippy -p rackscreen-core --all-targets -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): change the show schedule live and stop a show

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 3: Hold a widget over a loop

**Files:**
- Create: `crates/core/src/hold.rs`, `crates/core/src/model/holds.rs`
- Modify: `crates/core/src/lib.rs`, `crates/core/src/model.rs`, `crates/core/src/scene_model.rs` (code and tests), `crates/core/src/screens.rs` (`busy_until`)

**Interfaces:**
- Consumes: `ScreenState::shift_dwell` (Task 1), `Model::stop_show` (Task 2).
- Produces:
  - `rackscreen_core::hold::{Hold, HoldView, HoldRefused, MIN_HOLD_SECS, MAX_HOLD_SECS, DEFAULT_HOLD_SECS}`; the constants are `u32` (3, 300, 30)
  - `HoldRefused::{Show, Night, Power, NoScreen}` with `message(self) -> &'static str`
  - `Hold { role, over: Option<Role>, covers_from: Secs, started: Secs, spec, .. }` with `left(&self, now) -> Secs`, `view(&self, now) -> Option<HoldView>`
  - `Model::hold(&mut self, screen: Option<usize>, role: Role, secs: Secs, now: Secs) -> Result<(), HoldRefused>`, `Model::end_holds(&mut self, now)`, `Model::hold_on(&self, screen: usize) -> Option<&Hold>`

**Rules:**
- A hold uses the transition the loops use, in and out. The loop under it stands still and goes on where it was.
- With `one_at_a_time` no hold starts while a loop changes, and no loop changes while a hold does: two changing panels on one SPI bus are too slow.
- A second hold takes over from the first and blends from it, not from the loop.
- A running loop change is never cut off by a hold that waits for it.
- The night drops holds. A show first ends them, then starts.

- [ ] **Step 1: Write the failing tests** (`plan_apply 3 tests`)

<!-- patch 3 tests -->
~~~~diff
diff --git a/crates/core/src/hold.rs b/crates/core/src/hold.rs
new file mode 100644
index 0000000..274b58f
--- /dev/null
+++ b/crates/core/src/hold.rs
@@ -0,0 +1,44 @@
+#[cfg(test)]
+mod tests {
+    use super::*;
+
+    #[test]
+    fn a_hold_goes_in_stays_and_goes_back() {
+        let h = Hold::new(Role::Cpu, 10.0, 30.0, Spec::default());
+        assert_eq!(h.view(9.9), Some(HoldView::Loop));
+        assert_eq!(h.left(9.0), 30.0, "it has not started");
+        let mix = |v: Option<HoldView>| match v {
+            Some(HoldView::Mix { t, back }) => ((t * 100.0).round() as i32, back),
+            v => panic!("not a mix: {v:?}"),
+        };
+        assert_eq!(mix(h.view(10.1)), (25, false));
+        assert_eq!(h.view(10.4), Some(HoldView::Held));
+        assert_eq!(h.left(20.0), 20.0);
+        assert_eq!(mix(h.view(40.0)), (0, true));
+        assert_eq!(mix(h.view(40.2)), (50, true));
+        assert_eq!(h.left(40.2), 0.0);
+        assert_eq!(h.view(40.4), None);
+        assert!((h.end() - 40.4).abs() < 1e-9);
+    }
+
+    #[test]
+    fn release_ends_it_early_but_never_mid_change() {
+        let mut h = Hold::new(Role::Cpu, 10.0, 30.0, Spec::default());
+        h.release(20.0);
+        assert!((h.end() - 20.4).abs() < 1e-9);
+        h.release(25.0);
+        assert!((h.end() - 20.4).abs() < 1e-9, "never later");
+        let mut h = Hold::new(Role::Cpu, 10.0, 30.0, Spec::default());
+        h.release(10.1);
+        assert_eq!(
+            h.view(10.3)
+                .map(|v| matches!(v, HoldView::Mix { back: false, .. })),
+            Some(true)
+        );
+        assert_eq!(
+            h.view(10.5)
+                .map(|v| matches!(v, HoldView::Mix { back: true, .. })),
+            Some(true)
+        );
+    }
+}
diff --git a/crates/core/src/lib.rs b/crates/core/src/lib.rs
index 64b58d5..5c9f336 100644
--- a/crates/core/src/lib.rs
+++ b/crates/core/src/lib.rs
@@ -7,6 +7,7 @@ pub mod format;
 pub mod gif;
 pub mod globe;
 pub mod history;
+pub mod hold;
 pub mod model;
 pub mod music;
 pub mod night;
diff --git a/crates/core/src/model/holds.rs b/crates/core/src/model/holds.rs
new file mode 100644
index 0000000..737d0f2
--- /dev/null
+++ b/crates/core/src/model/holds.rs
@@ -0,0 +1,167 @@
+#[cfg(test)]
+mod tests {
+    use super::super::*;
+    use crate::hold::{HoldRefused, HoldView};
+    use crate::shows::schedule::Request;
+
+    fn model(screens: usize) -> Model {
+        let mut m = Model::new(Thresholds::default());
+        m.set_screens(
+            vec![vec![Role::Cpu, Role::Mem]; screens],
+            vec![15.0; screens],
+        );
+        for s in &mut m.screens {
+            s.set_since(0.0);
+        }
+        m.set_one_at_a_time(true);
+        m
+    }
+
+    fn run(m: &mut Model, from: Secs, to: Secs) {
+        let mut now = from;
+        while now < to {
+            m.tick(now);
+            now += 0.05;
+        }
+        m.tick(to);
+    }
+
+    #[test]
+    fn the_loop_waits_under_a_hold_and_goes_on() {
+        let mut m = model(1);
+        run(&mut m, 0.0, 5.0);
+        m.hold(Some(0), Role::Weather, 30.0, 5.0).unwrap();
+        run(&mut m, 5.0, 30.0);
+        assert_eq!(m.hold_on(0).unwrap().view(30.0), Some(HoldView::Held));
+        assert!(!m.screen(0).unwrap().transitioning(), "15 s are long over");
+        run(&mut m, 30.0, 35.5);
+        assert!(m.hold_on(0).is_none());
+        let s = m.screen(0).unwrap();
+        assert_eq!(s.current(), Role::Cpu);
+        assert!((s.elapsed(35.5) - 5.1).abs() < 0.01, "{}", s.elapsed(35.5));
+    }
+
+    #[test]
+    fn holds_on_every_screen_start_one_after_the_other() {
+        let mut m = model(3);
+        m.tick(1.0);
+        m.hold(None, Role::Weather, 10.0, 1.0).unwrap();
+        for i in 0..3 {
+            let at = m.hold_on(i).unwrap().started;
+            assert!((at - (1.0 + i as Secs * 0.95)).abs() < 1e-6, "{i}: {at}");
+        }
+        let mut now = 1.0;
+        while now < 20.0 {
+            m.tick(now);
+            let changing = (0..3)
+                .filter(|&i| {
+                    matches!(
+                        m.hold_on(i).and_then(|h| h.view(now)),
+                        Some(HoldView::Mix { .. })
+                    ) || m.screen(i).unwrap().transitioning()
+                })
+                .count();
+            assert!(changing <= 1, "{changing} screens change at {now}");
+            now += 0.05;
+        }
+        assert!((0..3).all(|i| m.hold_on(i).is_none()));
+    }
+
+    #[test]
+    fn a_hold_waits_for_a_running_change() {
+        let mut m = model(2);
+        m.tick(0.0);
+        assert!(m.force_transition(Some(1), 1.0));
+        m.tick(1.0);
+        assert!(m.screen(1).unwrap().transitioning());
+        m.hold(Some(0), Role::Weather, 10.0, 1.1).unwrap();
+        assert!((m.hold_on(0).unwrap().started - 1.4).abs() < 1e-6);
+    }
+
+    #[test]
+    fn a_second_hold_takes_over_from_the_first() {
+        let mut m = model(1);
+        run(&mut m, 0.0, 5.0);
+        m.hold(Some(0), Role::Weather, 30.0, 5.0).unwrap();
+        run(&mut m, 5.0, 10.0);
+        m.hold(Some(0), Role::Moon, 10.0, 10.0).unwrap();
+        let h = m.hold_on(0).unwrap();
+        assert_eq!(
+            (h.role, h.over, h.covers_from),
+            (Role::Moon, Some(Role::Weather), 5.0)
+        );
+        run(&mut m, 10.0, 20.5);
+        assert!((m.screen(0).unwrap().elapsed(20.5) - 5.1).abs() < 0.01);
+    }
+
+    #[test]
+    fn a_jump_or_a_stop_ends_a_hold() {
+        let mut m = model(2);
+        m.tick(1.0);
+        m.hold(Some(0), Role::Weather, 30.0, 1.0).unwrap();
+        m.tick(3.0);
+        assert!(!m.force_transition(Some(0), 3.0), "the loop is covered");
+        assert!(m.jump_to(0, Role::Mem, 3.0));
+        assert!(m.hold_on(0).is_none());
+        m.hold(Some(0), Role::Weather, 30.0, 4.0).unwrap();
+        m.tick(6.0);
+        m.end_holds(6.0);
+        assert!(m.hold_on(0).is_some(), "goes out in its transition");
+        m.tick(6.41);
+        assert!(m.hold_on(0).is_none());
+    }
+
+    #[test]
+    fn a_show_ends_every_hold_before_it_starts() {
+        let mut m = model(2);
+        m.tick(1.0);
+        m.hold(None, Role::Weather, 60.0, 1.0).unwrap();
+        run(&mut m, 1.0, 5.0);
+        assert!(m.request_show(Request::Random));
+        let mut now = 5.0;
+        while m.show_run().is_none() {
+            m.tick(now);
+            now += 0.05;
+            assert!(now < 8.0, "the show never started");
+        }
+        assert!(m.hold_on(0).is_none() && m.hold_on(1).is_none());
+        assert_eq!(
+            m.hold(Some(0), Role::Weather, 30.0, now),
+            Err(HoldRefused::Show)
+        );
+    }
+
+    #[test]
+    fn refusals_say_why() {
+        let mut m = model(2);
+        m.tick(1.0);
+        assert_eq!(
+            m.hold(Some(2), Role::Cpu, 30.0, 1.0),
+            Err(HoldRefused::NoScreen)
+        );
+        m.hold(Some(0), Role::Weather, 60.0, 1.0).unwrap();
+        m.tick(3.0);
+        m.set_night_day(false);
+        assert_eq!(
+            m.hold(Some(0), Role::Cpu, 30.0, 3.0),
+            Err(HoldRefused::Night)
+        );
+        m.tick(3.5);
+        assert!(m.hold_on(0).is_none(), "the night ends holds");
+        m.set_night_day(true);
+        m.power = Some(crate::power::machine::PowerView {
+            stage: crate::power::machine::Stage::StoppingApps,
+            takeover: true,
+            dry: false,
+            ups: crate::power::UpsReading::default(),
+            next: None,
+            trigger: None,
+            progress: crate::power::machine::Progress::default(),
+            full_runtime_secs: None,
+        });
+        assert_eq!(
+            m.hold(Some(0), Role::Cpu, 30.0, 4.0),
+            Err(HoldRefused::Power)
+        );
+    }
+}
diff --git a/crates/core/src/scene_model.rs b/crates/core/src/scene_model.rs
index ba71fe5..372a999 100644
--- a/crates/core/src/scene_model.rs
+++ b/crates/core/src/scene_model.rs
@@ -570,6 +570,35 @@ mod tests {
         );
     }
 
+    #[test]
+    fn a_held_widget_covers_the_loop_and_blends_both_ways() {
+        let mut m = ready_model();
+        m.set_screens(vec![vec![Role::Cpu, Role::Mem]], vec![15.0]);
+        let mut ui = ScreenUi::new();
+        m.tick(0.0);
+        let icon = |m: &Model, ui: &mut ScreenUi, now: Secs| icon_of(&m.scene(0, now, ui));
+        let cpu = icon(&m, &mut ui, 0.0);
+        m.hold(Some(0), Role::Mem, 10.0, 1.0).unwrap();
+        // the default change fades out and in: CPU first, then memory
+        let out = m.scene(0, 1.1, &mut ui);
+        assert!(out.fade < 1.0);
+        assert_eq!(icon_of(&out), cpu);
+        assert_eq!(icon(&m, &mut ui, 1.3), Some("ms-memory_alt"));
+        m.tick(5.0);
+        let held = m.scene(0, 5.0, &mut ui);
+        assert_eq!((icon_of(&held), held.fade), (Some("ms-memory_alt"), 1.0));
+        // back to the loop
+        assert_eq!(icon(&m, &mut ui, 11.3), cpu);
+        m.tick(11.5);
+        assert!(m.hold_on(0).is_none());
+        assert_eq!(icon(&m, &mut ui, 11.5), cpu);
+        // asked for during a change of the loop: that one finishes first
+        assert!(m.force_transition(Some(0), 12.0));
+        m.tick(12.0);
+        m.hold(Some(0), Role::Cpu, 10.0, 12.1).unwrap();
+        assert!(m.scene(0, 12.15, &mut ui).fade < 1.0, "still fading");
+    }
+
     #[test]
     fn new_roles_show_no_data_and_out_of_range_screen_connects() {
         let mut m = ready_model();
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
```

Expected: it does not compile, among others with

```text
error[E0433]: cannot find type `HoldView` in this scope
error[E0433]: cannot find type `Hold` in this scope
```

- [ ] **Step 3: Write the code** (`plan_apply 3 code`)

<!-- patch 3 code -->
~~~~diff
diff --git a/crates/core/src/hold.rs b/crates/core/src/hold.rs
index 274b58f..d05f45b 100644
--- a/crates/core/src/hold.rs
+++ b/crates/core/src/hold.rs
@@ -1,3 +1,124 @@
+//! "Show now": a widget held on one screen over its loop for a while. Pure
+//! timing; the model decides when one starts and what is under it.
+
+use crate::anim::Secs;
+use crate::theme::Role;
+use crate::transition::Spec;
+
+pub const MIN_HOLD_SECS: u32 = 3;
+pub const MAX_HOLD_SECS: u32 = 300;
+pub const DEFAULT_HOLD_SECS: u32 = 30;
+
+/// Why a widget cannot be held right now.
+#[derive(Clone, Copy, Debug, PartialEq, Eq)]
+pub enum HoldRefused {
+    Show,
+    Night,
+    Power,
+    NoScreen,
+}
+
+impl HoldRefused {
+    /// For the person who asked.
+    pub fn message(self) -> &'static str {
+        match self {
+            HoldRefused::Show => "Wait for the show to finish first.",
+            HoldRefused::Night => "The panels are asleep: switch night mode off first.",
+            HoldRefused::Power => "The panels show the power outage until it is over.",
+            HoldRefused::NoScreen => "There is no such screen.",
+        }
+    }
+}
+
+/// What a screen with a hold shows.
+#[derive(Clone, Copy, Debug, PartialEq)]
+pub enum HoldView {
+    /// The loop: the hold waits for its turn.
+    Loop,
+    /// The change to the held widget at `t`, or back from it.
+    Mix {
+        t: f32,
+        back: bool,
+    },
+    Held,
+}
+
+#[derive(Clone, Copy, Debug, PartialEq)]
+pub struct Hold {
+    pub role: Role,
+    /// The widget this hold took over from, when the screen already had one.
+    pub over: Option<Role>,
+    /// Since when a hold covers the loop (an earlier one when it took over).
+    pub covers_from: Secs,
+    pub started: Secs,
+    /// When the change back starts.
+    until: Secs,
+    pub spec: Spec,
+}
+
+impl Hold {
+    /// Hold `role` from `start` for `secs`, the change to it included.
+    pub fn new(role: Role, start: Secs, secs: Secs, spec: Spec) -> Hold {
+        Hold {
+            role,
+            over: None,
+            covers_from: start,
+            started: start,
+            until: start + secs.max(spec.secs),
+            spec,
+        }
+    }
+
+    /// The same hold, taking over from `prev` on the same screen.
+    pub fn taking_over(mut self, prev: &Hold, now: Secs) -> Hold {
+        if now >= prev.started {
+            self.over = Some(prev.role);
+            self.covers_from = prev.covers_from;
+        }
+        self
+    }
+
+    /// When the loop has the screen back.
+    pub fn end(&self) -> Secs {
+        self.until + self.spec.secs
+    }
+
+    /// Seconds until the change back.
+    pub fn left(&self, now: Secs) -> Secs {
+        (self.until - now.max(self.started)).max(0.0)
+    }
+
+    /// `None` once it is over.
+    pub fn view(&self, now: Secs) -> Option<HoldView> {
+        // a hair of slack, so `start + secs` lands in the next part
+        let now = now + 1e-9;
+        let t = |from: Secs| ((now - from) / self.spec.secs) as f32;
+        Some(if now < self.started {
+            HoldView::Loop
+        } else if t(self.started) < 1.0 {
+            HoldView::Mix {
+                t: t(self.started),
+                back: false,
+            }
+        } else if now < self.until {
+            HoldView::Held
+        } else if t(self.until) < 1.0 {
+            HoldView::Mix {
+                t: t(self.until),
+                back: true,
+            }
+        } else {
+            return None;
+        })
+    }
+
+    /// Change back at `at`, or right after the change to the widget when
+    /// that still runs then. Never later than planned.
+    pub fn release(&mut self, at: Secs) {
+        self.until = self.until.min(at.max(self.started + self.spec.secs));
+    }
+}
+
 #[cfg(test)]
 mod tests {
     use super::*;
diff --git a/crates/core/src/model.rs b/crates/core/src/model.rs
index 1befdeb..222cb1f 100644
--- a/crates/core/src/model.rs
+++ b/crates/core/src/model.rs
@@ -7,6 +7,7 @@ use crate::event::{
     NodeLoad, Robustness, Torrent,
 };
 use crate::history::{History, Hourly};
+use crate::hold::Hold;
 use crate::screens::{Entry, ScreenState};
 use crate::shows::schedule::{Request, ShowRun, ShowScheduler};
 use crate::shows::world::{Layout, WorldFrame};
@@ -14,6 +15,8 @@ use crate::theme::Role;
 use crate::transition::{Spec, Transitions};
 use std::sync::Arc;
 
+mod holds;
+
 /// Dwell per role on a cycling screen when the caller gives none.
 pub const DEFAULT_CYCLE_SECS: Secs = 15.0;
 /// Seed the transition picker starts from; `set_rng_seed` replaces it per boot.
@@ -476,6 +479,8 @@ pub struct Model {
     night_override: Option<bool>,
     /// One entry per physical screen, top to bottom.
     screens: Vec<ScreenState>,
+    /// The widget held over each screen's loop.
+    holds: Vec<Option<Hold>>,
     /// Only one screen may transition at a time, in random order: simultaneous
     /// transitions on the Pi make four displays fight over one SPI bus.
     one_at_a_time: bool,
@@ -601,6 +606,7 @@ impl Model {
                 .into_iter()
                 .map(|r| ScreenState::new(vec![Entry::new(r, DEFAULT_CYCLE_SECS)]))
                 .collect(),
+            holds: vec![None; 4],
             one_at_a_time: false,
             transition_free_at: 0.0,
             transitions: Transitions::default(),
@@ -665,6 +671,9 @@ impl Model {
             return false;
         }
         let could_show = |r: Role| r == Role::Sen || self.role_available(r);
+        if self.holds.iter().flatten().any(|h| h.role == Role::Sen) {
+            return true;
+        }
         self.screens.iter().any(|s| {
             s.current() == Role::Sen
                 || matches!(s.upcoming(now, could_show),
@@ -1010,6 +1019,7 @@ impl Model {
                 DEFAULT_CYCLE_SECS,
             )]));
         }
+        self.holds = vec![None; self.screens.len()];
     }
 
     /// Whether `role` has something to show right now. A screen skips an entry
@@ -1038,11 +1048,13 @@ impl Model {
     }
 
     /// Show `role` on `screen` now; false when the screen or the role (in
-    /// that screen's list) does not exist. Ignored while a show plays.
+    /// that screen's list) does not exist. Ignored while a show plays. A
+    /// widget held on the screen makes way.
     pub fn jump_to(&mut self, screen: usize, role: Role, now: Secs) -> bool {
         if self.shows.current().is_some() {
             return false;
         }
+        self.drop_hold(screen, now);
         self.screens
             .get_mut(screen)
             .is_some_and(|s| s.jump_to(role, now))
@@ -1078,15 +1090,27 @@ impl Model {
         self.transitions.for_screen(r)
     }
 
+    /// Between two screens that change one after the other: a slot each
+    /// when transitions are serialised, else a quick ripple.
+    fn stagger_secs(&self) -> Secs {
+        let secs = self.transitions.screens.secs;
+        if self.one_at_a_time {
+            secs + crate::screens::TRANSITION_GAP_SECS + 0.05
+        } else {
+            secs * crate::transition::STAGGER
+        }
+    }
+
     /// Make `screen` (or every cycling screen, one after the other from the
     /// left) change to its next role now, in the configured style: the web
     /// UI's "try it". Refused while a show runs; a screen with one role has
-    /// nothing to change to.
+    /// nothing to change to, and one with a held widget keeps it.
     pub fn force_transition(&mut self, screen: Option<usize>, now: Secs) -> bool {
         if self.shows.current().is_some() {
             return false;
         }
         match screen {
+            Some(i) if self.hold_on(i).is_some() => false,
             Some(i) => match self.screens.get_mut(i) {
                 Some(s) if s.entries().len() >= 2 => {
                     s.make_due(now, 0.0);
@@ -1095,15 +1119,12 @@ impl Model {
                 _ => false,
             },
             None => {
-                let secs = self.transitions.screens.secs;
-                // serialised: one slot each, in order; else a quick ripple
-                let step = if self.one_at_a_time {
-                    secs + crate::screens::TRANSITION_GAP_SECS + 0.05
-                } else {
-                    secs * crate::transition::STAGGER
-                };
+                let step = self.stagger_secs();
                 let mut any = false;
                 for i in 0..self.screens.len() {
+                    if self.holds[i].is_some() {
+                        continue;
+                    }
                     let pos = self.show_position(i);
                     let s = &mut self.screens[i];
                     if s.entries().len() >= 2 {
@@ -1171,6 +1192,9 @@ impl Model {
         if day && !self.night_day {
             self.show_wake = true;
         }
+        if !day && self.night_day {
+            self.end_holds(self.now);
+        }
         self.night_day = day;
         if !day {
             self.show_request = None;
@@ -1223,8 +1247,13 @@ impl Model {
         if self.screens.len() < 2 {
             self.show_request = None;
         }
+        // a show takes the screens from the holds: they go out first
+        if self.night_day && (self.show_request.is_some() || self.shows.due(now)) {
+            self.end_holds(now);
+        }
         let allowed = self.night_day
             && self.screens.len() >= 2
+            && self.holds.iter().all(Option::is_none)
             && !self.screens.iter().any(|s| s.transitioning());
         let request = if allowed {
             self.show_request.take()
@@ -1264,13 +1293,15 @@ impl Model {
     pub fn tick(&mut self, now: Secs) {
         self.now = now;
         self.roll_deploy_day();
+        self.tick_holds(now);
         // Role cycling pauses while a show runs (the dwells cover it anyway).
         let show_on = self.shows.current().is_some_and(|r| r.phase(now).is_some());
         let mut waiting: Vec<usize> = Vec::new();
         for i in 0..self.screens.len() {
             // Finish a running transition; starting one is decided below.
             self.screens[i].advance(now);
-            if show_on {
+            // a hold stops the loop under it
+            if show_on || self.holds[i].is_some() {
                 continue;
             }
             // A role that can no longer show gives way at once.
@@ -1297,6 +1328,7 @@ impl Model {
     fn start_one_transition(&mut self, now: Secs, waiting: &[usize]) {
         if waiting.is_empty()
             || now < self.transition_free_at
+            || self.hold_changing(now)
             || self.screens.iter().any(|s| s.transitioning())
         {
             return;
diff --git a/crates/core/src/model/holds.rs b/crates/core/src/model/holds.rs
index 737d0f2..bac31e0 100644
--- a/crates/core/src/model/holds.rs
+++ b/crates/core/src/model/holds.rs
@@ -1,3 +1,111 @@
+//! Held widgets ("show now") over the loops.
+
+use super::Model;
+use crate::anim::Secs;
+use crate::hold::{Hold, HoldRefused, HoldView};
+use crate::theme::Role;
+
+impl Model {
+    /// The hold on `screen`, if any (also one that is still going out).
+    pub fn hold_on(&self, screen: usize) -> Option<&Hold> {
+        self.holds.get(screen)?.as_ref()
+    }
+
+    /// Hold `role` on `screen` (or on every one, from the left) for `secs`,
+    /// in the transition the loops use. The loop under it waits and goes on
+    /// where it was.
+    pub fn hold(
+        &mut self,
+        screen: Option<usize>,
+        role: Role,
+        secs: Secs,
+        now: Secs,
+    ) -> Result<(), HoldRefused> {
+        if self.power_takeover() {
+            return Err(HoldRefused::Power);
+        }
+        if !self.night_day {
+            return Err(HoldRefused::Night);
+        }
+        if self.shows.current().is_some() || self.show_request.is_some() {
+            return Err(HoldRefused::Show);
+        }
+        let screens: Vec<usize> = match screen {
+            Some(i) if i >= self.screens.len() => return Err(HoldRefused::NoScreen),
+            Some(i) => vec![i],
+            None => (0..self.screens.len()).collect(),
+        };
+        // a running change is not cut off: with serialised transitions any
+        // screen's, else only the screen's own
+        let busy = |m: &Model, i: usize| m.screens[i].busy_until().unwrap_or(now);
+        let all_busy = (0..self.screens.len()).fold(now, |t, i| t.max(busy(self, i)));
+        let step = self.stagger_secs();
+        for &i in &screens {
+            let free = if self.one_at_a_time {
+                all_busy
+            } else {
+                busy(self, i).max(now)
+            };
+            let turn = if screens.len() > 1 {
+                self.show_position(i) as Secs * step
+            } else {
+                0.0
+            };
+            let spec = self.next_screen_spec();
+            let mut hold = Hold::new(role, free + turn, secs, spec);
+            if let Some(prev) = &self.holds[i] {
+                hold = hold.taking_over(prev, now);
+            }
+            self.holds[i] = Some(hold);
+        }
+        Ok(())
+    }
+
+    /// End every hold, one screen after the other. One that has not started
+    /// is dropped.
+    pub fn end_holds(&mut self, now: Secs) {
+        let step = self.stagger_secs();
+        for i in 0..self.holds.len() {
+            let at = now + self.show_position(i) as Secs * step;
+            match &mut self.holds[i] {
+                Some(h) if now < h.started && h.over.is_none() => self.holds[i] = None,
+                Some(h) => h.release(at),
+                None => {}
+            }
+        }
+    }
+
+    /// Take the hold off `screen`; its loop goes on where it was.
+    pub(super) fn drop_hold(&mut self, screen: usize, now: Secs) {
+        if let Some(h) = self.holds.get_mut(screen).and_then(Option::take) {
+            self.screens[screen].shift_dwell((now - h.covers_from).max(0.0));
+        }
+    }
+
+    /// Drop the holds that are over.
+    pub(super) fn tick_holds(&mut self, now: Secs) {
+        for i in 0..self.holds.len() {
+            if let Some(end) = self.holds[i]
+                .as_ref()
+                .filter(|h| h.view(now).is_none())
+                .map(Hold::end)
+            {
+                self.drop_hold(i, end);
+            }
+        }
+    }
+
+    /// A screen changes to or from its held widget now or in a moment, so
+    /// with serialised transitions no loop may take the slot.
+    pub(super) fn hold_changing(&self, now: Secs) -> bool {
+        let soon = self.transitions.screens.secs + crate::screens::TRANSITION_GAP_SECS;
+        self.holds
+            .iter()
+            .flatten()
+            .any(|h| h.view(now) != Some(HoldView::Held) || h.left(now) < soon)
+    }
+}
+
 #[cfg(test)]
 mod tests {
     use super::super::*;
diff --git a/crates/core/src/scene_model.rs b/crates/core/src/scene_model.rs
index 372a999..177831a 100644
--- a/crates/core/src/scene_model.rs
+++ b/crates/core/src/scene_model.rs
@@ -2,6 +2,7 @@
 
 use crate::anim::Secs;
 use crate::gif::GifState;
+use crate::hold::HoldView;
 use crate::p2::screen::compose;
 use crate::p2::status::{connecting_scene, no_data_screen, NoData};
 use crate::p2::ui::ScreenUi;
@@ -142,6 +143,35 @@ impl crate::model::Model {
                 };
             }
         }
+        let held = self
+            .hold_on(screen)
+            .and_then(|h| Some((h, h.view(now)?)))
+            // waiting for its turn over the bare loop: the loop shows, a
+            // running change included
+            .filter(|(h, v)| *v != HoldView::Loop || h.over.is_some());
+        if let Some((hold, view)) = held {
+            // what was up when the hold came: the loop, or the hold before it
+            let before = hold.over.unwrap_or(role);
+            let (from, to, t) = match view {
+                HoldView::Loop => (before, before, None),
+                HoldView::Held => (hold.role, hold.role, None),
+                HoldView::Mix { t, back: false } => (before, hold.role, Some(t)),
+                HoldView::Mix { t, back: true } => (hold.role, role, Some(t)),
+            };
+            let Some(t) = t else {
+                ui.end_transition();
+                return self.scene_for_role(to, now, ui).into();
+            };
+            let mut out = ui.take_outgoing(from);
+            let frame = blend(
+                hold.spec.kind,
+                t,
+                || self.scene_for_role(from, now, &mut out),
+                || self.scene_for_role(to, now, ui),
+            );
+            ui.put_outgoing(out);
+            return frame;
+        }
         if let Some(tr) = state.transition(now) {
             // both halves are live: the old role keeps animating in its own
             // widget state while the new one starts fresh
diff --git a/crates/core/src/screens.rs b/crates/core/src/screens.rs
index eadb19e..ec45530 100644
--- a/crates/core/src/screens.rs
+++ b/crates/core/src/screens.rs
@@ -330,6 +330,11 @@ impl ScreenState {
         self.transition_started
     }
 
+    /// When the running transition is over, if one is running.
+    pub fn busy_until(&self) -> Option<Secs> {
+        self.transition_started.map(|t| t + self.spec.secs)
+    }
+
     pub fn transitioning(&self) -> bool {
         self.transition_started.is_some()
     }
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
cargo clippy -p rackscreen-core --all-targets -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): hold any widget over a loop

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 4: Change a running model

**Files:**
- Create: `crates/core/src/source_id.rs`, `crates/core/src/model/live.rs`
- Modify: `crates/core/src/lib.rs`, `crates/core/src/model.rs`

**Interfaces:**
- Consumes: `ScreenState::{set_entries, renumber, holds}` (Task 1), `Model.holds` (Task 3).
- Produces:
  - `rackscreen_core::source_id::SourceId`: `Pods, Nodes, Prometheus, ArgoCd, QBittorrent, Arr, Electricity, PortWatch, AiModels, Jellyfin, Bambu, HomeAssistant, Spotify, Astro, Weather, Rain, Iss, Github, Sen, Gif(u16)`; `Copy + Eq + Hash`
  - `rackscreen_core::model::Moves` with `between<T: PartialEq>(old: &[T], new: &[T]) -> Moves` and `at(&self, i: u16) -> u16`
  - `Model::set_thresholds(&mut self, t: Thresholds)`, `update_screen_entries(&mut self, entries: Vec<Vec<Entry>>, now: Secs)`, `renumber(&mut self, gifs: &Moves, ha: &Moves, slots: Vec<HaSlot>)`, `on_screen(&self, role: Role) -> bool`, `forget(&mut self, sources: &[SourceId])`

**Rules:**
- `Role::Gif(i)` and `Role::Ha(i)` are places in config lists. `renumber` moves the decoded GIFs and the entity values to their new places before anything reads them, so reordering the list downloads nothing.
- A GIF that no screen shows any more gives its memory back, but only after the panel has faded away from it (`sweep_gifs`).
- `forget` brings a source's part of the model back to how a fresh model has it.

- [ ] **Step 1: Write the failing tests** (`plan_apply 4 tests`)

<!-- patch 4 tests -->
~~~~diff
diff --git a/crates/core/src/lib.rs b/crates/core/src/lib.rs
index 5c9f336..623a42e 100644
--- a/crates/core/src/lib.rs
+++ b/crates/core/src/lib.rs
@@ -20,6 +20,7 @@ pub mod scene_rain;
 pub mod screens;
 pub mod shows;
 pub mod sky;
+pub mod source_id;
 pub mod theme;
 pub mod tiles;
 pub mod transition;
diff --git a/crates/core/src/model/live.rs b/crates/core/src/model/live.rs
new file mode 100644
index 0000000..e5528e1
--- /dev/null
+++ b/crates/core/src/model/live.rs
@@ -0,0 +1,191 @@
+#[cfg(test)]
+mod tests {
+    use super::*;
+    use crate::gif::{GifFrames, GifRef, FRAME_BYTES};
+
+    fn gif(index: u16) -> Event {
+        let frames = GifFrames::new(vec![(vec![index as u8; FRAME_BYTES], 50)]).unwrap();
+        Event::Gif {
+            index,
+            frames: GifRef(Arc::new(frames)),
+        }
+    }
+
+    fn ready(m: &Model, i: u16) -> bool {
+        matches!(m.gif(i), GifState::Ready(_))
+    }
+
+    fn loops(roles: &[Role]) -> Vec<Vec<Entry>> {
+        vec![roles.iter().map(|&r| Entry::new(r, 10.0)).collect()]
+    }
+
+    #[test]
+    fn moves_follow_equal_entries() {
+        let m = Moves::between(&["a", "b", "c"], &["b", "c", "d"]);
+        assert_eq!([m.at(0), m.at(1), m.at(2)], [3, 0, 1], "a is past the end");
+        assert_eq!(m.at(3), 4, "a left-over of an earlier edit");
+        // twins: each its own place, the same one when it can
+        let m = Moves::between(&["x", "x"], &["x", "x"]);
+        assert_eq!([m.at(0), m.at(1)], [0, 1]);
+        let m = Moves::between(&["x", "x"], &["y", "x"]);
+        assert_eq!([m.at(0), m.at(1)], [2, 1]);
+    }
+
+    #[test]
+    fn a_deleted_gif_moves_the_others_and_is_freed_after_its_change() {
+        let mut m = Model::new(Thresholds::default());
+        m.set_screen_entries(loops(&[Role::Gif(0), Role::Gif(1), Role::Cpu]));
+        m.apply(gif(0), 0.0);
+        m.apply(gif(1), 0.0);
+        m.tick(1.0);
+        // the first GIF, on the panel now, is deleted from the config
+        let gifs = Moves::between(&["a", "b"], &["b"]);
+        m.renumber(&gifs, &Moves::default(), vec![]);
+        m.update_screen_entries(loops(&[Role::Gif(0), Role::Cpu]), 2.0);
+        assert_eq!(m.current_role(0), Role::Gif(1), "still up, renumbered");
+        m.tick(2.0);
+        assert!(ready(&m, 0) && ready(&m, 1), "fades out from its picture");
+        assert_eq!(
+            m.screen(0).unwrap().transition(2.1).unwrap().to,
+            Role::Gif(0)
+        );
+        m.tick(2.5);
+        m.tick(2.6);
+        assert!(ready(&m, 0));
+        assert!(!ready(&m, 1), "freed");
+    }
+
+    #[test]
+    fn a_gif_taken_out_of_the_loop_is_freed_but_not_a_held_one() {
+        let mut m = Model::new(Thresholds::default());
+        m.set_screen_entries(loops(&[Role::Cpu, Role::Gif(0)]));
+        m.apply(gif(0), 0.0);
+        m.tick(1.0);
+        m.hold(Some(0), Role::Gif(0), 10.0, 1.0).unwrap();
+        m.update_screen_entries(loops(&[Role::Cpu]), 2.0);
+        m.forget(&[SourceId::Gif(0)]);
+        m.tick(5.0);
+        assert!(ready(&m, 0), "the hold shows it");
+        m.tick(12.0);
+        m.forget(&[SourceId::Gif(0)]);
+        m.tick(12.1);
+        assert!(!ready(&m, 0));
+    }
+
+    #[test]
+    fn an_entity_that_moved_keeps_its_state() {
+        let mut m = Model::new(Thresholds::default());
+        m.set_ha_slots(vec![HaSlot::default(), HaSlot::default()]);
+        m.set_screen_entries(loops(&[Role::Ha(1)]));
+        m.apply(
+            Event::HomeAssistant {
+                index: 1,
+                status: crate::event::HaStatus::Ok,
+                entity: None,
+            },
+            0.0,
+        );
+        let label = HaSlot {
+            label: Some("Desk".into()),
+            ..HaSlot::default()
+        };
+        let ha = Moves::between(&["door", "desk"], &["desk"]);
+        m.renumber(&Moves::default(), &ha, vec![label.clone()]);
+        assert_eq!(m.current_role(0), Role::Ha(0));
+        let st = m.ha(0).unwrap();
+        assert!(st.have);
+        assert_eq!(st.slot, label, "with the new label");
+        assert!(m.ha(1).is_none(), "on no screen: gone");
+    }
+
+    #[test]
+    fn forgetting_prometheus_leaves_the_other_sources_alone() {
+        let mut m = Model::new(Thresholds::default());
+        for target in [LinkTarget::K8sApi, LinkTarget::Prometheus] {
+            m.apply(Event::Link { target, up: true }, 0.0);
+        }
+        m.apply(
+            Event::PodSnapshot {
+                running: 4,
+                pending: 0,
+                failed: 0,
+                total: 4,
+            },
+            0.0,
+        );
+        m.apply(
+            Event::Metrics {
+                cpu_pct: 50.0,
+                mem_pct: 50.0,
+                mem_used_gb: 1.0,
+                mem_total_gb: 2.0,
+                hot_cpu: None,
+                hot_mem: None,
+            },
+            0.0,
+        );
+        m.apply(Event::UpsNut(Some(Default::default())), 0.0);
+        m.apply(Event::Download(None), 0.0);
+        m.apply(Event::NoExporter { role: Role::Fans }, 0.0);
+        m.forget(&[SourceId::Prometheus]);
+        assert!(!m.state().have_metrics && !m.link().prom);
+        assert!(m.cpu_history().is_empty());
+        assert!(!m.exporter_missing(Role::Fans));
+        assert!(m.state().have_pods && m.link().api);
+        assert_eq!(m.state().pods_running, 4);
+        assert!(m.ups().have, "from upsd");
+        m.forget(&[SourceId::Pods, SourceId::Nodes]);
+        assert!(!m.state().have_pods && !m.link().api);
+    }
+
+    #[test]
+    fn every_source_can_be_forgotten() {
+        use SourceId::*;
+        let mut m = Model::new(Thresholds::default());
+        m.apply(
+            Event::Rain {
+                from: 0,
+                mm_per_h: vec![1.0],
+            },
+            0.0,
+        );
+        m.apply(
+            Event::Link {
+                target: LinkTarget::Rain,
+                up: true,
+            },
+            0.0,
+        );
+        m.apply(
+            Event::Music {
+                source: crate::event::MusicSource::Spotify,
+                track: None,
+            },
+            0.0,
+        );
+        m.forget(&[
+            Pods,
+            Nodes,
+            Prometheus,
+            ArgoCd,
+            QBittorrent,
+            Arr,
+            Electricity,
+            PortWatch,
+            AiModels,
+            Jellyfin,
+            Bambu,
+            HomeAssistant,
+            Spotify,
+            Astro,
+            Weather,
+            Rain,
+            Iss,
+            Github,
+            Sen,
+            Gif(0),
+        ]);
+        assert!(!m.rain().have && !m.link().rain);
+        assert!(!m.music().have);
+    }
+}
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
```

Expected: it does not compile, among others with

```text
error[E0583]: file not found for module `source_id`
```

- [ ] **Step 3: Write the code** (`plan_apply 4 code`)

<!-- patch 4 code -->
~~~~diff
diff --git a/crates/core/src/model.rs b/crates/core/src/model.rs
index 222cb1f..16a8ac1 100644
--- a/crates/core/src/model.rs
+++ b/crates/core/src/model.rs
@@ -16,6 +16,9 @@ use crate::transition::{Spec, Transitions};
 use std::sync::Arc;
 
 mod holds;
+mod live;
+
+pub use live::Moves;
 
 /// Dwell per role on a cycling screen when the caller gives none.
 pub const DEFAULT_CYCLE_SECS: Secs = 15.0;
@@ -521,6 +524,8 @@ pub struct Model {
     show_frame: Option<(&'static str, u32, Arc<WorldFrame>)>,
     /// Decoded GIFs by index into the config's `gifs:` list.
     gifs: Vec<crate::gif::GifState>,
+    /// Loops changed: look for decoded GIFs nothing shows any more.
+    gif_sweep: bool,
     sen: SenState,
     portwatch: Option<crate::portwatch::PortWatchSnapshot>,
     ai_models: Option<crate::ai_models::AiModelsSnapshot>,
@@ -625,6 +630,7 @@ impl Model {
             show_wake: false,
             show_frame: None,
             gifs: Vec::new(),
+            gif_sweep: false,
             sen: SenState::default(),
             portwatch: None,
             ai_models: None,
@@ -1321,6 +1327,7 @@ impl Model {
             }
         }
         self.tick_shows(now);
+        self.sweep_gifs();
     }
 
     /// Hand the free transition slot to a random waiting screen. The others keep
diff --git a/crates/core/src/model/live.rs b/crates/core/src/model/live.rs
index e5528e1..f899812 100644
--- a/crates/core/src/model/live.rs
+++ b/crates/core/src/model/live.rs
@@ -1,3 +1,283 @@
+//! Changing the model's settings while it runs: loops, thresholds, the
+//! numbers behind `Role::Gif` and `Role::Ha`, and forgetting the data of a
+//! source that stopped.
+
+use super::*;
+use crate::gif::GifState;
+use crate::source_id::SourceId;
+
+/// Where the entries of a list went when the list was edited. An entry that
+/// is gone gets a number past the end, so it keeps its data while a panel
+/// still shows it.
+#[derive(Clone, Debug, Default, PartialEq)]
+pub struct Moves {
+    to: Vec<u16>,
+    /// The first number past everything placed.
+    next: u16,
+}
+
+impl Moves {
+    /// Match the entries of `old` to equal ones in `new`, each used once and
+    /// the same place first.
+    pub fn between<T: PartialEq>(old: &[T], new: &[T]) -> Moves {
+        let mut to: Vec<Option<usize>> = vec![None; old.len()];
+        let mut taken = vec![false; new.len()];
+        for (i, o) in old.iter().enumerate() {
+            if new.get(i) == Some(o) {
+                to[i] = Some(i);
+                taken[i] = true;
+            }
+        }
+        for (i, o) in old.iter().enumerate() {
+            if to[i].is_none() {
+                to[i] = (0..new.len()).find(|&j| !taken[j] && new[j] == *o);
+                if let Some(j) = to[i] {
+                    taken[j] = true;
+                }
+            }
+        }
+        let mut next = new.len();
+        let to = to
+            .into_iter()
+            .map(|j| {
+                j.unwrap_or_else(|| {
+                    next += 1;
+                    next - 1
+                }) as u16
+            })
+            .collect();
+        Moves {
+            to,
+            next: next as u16,
+        }
+    }
+
+    /// The new number of `i`.
+    pub fn at(&self, i: u16) -> u16 {
+        let i = i as usize;
+        // numbers past the old list are left-overs of an earlier edit
+        self.to
+            .get(i)
+            .copied()
+            .unwrap_or_else(|| self.next + (i - self.to.len()) as u16)
+    }
+}
+
+impl Model {
+    pub fn set_thresholds(&mut self, t: Thresholds) {
+        self.thresholds = t;
+    }
+
+    /// Take over edited loops (`ScreenState::set_entries`): what the panels
+    /// show stays. The number of screens cannot change while running.
+    pub fn update_screen_entries(&mut self, entries: Vec<Vec<Entry>>, now: Secs) {
+        debug_assert_eq!(entries.len(), self.screens.len());
+        for (s, e) in self.screens.iter_mut().zip(entries) {
+            s.set_entries(e, now);
+        }
+        self.gif_sweep = true;
+    }
+
+    /// The config's GIF or entity list changed: give every loop, hold and
+    /// decoded GIF its new number. `slots` are the entities as the new
+    /// config has them; one that only moved keeps its state and sparkline.
+    pub fn renumber(&mut self, gifs: &Moves, ha: &Moves, slots: Vec<HaSlot>) {
+        let role = |r: Role| match r {
+            Role::Gif(i) => Role::Gif(gifs.at(i)),
+            Role::Ha(i) => Role::Ha(ha.at(i)),
+            r => r,
+        };
+        for s in &mut self.screens {
+            s.renumber(role);
+        }
+        for h in self.holds.iter_mut().flatten() {
+            h.role = role(h.role);
+            h.over = h.over.map(role);
+        }
+        for (i, state) in std::mem::take(&mut self.gifs).into_iter().enumerate() {
+            *self.gif_slot(gifs.at(i as u16)) = state;
+        }
+        self.gif_sweep = true;
+        let old = std::mem::take(&mut self.ha);
+        self.ha = slots.into_iter().map(HaState::new).collect();
+        for (i, mut state) in old.into_iter().enumerate() {
+            let j = ha.at(i as u16);
+            if let Some(new) = self.ha.get_mut(j as usize) {
+                state.slot = new.slot.clone();
+                *new = state;
+            } else if self.on_screen(Role::Ha(j)) {
+                self.ha
+                    .resize_with(j as usize + 1, || HaState::new(HaSlot::default()));
+                self.ha[j as usize] = state;
+            }
+        }
+    }
+
+    /// A loop has `role`, or a panel still shows it.
+    pub fn on_screen(&self, role: Role) -> bool {
+        self.screens.iter().any(|s| s.holds(role))
+            || self
+                .holds
+                .iter()
+                .flatten()
+                .any(|h| h.role == role || h.over == Some(role))
+    }
+
+    /// Free the decoded GIFs no loop has any more, once the panels that
+    /// still show one have changed.
+    pub(super) fn sweep_gifs(&mut self) {
+        if !self.gif_sweep {
+            return;
+        }
+        for i in 0..self.gifs.len() {
+            if self.gifs[i] != GifState::Loading && !self.on_screen(Role::Gif(i as u16)) {
+                self.gifs[i] = GifState::Loading;
+            }
+        }
+        self.gif_sweep = self
+            .screens
+            .iter()
+            .any(|s| s.transitioning() || s.entry().is_none());
+    }
+
+    /// Drop what sources that stopped have sent: old data must not pass for
+    /// live, and a source started again begins from nothing.
+    pub fn forget(&mut self, sources: &[SourceId]) {
+        for id in sources {
+            self.forget_one(*id);
+        }
+    }
+
+    fn forget_one(&mut self, id: SourceId) {
+        match id {
+            SourceId::Pods => {
+                let s = &mut self.state;
+                (s.pods_running, s.pods_pending) = (0, 0);
+                (s.pods_failed, s.pods_total) = (0, 0);
+                s.have_pods = false;
+                self.link.api = false;
+            }
+            SourceId::Nodes => {
+                let s = &mut self.state;
+                (s.nodes_ready, s.nodes_total) = (0, 0);
+                s.nodes_not_ready.clear();
+                s.have_nodes = false;
+                self.link.api = false;
+            }
+            SourceId::Prometheus => self.forget_prometheus(),
+            SourceId::ArgoCd => {
+                self.apps = AppsState::default();
+                self.deploys = DeployLog::default();
+                self.link.argocd = false;
+            }
+            SourceId::QBittorrent => {
+                self.state.torrents.clear();
+                self.link.qbit = false;
+            }
+            SourceId::Arr => {
+                self.media.download = None;
+                self.media.last_added = None;
+            }
+            SourceId::Electricity => {
+                self.electricity = ElectricityState::default();
+                self.renewable_hist = Hourly::new();
+                self.link.electricity = false;
+            }
+            SourceId::PortWatch => self.portwatch = None,
+            SourceId::AiModels => self.ai_models = None,
+            SourceId::Jellyfin => {
+                self.jellyfin = JellyfinState::default();
+                self.forget_track(crate::event::MusicSource::Jellyfin);
+            }
+            SourceId::Spotify => self.forget_track(crate::event::MusicSource::Spotify),
+            SourceId::Bambu => self.printer = PrinterState::default(),
+            SourceId::HomeAssistant => {
+                for h in &mut self.ha {
+                    *h = HaState::new(std::mem::take(&mut h.slot));
+                }
+            }
+            SourceId::Astro => self.sky = SkyState::default(),
+            SourceId::Weather => {
+                self.weather = WeatherState::default();
+                self.air = AirState::default();
+                self.link.weather = false;
+            }
+            SourceId::Rain => {
+                self.rain = RainState::default();
+                self.link.rain = false;
+            }
+            SourceId::Iss => self.iss = IssState::default(),
+            SourceId::Github => {
+                self.github = GithubState::default();
+                self.ci = CiState::default();
+                self.link.github = false;
+            }
+            SourceId::Sen => self.sen = SenState::default(),
+            // it may only have moved: freed when no loop has it
+            SourceId::Gif(_) => self.gif_sweep = true,
+        }
+    }
+
+    fn forget_prometheus(&mut self) {
+        let fresh = Model::new(self.thresholds);
+        let old = std::mem::take(&mut self.state);
+        self.state = ClusterState {
+            // from the cluster's API and qBittorrent, not from Prometheus
+            pods_running: old.pods_running,
+            pods_pending: old.pods_pending,
+            pods_failed: old.pods_failed,
+            pods_total: old.pods_total,
+            nodes_ready: old.nodes_ready,
+            nodes_total: old.nodes_total,
+            nodes_not_ready: old.nodes_not_ready,
+            torrents: old.torrents,
+            have_pods: old.have_pods,
+            have_nodes: old.have_nodes,
+            ..ClusterState::default()
+        };
+        self.net = fresh.net;
+        self.traffic = fresh.traffic;
+        self.restarts = fresh.restarts;
+        self.uptime = fresh.uptime;
+        self.fans = fresh.fans;
+        self.mains = fresh.mains;
+        self.load = fresh.load;
+        self.media = MediaState {
+            download: self.media.download.take(),
+            last_added: self.media.last_added.take(),
+            ..fresh.media
+        };
+        self.cpu_hist = fresh.cpu_hist;
+        self.mem_hist = fresh.mem_hist;
+        self.net_hist = fresh.net_hist;
+        self.traffic_hist = fresh.traffic_hist;
+        self.restarts_hist = fresh.restarts_hist;
+        self.mains_hist = fresh.mains_hist;
+        self.ups_nominal_w = None;
+        if !self.ups_nut {
+            // upsd has its own readings and its own watts
+            self.ups = fresh.ups;
+        }
+        if self.nut_watts.is_none() {
+            self.watts_hist = fresh.watts_hist;
+            self.watts_hour = fresh.watts_hour;
+            self.watts_external = false;
+        }
+        self.exporter_missing.clear();
+        self.link.prom = false;
+    }
+
+    fn forget_track(&mut self, source: crate::event::MusicSource) {
+        match source {
+            crate::event::MusicSource::Spotify => self.music.spotify = None,
+            crate::event::MusicSource::Jellyfin => self.music.jellyfin = None,
+        }
+        if self.music.current().is_none() {
+            self.music = MusicState::default();
+        }
+    }
+}
+
 #[cfg(test)]
 mod tests {
     use super::*;
diff --git a/crates/core/src/source_id.rs b/crates/core/src/source_id.rs
new file mode 100644
index 0000000..df930bb
--- /dev/null
+++ b/crates/core/src/source_id.rs
@@ -0,0 +1,26 @@
+//! Names for the data sources the monitor runs, one per spawned task.
+
+#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
+pub enum SourceId {
+    Pods,
+    Nodes,
+    Prometheus,
+    ArgoCd,
+    QBittorrent,
+    Arr,
+    Electricity,
+    PortWatch,
+    AiModels,
+    Jellyfin,
+    Bambu,
+    HomeAssistant,
+    Spotify,
+    Astro,
+    Weather,
+    Rain,
+    Iss,
+    Github,
+    Sen,
+    /// One per GIF, by its index in the config's `gifs:` list.
+    Gif(u16),
+}
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-core --lib -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
cargo clippy -p rackscreen-core --all-targets -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(core): change a running model and forget a source

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 5: One description of everything that changes live

**Files:**
- Create: `crates/app/src/live.rs`
- Modify: `crates/app/src/lib.rs`, `crates/app/src/run.rs`, `crates/app/src/runloop.rs` (code and tests), `crates/app/tests/fps_60.rs`

**Interfaces:**
- Consumes: Tasks 1 to 4.
- Produces:
  - `crate::live::LiveConfig` (`Clone + Debug + PartialEq`) with `from_config(cfg: &Config, fake: bool) -> Result<LiveConfig>`, `start(&self, model: &mut Model)`, `update(&self, old: &LiveConfig, model: &mut Model, now: Secs)`
  - fields other tasks read: `entries: Vec<Vec<Entry>>`, `brightness: f32`, `gifs: Vec<LiveGif { name, url }>`, `entities: Vec<LiveEntity { name, query, slot }>`, `links: LinkCfg`
  - `RenderLoop { rx, screens, live, fps, stop, play_path, control_rx, hub, sen_demand }`; `ScreenSlot::new(index: usize, role: Role, orient: Orient, mailbox: Mailbox)`

**Rules:**
- Start and update go through one private function that takes `LiveConfig` apart field by field, so a new field that nobody handles does not compile.
- `an_applied_config_equals_a_fresh_start` is the test the spec asks for: a model that was changed over equals one that started that way.
- The render loop's many loose parameters go; it reads `self.live`.

- [ ] **Step 1: Write the failing tests** (`plan_apply 5 tests`)

<!-- patch 5 tests -->
~~~~diff
diff --git a/crates/app/src/lib.rs b/crates/app/src/lib.rs
index 0624cff..7c4db66 100644
--- a/crates/app/src/lib.rs
+++ b/crates/app/src/lib.rs
@@ -3,6 +3,7 @@ pub mod bambu;
 pub mod calibrate;
 pub mod config;
 pub mod hub;
+pub mod live;
 pub mod logs;
 pub mod night;
 pub mod panels;
diff --git a/crates/app/src/live.rs b/crates/app/src/live.rs
new file mode 100644
index 0000000..9621841
--- /dev/null
+++ b/crates/app/src/live.rs
@@ -0,0 +1,119 @@
+#[cfg(test)]
+mod tests {
+    use super::*;
+    use crate::config::{GifCfg, HaEntityCfg};
+    use rackscreen_core::theme::Role;
+
+    /// Everything a config sets on a model.
+    fn settings(m: &Model, now: Secs) -> String {
+        let loops: Vec<_> = (0..m.screen_count())
+            .map(|i| m.screen(i).unwrap().entries().to_vec())
+            .collect();
+        let slots: Vec<_> = (0..8).map(|i| m.ha(i).map(|h| h.slot.clone())).collect();
+        format!(
+            "{loops:?} {slots:?} {:?} {:?} {:?} {:?}",
+            m.thresholds(),
+            m.transitions(),
+            m.next_show_in(now),
+            (
+                m.token_present(),
+                m.location_present(),
+                m.github_token_present(),
+                m.ai_models_token_present(),
+                m.ai_models_page_secs(),
+                m.arr_configured(),
+                m.jellyfin_configured(),
+                m.music_configured(),
+                m.printer_configured(),
+                m.ha_configured(),
+            )
+        )
+    }
+
+    fn edited() -> Config {
+        let mut c = Config::default();
+        c.screens[0].roles = vec!["mem".into(), "gif:cat".into()];
+        c.screens[1].cycle_secs = 40;
+        c.thresholds.hot_cpu = 55.0;
+        c.transitions.style = "slide".into();
+        c.shows.every_mins = 7;
+        c.electricity.enabled = true;
+        c.electricity.token = "t".into();
+        c.location.lat = Some(52.0);
+        c.location.lon = Some(5.0);
+        c.github.enabled = true;
+        c.github.token = "t".into();
+        c.ai_models.enabled = true;
+        c.ai_models.api_key = "k".into();
+        c.ai_models.page_secs = 20.0;
+        c.media.enabled = true;
+        c.media.radarr.api_key = "k".into();
+        c.jellyfin.enabled = true;
+        c.jellyfin.url = "http://jf".into();
+        c.homeassistant.enabled = true;
+        c.homeassistant.url = "http://ha".into();
+        c.homeassistant.token = "t".into();
+        c.homeassistant.entities.push(HaEntityCfg {
+            name: "desk".into(),
+            entity: "sensor.desk".into(),
+            label: "Desk".into(),
+            ..Default::default()
+        });
+        c.gifs.push(GifCfg {
+            name: "cat".into(),
+            url: "https://i.giphy.com/cat.gif".into(),
+        });
+        c
+    }
+
+    #[test]
+    fn an_applied_config_equals_a_fresh_start() {
+        let from = LiveConfig::from_config(&Config::default(), false).unwrap();
+        let to = LiveConfig::from_config(&edited(), false).unwrap();
+        for (a, b) in [(&from, &to), (&to, &from)] {
+            let mut applied = Model::new(Thresholds::default());
+            a.start(&mut applied);
+            b.update(a, &mut applied, 0.0);
+            let mut fresh = Model::new(Thresholds::default());
+            b.start(&mut fresh);
+            assert_eq!(settings(&applied, 0.0), settings(&fresh, 0.0));
+        }
+        let mut m = Model::new(Thresholds::default());
+        from.start(&mut m);
+        let before = settings(&m, 0.0);
+        to.start(&mut m);
+        assert_ne!(settings(&m, 0.0), before, "the test sees the settings");
+    }
+
+    #[test]
+    fn deleting_a_gif_does_not_change_the_picture() {
+        let mut old = edited();
+        old.gifs.insert(
+            0,
+            GifCfg {
+                name: "dog".into(),
+                url: "https://i.giphy.com/dog.gif".into(),
+            },
+        );
+        let a = LiveConfig::from_config(&old, false).unwrap();
+        let b = LiveConfig::from_config(&edited(), false).unwrap();
+        let mut m = Model::new(Thresholds::default());
+        a.start(&mut m);
+        assert!(m.jump_to(0, Role::Gif(1), 1.0));
+        b.update(&a, &mut m, 3.0);
+        assert_eq!(m.current_role(0), Role::Gif(0));
+        assert_eq!(m.screen(0).unwrap().elapsed(3.0), 2.0);
+        m.tick(3.0);
+        assert!(!m.screen(0).unwrap().transitioning());
+    }
+
+    #[test]
+    fn a_fake_source_configures_everything() {
+        let c = LiveConfig::from_config(&Config::default(), true).unwrap();
+        assert!(c.token_present && c.printer_configured && c.links.simulated);
+        assert!(!c.links.k8s && c.spotify_token.is_none());
+        let mut bad = Config::default();
+        bad.night.start = "25:99".into();
+        assert!(LiveConfig::from_config(&bad, false).is_err());
+    }
+}
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index 2b97614..9b5d331 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -836,6 +836,7 @@ impl RenderLoop {
 #[cfg(test)]
 mod tests {
     use super::*;
+    use rackscreen_core::model::Thresholds;
 
     #[test]
     fn a_stale_upsd_reading_is_not_passed_on() {
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-app --features rackscreen-app/sim,rackscreen-app/pi
```

Expected: it does not compile, among others with

```text
error[E0433]: cannot find type `LiveConfig` in this scope
```

- [ ] **Step 3: Write the code** (`plan_apply 5 code`)

<!-- patch 5 code -->
~~~~diff
diff --git a/crates/app/src/live.rs b/crates/app/src/live.rs
index 9621841..eacc9c4 100644
--- a/crates/app/src/live.rs
+++ b/crates/app/src/live.rs
@@ -1,3 +1,269 @@
+//! The part of the config a running monitor can take over without stopping.
+//! The render loop starts from a `LiveConfig` and later gets new ones, both
+//! through the code here, so an edit and a fresh start end up the same.
+
+use std::path::PathBuf;
+
+use anyhow::{Context, Result};
+use rackscreen_core::anim::Secs;
+use rackscreen_core::model::{HaSlot, Model, Moves, Thresholds};
+use rackscreen_core::night::parse_hhmm;
+use rackscreen_core::screens::Entry;
+use rackscreen_core::shows::schedule::ShowScheduler;
+use rackscreen_core::shows::world::{gap_px, Layout};
+use rackscreen_core::shows::ShowDef;
+use rackscreen_core::transition::Transitions;
+
+use crate::config::Config;
+use crate::runloop::{music_ready, LinkCfg, NightWindow};
+
+/// When shows play, and which.
+#[derive(Clone, Debug)]
+pub struct ShowPlan {
+    pub enabled: bool,
+    pub every_mins: u32,
+    pub list: Vec<&'static ShowDef>,
+    pub layout: Layout,
+    /// Config index of each screen from the left.
+    pub order: Vec<usize>,
+}
+
+/// One `gifs:` entry. The URL says which GIF it is; two entries never share one.
+#[derive(Clone, Debug, PartialEq)]
+pub struct LiveGif {
+    pub name: String,
+    pub url: String,
+}
+
+/// One `homeassistant.entities` entry.
+#[derive(Clone, Debug, PartialEq)]
+pub struct LiveEntity {
+    pub name: String,
+    /// Entity id, attribute and unit: what is asked for. An entry with the
+    /// same query keeps its data under a new name or place.
+    pub query: [String; 3],
+    pub slot: HaSlot,
+}
+
+#[derive(Clone, Debug)]
+pub struct LiveConfig {
+    /// Each physical screen's cycle (roles and their dwells).
+    pub entries: Vec<Vec<Entry>>,
+    pub thresholds: Thresholds,
+    pub night: NightWindow,
+    /// 0..=1, applied while packing frames.
+    pub brightness: f32,
+    /// Only one screen may transition at a time: four at once stall the SPI bus.
+    pub one_at_a_time: bool,
+    /// The transition styles for role changes and shows.
+    pub transitions: Transitions,
+    pub shows: ShowPlan,
+    /// Whether an Electricity Maps token is configured; without one the
+    /// electricity screens show "no token" instead of "waiting for data".
+    pub token_present: bool,
+    /// `location.lat`/`lon` are set; without them the sky screens show a pin.
+    pub location_present: bool,
+    /// A GitHub token is configured; without one `gh-activity` shows a key.
+    pub github_token_present: bool,
+    /// An Artificial Analysis API key is configured; without one `ai-models` shows a key.
+    pub ai_models_token_present: bool,
+    /// Seconds each page of the `ai-models` screen stays up before rotating.
+    pub ai_models_page_secs: Secs,
+    /// An arr API key is configured: the media card never shows the torrent.
+    pub arr_configured: bool,
+    /// `jellyfin.url` is set; without it the role says "Check config".
+    pub jellyfin_configured: bool,
+    /// A Jellyfin URL (or the fake source); with a Spotify login (checked
+    /// every few seconds in `spotify_token`) the music role is configured
+    /// too, otherwise it says "Check config".
+    pub music_configured: bool,
+    /// The Spotify token file while Spotify is on with a client id.
+    pub spotify_token: Option<PathBuf>,
+    /// `bambu` is on with a host, serial and access code.
+    pub printer_configured: bool,
+    /// `homeassistant` is on with a URL and token.
+    pub ha_configured: bool,
+    /// The config's `gifs:`, so `Role::Gif(i)` can be named.
+    pub gifs: Vec<LiveGif>,
+    /// The config's `homeassistant.entities`, for `Role::Ha(i)`.
+    pub entities: Vec<LiveEntity>,
+    /// Which links the config turned on.
+    pub links: LinkCfg,
+}
+
+impl LiveConfig {
+    /// `fake`: the simulated source feeds every role, so everything counts
+    /// as configured.
+    pub fn from_config(cfg: &Config, fake: bool) -> Result<LiveConfig> {
+        let electricity = cfg.electricity.enabled && !cfg.electricity.token.is_empty();
+        let github = cfg.github.enabled && !cfg.github.token.is_empty();
+        let jellyfin = cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty();
+        let located = cfg.location().is_some();
+        Ok(LiveConfig {
+            entries: cfg
+                .screens
+                .iter()
+                .map(|s| cfg.screen_entries(s))
+                .collect::<Result<_>>()?,
+            thresholds: Thresholds {
+                hot_cpu: cfg.thresholds.hot_cpu,
+                hot_mem: cfg.thresholds.hot_mem,
+                hot_temp: cfg.thresholds.hot_temp,
+            },
+            night: NightWindow {
+                enabled: cfg.night.enabled,
+                start_min: parse_hhmm(&cfg.night.start).context("night.start")?,
+                end_min: parse_hhmm(&cfg.night.end).context("night.end")?,
+            },
+            brightness: cfg.display.brightness,
+            one_at_a_time: cfg.display.one_at_a_time,
+            transitions: cfg.transitions.to_core()?,
+            shows: ShowPlan {
+                enabled: cfg.shows.enabled,
+                every_mins: cfg.shows.every_mins,
+                list: cfg.shows.defs(),
+                layout: Layout {
+                    panels: cfg.screens.len() as u32,
+                    gap: gap_px(cfg.shows.gap_mm),
+                },
+                order: cfg.shows.screen_order(cfg.screens.len()),
+            },
+            token_present: fake || electricity,
+            location_present: fake || located,
+            github_token_present: fake || github,
+            ai_models_token_present: fake || cfg.ai_models.ready(),
+            ai_models_page_secs: cfg.ai_models.effective_page_secs(),
+            arr_configured: fake || cfg.media.keyed(),
+            jellyfin_configured: fake || jellyfin,
+            music_configured: fake || jellyfin,
+            spotify_token: (!fake
+                && cfg.spotify.enabled
+                && !cfg.spotify.client_id.trim().is_empty())
+            .then(crate::spotify::token_path)
+            .flatten(),
+            printer_configured: fake || cfg.bambu.ready(),
+            ha_configured: fake || cfg.homeassistant.ready(),
+            gifs: cfg
+                .gifs
+                .iter()
+                .map(|g| LiveGif {
+                    name: g.name.clone(),
+                    url: g.url.clone(),
+                })
+                .collect(),
+            entities: cfg
+                .homeassistant
+                .entities
+                .iter()
+                .zip(cfg.ha_slots())
+                .map(|(e, slot)| LiveEntity {
+                    name: e.name.clone(),
+                    query: [&e.entity, &e.attribute, &e.unit].map(|s| s.trim().to_string()),
+                    slot,
+                })
+                .collect(),
+            links: LinkCfg {
+                k8s: !fake,
+                qbit: cfg.qbittorrent.enabled,
+                electricity,
+                weather: cfg.weather.enabled && located,
+                rain: cfg.rain.enabled && located,
+                github,
+                argocd: cfg.argocd.enabled,
+                simulated: fake,
+            },
+        })
+    }
+
+    fn slots(&self) -> Vec<HaSlot> {
+        self.entities.iter().map(|e| e.slot.clone()).collect()
+    }
+
+    /// Set up a new model.
+    pub fn start(&self, model: &mut Model) {
+        model.set_screen_entries(self.entries.clone());
+        model.set_ha_slots(self.slots());
+        let s = &self.shows;
+        model.set_shows(
+            ShowScheduler::new(s.enabled, s.every_mins, s.list.clone()),
+            s.layout,
+            s.order.clone(),
+        );
+        self.settings(model);
+    }
+
+    /// Change a running model from `old` to this: what the panels show and
+    /// the data behind it stay.
+    pub fn update(&self, old: &LiveConfig, model: &mut Model, now: Secs) {
+        let urls = |c: &LiveConfig| c.gifs.iter().map(|g| g.url.clone()).collect::<Vec<_>>();
+        let queries = |c: &LiveConfig| {
+            c.entities
+                .iter()
+                .map(|e| e.query.clone())
+                .collect::<Vec<_>>()
+        };
+        model.renumber(
+            &Moves::between(&urls(old), &urls(self)),
+            &Moves::between(&queries(old), &queries(self)),
+            self.slots(),
+        );
+        model.update_screen_entries(self.entries.clone(), now);
+        let s = &self.shows;
+        model.configure_shows(
+            s.enabled,
+            s.every_mins,
+            s.list.clone(),
+            s.layout,
+            s.order.clone(),
+            now,
+        );
+        self.settings(model);
+    }
+
+    /// The settings that are set the same way at the start and later. Every
+    /// field is named, so a new one cannot be left out by accident.
+    fn settings(&self, model: &mut Model) {
+        let LiveConfig {
+            // `start` and `update` differ in these
+            entries: _,
+            shows: _,
+            // the render loop reads these itself
+            night: _,
+            brightness: _,
+            gifs: _,
+            entities: _,
+            links: _,
+            thresholds,
+            one_at_a_time,
+            transitions,
+            token_present,
+            location_present,
+            github_token_present,
+            ai_models_token_present,
+            ai_models_page_secs,
+            arr_configured,
+            jellyfin_configured,
+            music_configured,
+            spotify_token,
+            printer_configured,
+            ha_configured,
+        } = self;
+        model.set_thresholds(*thresholds);
+        model.set_one_at_a_time(*one_at_a_time);
+        model.set_transitions(*transitions);
+        model.set_token_present(*token_present);
+        model.set_location_present(*location_present);
+        model.set_github_token_present(*github_token_present);
+        model.set_ai_models_token_present(*ai_models_token_present);
+        model.set_ai_models_page_secs(*ai_models_page_secs);
+        model.set_arr_configured(*arr_configured);
+        model.set_jellyfin_configured(*jellyfin_configured);
+        model.set_music_configured(music_ready(*music_configured, spotify_token.as_deref()));
+        model.set_printer_configured(*printer_configured);
+        model.set_ha_configured(*ha_configured);
+    }
+}
+
 #[cfg(test)]
 mod tests {
     use super::*;
diff --git a/crates/app/src/run.rs b/crates/app/src/run.rs
index f9a4f88..67baf4d 100644
--- a/crates/app/src/run.rs
+++ b/crates/app/src/run.rs
@@ -5,20 +5,16 @@ use std::sync::{mpsc, Arc};
 use std::thread::JoinHandle;
 use std::time::Duration;
 
-use anyhow::{Context, Result};
-use rackscreen_core::model::Thresholds;
-use rackscreen_core::night::parse_hhmm;
-use rackscreen_core::screens::Entry;
-use rackscreen_core::shows::schedule::ShowScheduler;
-use rackscreen_core::shows::world::{gap_px, Layout};
+use anyhow::Result;
 use rackscreen_core::theme::Role;
 use rackscreen_sources::SourceCtx;
 use tokio_util::sync::CancellationToken;
 
 use crate::config::{expand_home, Config};
 use crate::hub::{ControlHandle, Hub};
+use crate::live::LiveConfig;
 use crate::panels::{open_panels, Panels};
-use crate::runloop::{LinkCfg, NightWindow, RenderLoop, ScreenSlot};
+use crate::runloop::{RenderLoop, ScreenSlot};
 
 #[derive(Clone, Copy, Debug, PartialEq, Eq)]
 pub enum SourceKind {
@@ -75,6 +71,8 @@ impl Monitor {
             SourceKind::K8s
         });
         let fps = opts.fps.unwrap_or(cfg.display.fps);
+        // a config that cannot be used fails here, before anything runs
+        let live = LiveConfig::from_config(cfg, matches!(source, SourceKind::Fake))?;
         if let Some(h) = &hub {
             h.power_config(crate::power::PowerInit {
                 power: cfg.power.clone(),
@@ -158,87 +156,18 @@ impl Monitor {
             .handles
             .iter()
             .enumerate()
-            .map(|(i, h)| {
-                ScreenSlot::new(
-                    i,
-                    h.first_role(),
-                    h.orient,
-                    h.mailbox.clone(),
-                    cfg.display.brightness,
-                )
-            })
+            .map(|(i, h)| ScreenSlot::new(i, h.first_role(), h.orient, h.mailbox.clone()))
             .collect();
-        // Each screen cycles through its configured role list.
-        let screen_entries: Vec<Vec<Entry>> =
-            panels.handles.iter().map(|h| h.entries.clone()).collect();
-
-        // render loop
-        let night = NightWindow {
-            enabled: cfg.night.enabled,
-            start_min: parse_hhmm(&cfg.night.start).context("night.start")?,
-            end_min: parse_hhmm(&cfg.night.end).context("night.end")?,
-        };
         let render = RenderLoop {
             rx,
             screens: slots,
-            screen_entries,
-            thresholds: Thresholds {
-                hot_cpu: cfg.thresholds.hot_cpu,
-                hot_mem: cfg.thresholds.hot_mem,
-                hot_temp: cfg.thresholds.hot_temp,
-            },
-            night,
+            live,
             fps,
             stop: stop.clone(),
-            token_present: matches!(source, SourceKind::Fake)
-                || (cfg.electricity.enabled && !cfg.electricity.token.is_empty()),
-            location_present: matches!(source, SourceKind::Fake) || cfg.location().is_some(),
-            github_token_present: matches!(source, SourceKind::Fake)
-                || (cfg.github.enabled && !cfg.github.token.is_empty()),
-            ai_models_token_present: matches!(source, SourceKind::Fake) || cfg.ai_models.ready(),
-            ai_models_page_secs: cfg.ai_models.effective_page_secs(),
-            arr_configured: matches!(source, SourceKind::Fake) || cfg.media.keyed(),
-            jellyfin_configured: matches!(source, SourceKind::Fake)
-                || (cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty()),
-            music_configured: matches!(source, SourceKind::Fake)
-                || (cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty()),
-            printer_configured: matches!(source, SourceKind::Fake) || cfg.bambu.ready(),
-            ha_configured: matches!(source, SourceKind::Fake) || cfg.homeassistant.ready(),
-            ha_slots: cfg.ha_slots(),
-            spotify_token: (!matches!(source, SourceKind::Fake)
-                && cfg.spotify.enabled
-                && !cfg.spotify.client_id.trim().is_empty())
-            .then(crate::spotify::token_path)
-            .flatten(),
-            one_at_a_time: cfg.display.one_at_a_time,
-            transitions: cfg.transitions.to_core()?,
-            shows: ShowScheduler::new(cfg.shows.enabled, cfg.shows.every_mins, cfg.shows.defs()),
-            show_layout: Layout {
-                panels: panels.handles.len() as u32,
-                gap: gap_px(cfg.shows.gap_mm),
-            },
-            show_order: cfg.shows.screen_order(panels.handles.len()),
             play_path: crate::play::state_dir().map(|d| crate::play::request_path(&d)),
             control_rx,
             hub: hub.clone(),
-            links: LinkCfg {
-                k8s: matches!(source, SourceKind::K8s),
-                qbit: cfg.qbittorrent.enabled,
-                electricity: cfg.electricity.enabled && !cfg.electricity.token.is_empty(),
-                weather: cfg.weather.enabled && cfg.location().is_some(),
-                rain: cfg.rain.enabled && cfg.location().is_some(),
-                github: cfg.github.enabled && !cfg.github.token.is_empty(),
-                argocd: cfg.argocd.enabled,
-                simulated: matches!(source, SourceKind::Fake),
-            },
             sen_demand,
-            gif_names: cfg.gifs.iter().map(|g| g.name.clone()).collect(),
-            ha_names: cfg
-                .homeassistant
-                .entities
-                .iter()
-                .map(|e| e.name.clone())
-                .collect(),
         };
         if let Some(h) = &hub {
             // a restart with fewer screens drops the frames of the rest
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index 9b5d331..1e47c26 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -13,14 +13,11 @@ use anyhow::Result;
 use chrono::Timelike;
 use rackscreen_core::anim::Secs;
 use rackscreen_core::event::{Event, LinkTarget};
-use rackscreen_core::model::{Model, Thresholds};
+use rackscreen_core::model::Model;
 use rackscreen_core::night::is_night;
 use rackscreen_core::p2::status::night_scene;
-use rackscreen_core::screens::Entry;
-use rackscreen_core::shows::schedule::{Request, ShowScheduler};
-use rackscreen_core::shows::world::Layout;
+use rackscreen_core::shows::schedule::Request;
 use rackscreen_core::theme::Role;
-use rackscreen_core::transition::Transitions;
 use rackscreen_display::{DisplayCmd, Mailbox, PushStats};
 use rackscreen_render::frame::Orient;
 
@@ -28,6 +25,7 @@ use crate::hub::{
     gif_status, Control, GifStatus, Hub, LinkStatus, NightStatus, ScreenStat, ScreenStatus,
     StatusSnapshot,
 };
+use crate::live::LiveConfig;
 use crate::night::{NightFrame, NightPhase};
 use crate::worker::{Job, ScreenWorker};
 
@@ -41,25 +39,16 @@ pub struct ScreenSlot {
     pub mailbox: Mailbox,
     /// Rolls, glides and marquees of whatever role this panel is showing.
     pub ui: ScreenUi,
-    /// Brightness applied while packing (by the screen's render worker).
-    pub brightness: f32,
 }
 
 impl ScreenSlot {
-    pub fn new(
-        index: usize,
-        role: Role,
-        orient: Orient,
-        mailbox: Mailbox,
-        brightness: f32,
-    ) -> Self {
+    pub fn new(index: usize, role: Role, orient: Orient, mailbox: Mailbox) -> Self {
         Self {
             index,
             role,
             orient,
             mailbox,
             ui: ScreenUi::new(),
-            brightness,
         }
     }
 }
@@ -289,62 +278,19 @@ impl Drop for ShutdownGuard {
 pub struct RenderLoop {
     pub rx: Receiver<Event>,
     pub screens: Vec<ScreenSlot>,
-    /// Each physical screen's cycle (roles and their dwells), same order as `screens`.
-    pub screen_entries: Vec<Vec<Entry>>,
-    pub thresholds: Thresholds,
-    pub night: NightWindow,
+    /// The settings that can change while running.
+    pub live: LiveConfig,
     pub fps: u32,
     pub stop: Arc<AtomicBool>,
-    /// Whether an Electricity Maps token is configured; without one the
-    /// electricity screens show "no token" instead of "waiting for data".
-    pub token_present: bool,
-    /// `location.lat`/`lon` are set; without them the sky screens show a pin.
-    pub location_present: bool,
-    /// A GitHub token is configured; without one `gh-activity` shows a key.
-    pub github_token_present: bool,
-    /// An Artificial Analysis API key is configured; without one `ai-models` shows a key.
-    pub ai_models_token_present: bool,
-    /// Seconds each page of the `ai-models` screen stays up before rotating.
-    pub ai_models_page_secs: Secs,
-    /// An arr API key is configured: the media card never shows the torrent.
-    pub arr_configured: bool,
-    /// `jellyfin.url` is set; without it the role says "Check config".
-    pub jellyfin_configured: bool,
-    /// A Jellyfin URL (or the fake source); with a Spotify login (checked
-    /// every few seconds in `spotify_token`) the music role is configured
-    /// too, otherwise it says "Check config".
-    pub music_configured: bool,
-    /// The Spotify token file while Spotify is on with a client id.
-    pub spotify_token: Option<PathBuf>,
-    /// `bambu` is on with a host, serial and access code.
-    pub printer_configured: bool,
-    /// `homeassistant` is on with a URL and token.
-    pub ha_configured: bool,
-    /// One per `homeassistant.entities` entry.
-    pub ha_slots: Vec<rackscreen_core::model::HaSlot>,
-    /// Only one screen may transition at a time: four at once stall the SPI bus.
-    pub one_at_a_time: bool,
-    /// The transition styles for role changes and shows.
-    pub transitions: Transitions,
-    /// The four-screen show schedule, the world layout and the screen order.
-    pub shows: ShowScheduler,
-    pub show_layout: Layout,
-    pub show_order: Vec<usize>,
     /// The play-now request file; `None` when there is no home directory.
     pub play_path: Option<PathBuf>,
     /// Controls from the web UI (identify, pattern, jump, play).
     pub control_rx: Receiver<Control>,
     /// Where the status snapshot goes and the live frames come from.
     pub hub: Option<Arc<Hub>>,
-    /// Which links the config turned on.
-    pub links: LinkCfg,
     /// Raised while the SEN stream should run (`Model::sen_wanted`); `None`
     /// when no screen has the role.
     pub sen_demand: Option<tokio::sync::watch::Sender<bool>>,
-    /// Names of the config's `gifs:`, so `Role::Gif(i)` can be named.
-    pub gif_names: Vec<String>,
-    /// Names of the config's `homeassistant.entities`, for `Role::Ha(i)`.
-    pub ha_names: Vec<String>,
 }
 
 /// How often the Spotify token file is looked for, so a login made in
@@ -418,17 +364,15 @@ impl RenderLoop {
                     s.index,
                     s.orient,
                     s.mailbox.clone(),
-                    s.brightness,
+                    self.live.brightness,
                     tap.clone(),
                 )
             })
             .collect::<Result<_>>()?;
         let mut force_full = true;
         let start = Instant::now();
-        let mut model = Model::new(self.thresholds);
-        model.set_screen_entries(self.screen_entries.clone());
-        model.set_one_at_a_time(self.one_at_a_time);
-        model.set_transitions(self.transitions);
+        let mut model = Model::new(self.live.thresholds);
+        self.live.start(&mut model);
         // A fresh seed per boot, so the screens do not cycle in the same order
         // after every restart.
         model.set_rng_seed(
@@ -438,27 +382,7 @@ impl RenderLoop {
                 .unwrap_or(1)
                 | 1,
         );
-        model.set_token_present(self.token_present);
-        model.set_location_present(self.location_present);
-        model.set_github_token_present(self.github_token_present);
-        model.set_ai_models_token_present(self.ai_models_token_present);
-        model.set_ai_models_page_secs(self.ai_models_page_secs);
-        model.set_arr_configured(self.arr_configured);
-        model.set_jellyfin_configured(self.jellyfin_configured);
-        model.set_printer_configured(self.printer_configured);
-        model.set_ha_configured(self.ha_configured);
-        model.set_ha_slots(std::mem::take(&mut self.ha_slots));
-        model.set_music_configured(music_ready(
-            self.music_configured,
-            self.spotify_token.as_deref(),
-        ));
         let mut next_login_poll = Instant::now() + LOGIN_POLL;
-        let shows = std::mem::replace(&mut self.shows, ShowScheduler::new(false, 15, Vec::new()));
-        model.set_shows(
-            shows,
-            self.show_layout,
-            std::mem::take(&mut self.show_order),
-        );
         let mut next_play_poll = Instant::now();
         let mut show_started: Option<Secs> = None;
         let tick = Duration::from_secs_f64(1.0 / self.fps.max(1) as f64);
@@ -571,8 +495,8 @@ impl RenderLoop {
             let raw_night = match model.night_override() {
                 Some(v) => v,
                 None => {
-                    self.night.enabled
-                        && is_night(minutes, self.night.start_min, self.night.end_min)
+                    self.live.night.enabled
+                        && is_night(minutes, self.live.night.start_min, self.live.night.end_min)
                 }
             };
             // an outage wakes the panels, dimmed at night
@@ -584,11 +508,11 @@ impl RenderLoop {
             if phase != prev {
                 tracing::info!("night mode: {prev:?} -> {phase:?}");
             }
-            if self.spotify_token.is_some() && tick_now >= next_login_poll {
+            if self.live.spotify_token.is_some() && tick_now >= next_login_poll {
                 next_login_poll = tick_now + LOGIN_POLL;
                 model.set_music_configured(music_ready(
-                    self.music_configured,
-                    self.spotify_token.as_deref(),
+                    self.live.music_configured,
+                    self.live.spotify_token.as_deref(),
                 ));
             }
             if let Some(path) = &self.play_path {
@@ -752,12 +676,18 @@ impl RenderLoop {
             Role::Gif(i) => format!(
                 "{}{}",
                 crate::config::GIF_ROLE_PREFIX,
-                self.gif_names.get(i as usize).map_or("?", |n| n.as_str())
+                self.live
+                    .gifs
+                    .get(i as usize)
+                    .map_or("?", |g| g.name.as_str())
             ),
             Role::Ha(i) => format!(
                 "{}{}",
                 crate::config::HA_ROLE_PREFIX,
-                self.ha_names.get(i as usize).map_or("?", |n| n.as_str())
+                self.live
+                    .entities
+                    .get(i as usize)
+                    .map_or("?", |e| e.name.as_str())
             ),
             r => r.name().to_string(),
         }
@@ -766,17 +696,13 @@ impl RenderLoop {
     /// Where each configured GIF stands; only the ones a screen shows are
     /// downloaded, the rest are `off`.
     fn gif_rows(&self, model: &Model) -> Vec<GifStatus> {
-        self.gif_names
+        self.live
+            .gifs
             .iter()
             .enumerate()
-            .map(|(i, name)| {
+            .map(|(i, gif)| {
                 let i = i.min(u16::MAX as usize) as u16;
-                let used = self
-                    .screen_entries
-                    .iter()
-                    .flatten()
-                    .any(|e| e.role == Role::Gif(i));
-                gif_status(name, used, model.gif(i))
+                gif_status(&gif.name, model.on_screen(Role::Gif(i)), model.gif(i))
             })
             .collect()
     }
@@ -825,7 +751,7 @@ impl RenderLoop {
                 active: phase != NightPhase::Day,
             },
             screens,
-            links: link_rows(model.link(), self.links, heard, model),
+            links: link_rows(model.link(), self.live.links, heard, model),
             stats: stats.to_vec(),
             tiles: model.tiles().into_iter().map(Into::into).collect(),
             gifs: self.gif_rows(model),
diff --git a/crates/app/tests/fps_60.rs b/crates/app/tests/fps_60.rs
index 37bafd9..a350890 100644
--- a/crates/app/tests/fps_60.rs
+++ b/crates/app/tests/fps_60.rs
@@ -14,16 +14,14 @@ use std::sync::atomic::{AtomicBool, Ordering};
 use std::sync::{mpsc, Arc, Mutex};
 use std::time::{Duration, Instant};
 
+use rackscreen_app::config::Config;
 use rackscreen_app::hub::Hub;
+use rackscreen_app::live::LiveConfig;
 use rackscreen_app::logs::LogSink;
-use rackscreen_app::runloop::{LinkCfg, NightWindow, RenderLoop, ScreenSlot};
+use rackscreen_app::runloop::{RenderLoop, ScreenSlot};
 use rackscreen_core::event::{Event, LinkTarget};
-use rackscreen_core::model::Thresholds;
 use rackscreen_core::screens::Entry;
-use rackscreen_core::shows::schedule::ShowScheduler;
-use rackscreen_core::shows::world::Layout;
 use rackscreen_core::theme::Role;
-use rackscreen_core::transition::Transitions;
 use rackscreen_display::{spawn_display_thread, Display, Mailbox, PackedFrame};
 use rackscreen_render::frame::Orient;
 
@@ -101,7 +99,7 @@ fn four_screens_sustain_60fps_on_shared_spi_buses() {
             Box::new(disp),
             mb.clone(),
         ));
-        slots.push(ScreenSlot::new(i, role, Orient::new(90, false), mb, 1.0));
+        slots.push(ScreenSlot::new(i, role, Orient::new(90, false), mb));
     }
 
     let (ev_tx, ev_rx) = mpsc::channel();
@@ -152,53 +150,31 @@ fn four_screens_sustain_60fps_on_shared_spi_buses() {
         })
         .unwrap();
 
+    // Nothing but the four roles: no night, no shows, everything configured.
+    let mut live = LiveConfig::from_config(&Config::default(), true).unwrap();
+    live.entries = roles
+        .iter()
+        .map(|&r| {
+            vec![Entry {
+                role: r,
+                secs: 60.0,
+            }]
+        })
+        .collect();
+    live.night.enabled = false;
+    live.shows.enabled = false;
+    live.brightness = 1.0;
+    live.one_at_a_time = true;
     let rl = RenderLoop {
         rx: ev_rx,
         screens: slots,
-        screen_entries: roles
-            .iter()
-            .map(|&r| {
-                vec![Entry {
-                    role: r,
-                    secs: 60.0,
-                }]
-            })
-            .collect(),
-        thresholds: Thresholds::default(),
-        night: NightWindow {
-            enabled: false,
-            start_min: 0,
-            end_min: 0,
-        },
+        live,
         fps: 60,
         stop: stop.clone(),
-        token_present: false,
-        location_present: false,
-        github_token_present: false,
-        ai_models_token_present: false,
-        ai_models_page_secs: 12.0,
-        arr_configured: false,
-        jellyfin_configured: false,
-        music_configured: false,
-        spotify_token: None,
-        printer_configured: false,
-        ha_configured: false,
-        ha_slots: vec![],
-        one_at_a_time: true,
-        transitions: Transitions::default(),
-        shows: ShowScheduler::new(false, 15, vec![]),
-        show_layout: Layout { panels: 4, gap: 8 },
-        show_order: vec![0, 1, 2, 3],
         play_path: None,
         control_rx: ctrl_rx,
         hub: Some(hub.clone()),
-        links: LinkCfg {
-            simulated: true,
-            ..LinkCfg::default()
-        },
         sen_demand: None,
-        gif_names: vec![],
-        ha_names: vec![],
     };
 
     let rss_before = rss_mb();
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-app --features rackscreen-app/sim,rackscreen-app/pi
cargo clippy -p rackscreen-app --all-targets --features rackscreen-app/sim,rackscreen-app/pi -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(app): one LiveConfig for start and apply

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 6: Sources that start and stop one by one

**Files:**
- Create: `crates/app/src/sources.rs`
- Modify: `crates/app/src/lib.rs`, `crates/app/src/run.rs`, `crates/app/src/runloop.rs`, `crates/app/tests/fps_60.rs`
- Modify: `crates/sources/src/gif.rs` (code and tests), `crates/sources/src/k8s.rs` (`KubeClient`), and `PartialEq` on the settings in `ai_models, argocd, arr, bambu, buienradar, electricity, github, homeassistant, iss, jellyfin, open_meteo, portwatch, prometheus, qbittorrent, spotify`

**Interfaces:**
- Consumes: `SourceId` (Task 4).
- Produces, in `crate::sources`:
  - `Spec`: one source with the settings it runs with, `id(&self) -> SourceId`
  - `wanted(cfg: &Config, fake: bool, held: &[Role]) -> Vec<Spec>`; `held` are widgets shown outside the loops
  - `incomplete(cfg: &Config) -> Vec<&'static str>`: warnings for blocks that are on but not filled in
  - `Launch = Box<dyn FnMut(&Spec, SourceCtx) -> Task + Send>`, `Launcher::new(fake: bool, sen_demand: watch::Receiver<bool>)`, `Launcher::into_launch(self) -> Launch`
  - `SourceSet::new(runtime: tokio::runtime::Handle, tx: EventTx, shutdown: CancellationToken, launch: Launch)`, `stop_unwanted(&mut self, wanted: &[Spec]) -> Vec<SourceId>`, `start_missing(&mut self, wanted: &[Spec])`, `ids(&self) -> Vec<SourceId>`
  - `rackscreen_sources::gif::run_gif(spec, cache, lock, ctx)`: one task per GIF, instead of `run_gifs`

**Rules:**
- Starting the monitor and applying a change use the same two calls, so there is one code path.
- `stop_unwanted` stops every source that is gone or has other settings, and returns those whose data no longer holds. A renamed GIF keeps running: its name is only for the log. Home Assistant with another list of entities starts again but keeps its values, as long as the address and token are the same. A source that ended by itself is tried again.
- Stopped sources get 2 s together to end by themselves, then they are aborted; either way they have sent their last event when `stop_unwanted` returns.
- All cluster sources share one Kubernetes client, as before.
- The set is a field that nothing reads yet (`_sources`); Task 7 uses it.

- [ ] **Step 1: Write the failing tests** (`plan_apply 6 tests`)

<!-- patch 6 tests -->
~~~~diff
diff --git a/crates/app/src/lib.rs b/crates/app/src/lib.rs
index 7c4db66..179eac3 100644
--- a/crates/app/src/lib.rs
+++ b/crates/app/src/lib.rs
@@ -12,6 +12,7 @@ pub mod power;
 pub mod power_files;
 pub mod run;
 pub mod runloop;
+pub mod sources;
 pub mod spotify;
 pub mod stats;
 pub mod supervisor;
diff --git a/crates/app/src/sources.rs b/crates/app/src/sources.rs
new file mode 100644
index 0000000..ad2169e
--- /dev/null
+++ b/crates/app/src/sources.rs
@@ -0,0 +1,220 @@
+#[cfg(test)]
+mod tests {
+    use super::*;
+    use crate::config::{GifCfg, HaEntityCfg};
+    use rackscreen_core::event::Event;
+    use std::sync::{mpsc, Mutex};
+
+    fn ids(specs: &[Spec]) -> Vec<SourceId> {
+        specs.iter().map(Spec::id).collect()
+    }
+
+    fn with_gifs() -> Config {
+        let mut c = Config::default();
+        for name in ["cat", "dog"] {
+            c.gifs.push(GifCfg {
+                name: name.into(),
+                url: format!("https://i.giphy.com/{name}.gif"),
+            });
+        }
+        c.screens[0].roles = vec!["cpu".into(), "gif:cat".into()];
+        c
+    }
+
+    #[test]
+    fn a_config_asks_for_its_sources() {
+        use SourceId::*;
+        let mut c = Config::default();
+        c.argocd.enabled = false;
+        c.qbittorrent.enabled = false;
+        c.media.enabled = false;
+        assert_eq!(ids(&wanted(&c, false, &[])), [Pods, Nodes, Prometheus]);
+        c.weather.enabled = true;
+        c.github.enabled = true;
+        assert_eq!(
+            ids(&wanted(&c, false, &[])),
+            [Pods, Nodes, Prometheus],
+            "no location, no token"
+        );
+        assert_eq!(incomplete(&c).len(), 2, "{:?}", incomplete(&c));
+        c.location.lat = Some(52.0);
+        c.location.lon = Some(5.0);
+        c.github.token = "t".into();
+        assert_eq!(
+            ids(&wanted(&c, false, &[])),
+            [Pods, Nodes, Prometheus, Github, Astro, Weather]
+        );
+        assert!(incomplete(&c).is_empty());
+    }
+
+    #[test]
+    fn a_held_widget_asks_for_its_source() {
+        let mut c = with_gifs();
+        assert_eq!(ids(&wanted(&c, true, &[])), [SourceId::Gif(0)]);
+        assert_eq!(
+            ids(&wanted(&c, true, &[Role::Gif(1), Role::Sen, Role::Cpu])),
+            [SourceId::Gif(0), SourceId::Gif(1), SourceId::Sen]
+        );
+        c.homeassistant.enabled = true;
+        c.homeassistant.url = "http://ha".into();
+        c.homeassistant.token = "t".into();
+        c.homeassistant.entities.push(HaEntityCfg {
+            name: "desk".into(),
+            entity: "sensor.desk".into(),
+            ..Default::default()
+        });
+        assert!(!ids(&wanted(&c, false, &[])).contains(&SourceId::HomeAssistant));
+        assert!(ids(&wanted(&c, false, &[Role::Ha(0)])).contains(&SourceId::HomeAssistant));
+        assert!(ids(&wanted(&c, false, &[Role::PortWatch])).contains(&SourceId::PortWatch));
+    }
+
+    struct Rig {
+        runtime: tokio::runtime::Runtime,
+        set: SourceSet,
+        rx: mpsc::Receiver<Event>,
+        started: Arc<Mutex<Vec<SourceId>>>,
+    }
+
+    /// Sources that send one event when they stop. `Astro` ends at once and
+    /// `Github` ignores its token.
+    fn rig() -> Rig {
+        let runtime = tokio::runtime::Builder::new_multi_thread()
+            .worker_threads(1)
+            .enable_all()
+            .build()
+            .unwrap();
+        let (tx, rx) = mpsc::channel();
+        let started = Arc::new(Mutex::new(Vec::new()));
+        let log = started.clone();
+        let launch: Launch = Box::new(move |spec, ctx| {
+            let id = spec.id();
+            log.lock().unwrap().push(id);
+            Box::pin(async move {
+                match id {
+                    SourceId::Astro => return,
+                    SourceId::Github => std::future::pending::<()>().await,
+                    _ => ctx.shutdown.cancelled().await,
+                }
+                tokio::time::sleep(Duration::from_millis(20)).await;
+                ctx.emit(Event::ForceNight(None));
+            })
+        });
+        Rig {
+            set: SourceSet::new(
+                runtime.handle().clone(),
+                tx,
+                CancellationToken::new(),
+                launch,
+            ),
+            runtime,
+            rx,
+            started,
+        }
+    }
+
+    impl Rig {
+        fn apply(&mut self, wanted: &[Spec]) -> Vec<SourceId> {
+            let gone = self.set.stop_unwanted(wanted);
+            self.set.start_missing(wanted);
+            gone
+        }
+        fn started(&self) -> Vec<SourceId> {
+            std::mem::take(&mut self.started.lock().unwrap())
+        }
+    }
+
+    fn rain(poll_secs: u64) -> Spec {
+        Spec::Rain(buienradar::RainConfig {
+            lat: 52.0,
+            lon: 5.0,
+            poll_secs,
+        })
+    }
+
+    fn portwatch() -> Spec {
+        Spec::PortWatch(portwatch::PortWatchConfig { poll_secs: 60 })
+    }
+
+    #[test]
+    fn untouched_sources_keep_running() {
+        let mut r = rig();
+        assert!(r.apply(&[rain(60), portwatch()]).is_empty());
+        assert_eq!(r.started(), [SourceId::Rain, SourceId::PortWatch]);
+        assert!(r.apply(&[rain(60), portwatch()]).is_empty());
+        assert!(r.started().is_empty(), "nothing changed");
+        // changed settings: only that one, and its last event is in the
+        // queue before the new one starts
+        let wanted = [rain(120), portwatch()];
+        assert_eq!(r.set.stop_unwanted(&wanted), [SourceId::Rain]);
+        assert_eq!(r.rx.try_iter().count(), 1);
+        r.set.start_missing(&wanted);
+        assert_eq!(r.started(), [SourceId::Rain]);
+        // gone
+        assert_eq!(r.apply(&[rain(120)]), [SourceId::PortWatch]);
+        assert!(r.started().is_empty());
+        assert_eq!(r.set.ids(), [SourceId::Rain]);
+    }
+
+    #[test]
+    fn a_source_that_ended_is_tried_again_but_a_decoded_gif_is_not() {
+        let mut r = rig();
+        let astro = Spec::Astro { lat: 1.0, lon: 2.0 };
+        r.apply(std::slice::from_ref(&astro));
+        while !r.set.running[0].task.is_finished() {
+            std::thread::yield_now();
+        }
+        assert_eq!(r.apply(&[astro]), [SourceId::Astro]);
+        assert_eq!(r.started(), [SourceId::Astro, SourceId::Astro]);
+        let gifs = wanted(&with_gifs(), true, &[]);
+        r.apply(&gifs);
+        r.started();
+        let done = &mut r.set.running[0];
+        done.stop.cancel();
+        r.runtime.block_on(&mut done.task).unwrap();
+        // renamed: the picture is the same
+        let mut renamed = with_gifs();
+        renamed.gifs[0].name = "kitty".into();
+        renamed.screens[0].roles = vec!["gif:kitty".into()];
+        let renamed = wanted(&renamed, true, &[]);
+        assert!(r.apply(&renamed).is_empty());
+        assert!(r.started().is_empty());
+    }
+
+    #[test]
+    fn a_source_that_does_not_stop_is_aborted() {
+        let mut r = rig();
+        r.apply(&[Spec::Github(github::GithubConfig {
+            token: "t".into(),
+            poll_secs: 60,
+            ci_repos: vec![],
+        })]);
+        let t = std::time::Instant::now();
+        assert_eq!(r.apply(&[]), [SourceId::Github]);
+        assert!(t.elapsed() < STOP_WAIT + Duration::from_secs(1));
+        assert!(r.rx.try_recv().is_err());
+    }
+
+    #[test]
+    fn another_entity_keeps_the_home_assistant_data() {
+        let ha = |url: &str, n: u16| {
+            Spec::HomeAssistant(homeassistant::HaConfig {
+                url: url.into(),
+                token: "t".into(),
+                poll_secs: 10,
+                entities: (0..n)
+                    .map(|index| homeassistant::HaQuery {
+                        index,
+                        entity: format!("sensor.{index}"),
+                        attribute: None,
+                        unit: None,
+                    })
+                    .collect(),
+            })
+        };
+        let mut r = rig();
+        r.apply(&[ha("http://a", 1)]);
+        assert!(r.apply(&[ha("http://a", 2)]).is_empty());
+        assert_eq!(r.started().len(), 2, "restarted all the same");
+        assert_eq!(r.apply(&[ha("http://b", 2)]), [SourceId::HomeAssistant]);
+    }
+}
diff --git a/crates/sources/src/gif.rs b/crates/sources/src/gif.rs
index 54faf4c..b5a23d0 100644
--- a/crates/sources/src/gif.rs
+++ b/crates/sources/src/gif.rs
@@ -928,7 +928,7 @@ mod tests {
         let lock = Arc::new(tokio::sync::Semaphore::new(1));
         tokio::time::timeout(
             Duration::from_secs(10),
-            run_one(spec, unowned(&dir), lock, ctx),
+            run_gif(spec, unowned(&dir), lock, ctx),
         )
         .await
         .expect("gives up instead of waiting to retry");
@@ -942,6 +942,28 @@ mod tests {
         let _ = std::fs::remove_dir_all(&dir);
     }
 
+    #[tokio::test]
+    async fn a_stopped_gif_source_ends_without_a_word() {
+        let dir = tempfile_dir();
+        let spec = GifSpec {
+            index: 0,
+            name: "slow".into(),
+            url: "https://unreachable.invalid/slow.gif".into(),
+        };
+        let (ctx, rx) = ctx();
+        // never free: the load waits until it is stopped
+        let lock = Arc::new(tokio::sync::Semaphore::new(0));
+        let stop = ctx.shutdown.clone();
+        let task = tokio::spawn(run_gif(spec, unowned(&dir), lock, ctx));
+        stop.cancel();
+        tokio::time::timeout(Duration::from_secs(2), task)
+            .await
+            .expect("ends at once")
+            .unwrap();
+        assert!(rx.try_recv().is_err());
+        let _ = std::fs::remove_dir_all(&dir);
+    }
+
     #[tokio::test]
     async fn a_gif_waits_for_the_permit_before_loading() {
         let dir = tempfile_dir();
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-app -p rackscreen-sources --features rackscreen-app/sim,rackscreen-app/pi
```

Expected: it does not compile, among others with

```text
error[E0432]: unresolved import `SourceId`
error[E0425]: cannot find function `run_gif` in this scope
```

- [ ] **Step 3: Write the code** (`plan_apply 6 code`)

<!-- patch 6 code -->
~~~~diff
diff --git a/crates/app/src/run.rs b/crates/app/src/run.rs
index 67baf4d..190a74f 100644
--- a/crates/app/src/run.rs
+++ b/crates/app/src/run.rs
@@ -15,6 +15,7 @@ use crate::hub::{ControlHandle, Hub};
 use crate::live::LiveConfig;
 use crate::panels::{open_panels, Panels};
 use crate::runloop::{RenderLoop, ScreenSlot};
+use crate::sources::{self, Launcher, SourceSet};
 
 #[derive(Clone, Copy, Debug, PartialEq, Eq)]
 pub enum SourceKind {
@@ -49,6 +50,7 @@ pub struct Monitor {
     runtime: tokio::runtime::Runtime,
     render_thread: Option<JoinHandle<()>>,
     panels: Option<Panels>,
+    _sources: SourceSet,
     /// The hub whose control handle points at this monitor's render loop.
     hub: Option<Arc<Hub>>,
 }
@@ -72,7 +74,8 @@ impl Monitor {
         });
         let fps = opts.fps.unwrap_or(cfg.display.fps);
         // a config that cannot be used fails here, before anything runs
-        let live = LiveConfig::from_config(cfg, matches!(source, SourceKind::Fake))?;
+        let fake = source == SourceKind::Fake;
+        let live = LiveConfig::from_config(cfg, fake)?;
         if let Some(h) = &hub {
             h.power_config(crate::power::PowerInit {
                 power: cfg.power.clone(),
@@ -123,31 +126,25 @@ impl Monitor {
                 });
                 Some(key_tx)
             }
-            SourceKind::K8s => {
-                spawn_k8s_sources(&runtime, cfg, ctx.clone());
-                None
-            }
+            SourceKind::K8s => None,
         };
-
-        // The fake source produces its own electricity events; every other
-        // source mode polls the real APIs.
-        if !matches!(source, SourceKind::Fake) {
-            spawn_energy_sources(&runtime, cfg, &ctx);
-            spawn_external_sources(&runtime, cfg, &ctx);
-        }
-        // GIFs are pasted links, real in every source mode.
-        spawn_gif_source(&runtime, cfg, &ctx);
-        let sen_demand = spawn_sen_source(&runtime, cfg, &ctx, matches!(source, SourceKind::Fake));
-        // The globe's map is decoded on first use; do it now, off the render
-        // threads, when a screen will draw the globe (sen falls back to it).
-        if cfg.uses_role(Role::Iss) || cfg.uses_role(Role::Sen) {
-            let warm = std::thread::Builder::new()
-                .name("globe-warm".into())
-                .spawn(rackscreen_render::globe::warm);
-            if let Err(e) = warm {
-                tracing::debug!("globe warm-up thread: {e}");
+        // The fake source stands in for the rest, but GIFs are pasted links
+        // and SEN is a stream: they run in every mode.
+        let (sen_demand, sen_wanted) = tokio::sync::watch::channel(false);
+        let mut sources = SourceSet::new(
+            runtime.handle().clone(),
+            tx.clone(),
+            shutdown.clone(),
+            Launcher::new(fake, sen_wanted).into_launch(),
+        );
+        if !fake {
+            for what in sources::incomplete(cfg) {
+                tracing::warn!("{what}");
             }
         }
+        rackscreen_sources::sen::set_fps(cfg.sen.fps);
+        sources.start_missing(&sources::wanted(cfg, fake, &[]));
+        warm_globe(cfg, &[]);
 
         // displays
         let panels = open_panels(cfg, opts.sim, opts.sim_grid, key_tx)?;
@@ -196,6 +193,7 @@ impl Monitor {
             runtime,
             render_thread: Some(render_thread),
             panels: Some(panels),
+            _sources: sources,
             hub,
         })
     }
@@ -244,332 +242,19 @@ impl Drop for Monitor {
     }
 }
 
-/// The SEN live stream, when a screen has the `sen` role. It idles until the
-/// render loop raises the returned demand flag; the simulator plays a
-/// recorded segment in place of the stream.
-fn spawn_sen_source(
-    runtime: &tokio::runtime::Runtime,
-    cfg: &Config,
-    ctx: &SourceCtx,
-    fake: bool,
-) -> Option<tokio::sync::watch::Sender<bool>> {
-    if !cfg.uses_role(Role::Sen) {
-        return None;
-    }
-    let feed = if fake {
-        rackscreen_sources::sen::Feed::Loop(rackscreen_sources::fake::SEN_DEMO_SEGMENT)
-    } else {
-        rackscreen_sources::sen::Feed::Live
-    };
-    rackscreen_sources::sen::set_fps(cfg.sen.fps);
-    let (tx, rx) = tokio::sync::watch::channel(false);
-    runtime.spawn(rackscreen_sources::sen::run_sen(feed, ctx.clone(), rx));
-    Some(tx)
-}
-
-/// Download and decode the GIFs the screens show, if any.
-fn spawn_gif_source(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
-    let gifs: Vec<rackscreen_sources::gif::GifSpec> = cfg
-        .used_gifs()
-        .into_iter()
-        .map(|(index, name, url)| rackscreen_sources::gif::GifSpec { index, name, url })
-        .collect();
-    if gifs.is_empty() {
-        return;
-    }
-    let dir = crate::config::gif_cache_dir().unwrap_or_else(|| {
-        let d = std::env::temp_dir().join("rackscreen-gifs");
-        tracing::warn!("no home directory; caching GIFs in {}", d.display());
-        d
-    });
-    tracing::info!("{} GIFs, cache {}", gifs.len(), dir.display());
-    // under sudo the cache is the invoking user's, so the files are theirs
-    let owner = crate::config::sudo_user().map(|u| (u.uid.as_raw(), u.gid.as_raw()));
-    let cache = rackscreen_sources::gif::GifCache { dir, owner };
-    runtime.spawn(rackscreen_sources::gif::run_gifs(gifs, cache, ctx.clone()));
-}
-
-/// Electricity Maps. It is independent of the cluster, so it runs whenever
-/// the source is not the fake one.
-fn spawn_energy_sources(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
-    if cfg.electricity.enabled && !cfg.electricity.token.is_empty() {
-        let ecfg = rackscreen_sources::electricity::ElectricityConfig {
-            zone: cfg.electricity.zone.clone(),
-            token: cfg.electricity.token.clone(),
-            poll_secs: cfg.electricity.poll_secs,
-        };
-        runtime.spawn(rackscreen_sources::electricity::run_electricity(
-            ecfg,
-            ctx.clone(),
-        ));
-    } else if cfg.electricity.enabled {
-        tracing::warn!("electricity enabled but no token set; electricity screens stay on no-data");
-    }
-}
-
-/// The token file the Spotify source reads, when Spotify is on and has a
-/// client ID. The source starts even before a login exists and picks one
-/// up once the web UI writes it.
-fn spotify_token_path(cfg: &Config) -> Option<std::path::PathBuf> {
-    if !cfg.spotify.enabled {
-        return None;
-    }
-    if cfg.spotify.client_id.trim().is_empty() {
-        tracing::warn!("spotify enabled but no client id set; add one in the web UI");
-        return None;
-    }
-    let path = crate::spotify::token_path();
-    if path.is_none() {
-        tracing::warn!("spotify: no home directory for the token file");
-    }
-    path
-}
-
-/// The printer source's settings, when the printer is set up. Cloud mode
-/// starts before a login exists and picks one up once the web UI writes it.
-fn bambu_config(cfg: &Config) -> Option<rackscreen_sources::bambu::BambuConfig> {
-    use crate::config::BambuMode;
-    use rackscreen_sources::bambu::BambuConfig;
-    if !cfg.bambu.ready() {
-        return None;
-    }
-    let b = &cfg.bambu;
-    match b.mode {
-        BambuMode::Lan => Some(BambuConfig::lan(
-            &b.host,
-            &b.serial,
-            &b.access_code,
-            crate::bambu::pin_path(),
-        )),
-        BambuMode::Cloud => match crate::bambu::token_path() {
-            Some(path) => Some(BambuConfig::cloud(&b.serial, path)),
-            None => {
-                tracing::warn!("bambu: no home directory for the login's token file");
-                None
-            }
-        },
-    }
-}
-
-/// Sky and GitHub sources: public APIs and local maths, independent of the cluster.
-fn spawn_external_sources(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
-    if cfg.uses_role(Role::PortWatch) {
-        runtime.spawn(rackscreen_sources::portwatch::run_portwatch(
-            rackscreen_sources::portwatch::PortWatchConfig {
-                poll_secs: cfg.portwatch.effective_poll_secs(),
-            },
-            ctx.clone(),
-        ));
-    }
-    if cfg.ai_models.ready() {
-        runtime.spawn(rackscreen_sources::ai_models::run_ai_models(
-            rackscreen_sources::ai_models::AiModelsConfig {
-                api_key: cfg.ai_models.api_key.trim().to_string(),
-                poll_secs: cfg.ai_models.effective_poll_secs(),
-            },
-            ctx.clone(),
-        ));
-    } else if cfg.ai_models.enabled {
-        tracing::warn!("ai_models enabled but no api_key set; ai-models screen stays on set-token");
-    }
-    if cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty() {
-        runtime.spawn(rackscreen_sources::jellyfin::run_jellyfin(
-            rackscreen_sources::jellyfin::JellyfinConfig {
-                url: cfg.jellyfin.url.trim().to_string(),
-                api_key: cfg.jellyfin.api_key.clone(),
-                poll_secs: cfg.jellyfin.poll_secs,
-            },
-            ctx.clone(),
-        ));
-    } else if cfg.jellyfin.enabled {
-        tracing::warn!("jellyfin enabled but no url set; the role says Check config");
-    }
-    if let Some(bambu) = bambu_config(cfg) {
-        runtime.spawn(rackscreen_sources::bambu::run_bambu(bambu, ctx.clone()));
-    } else if cfg.bambu.enabled {
-        tracing::warn!("bambu enabled but not set up; the role says Check config");
-    }
-    let ha = cfg.used_ha();
-    if cfg.homeassistant.ready() && !ha.is_empty() {
-        runtime.spawn(rackscreen_sources::homeassistant::run_homeassistant(
-            rackscreen_sources::homeassistant::HaConfig {
-                url: cfg.homeassistant.url.trim().to_string(),
-                token: cfg.homeassistant.token.trim().to_string(),
-                poll_secs: cfg.homeassistant.poll_secs,
-                entities: ha
-                    .into_iter()
-                    .map(|(index, e)| rackscreen_sources::homeassistant::HaQuery {
-                        index,
-                        entity: e.entity.trim().to_string(),
-                        attribute: Some(e.attribute.trim().to_string()).filter(|a| !a.is_empty()),
-                        unit: Some(e.unit.trim().to_string()).filter(|u| !u.is_empty()),
-                    })
-                    .collect(),
-            },
-            ctx.clone(),
-        ));
-    } else if cfg.homeassistant.enabled && !cfg.homeassistant.ready() {
-        tracing::warn!(
-            "homeassistant enabled but url or token missing; its roles say Check config"
-        );
-    }
-    if let Some(token_path) = spotify_token_path(cfg) {
-        runtime.spawn(rackscreen_sources::spotify::run_spotify(
-            rackscreen_sources::spotify::SpotifyConfig {
-                client_id: cfg.spotify.client_id.trim().to_string(),
-                token_path,
-            },
-            ctx.clone(),
-        ));
-    }
-    let location = cfg.location();
-    let needs_location = cfg.weather.enabled || cfg.rain.enabled || cfg.iss.enabled;
-    let Some((lat, lon)) = location else {
-        if needs_location {
-            tracing::warn!("weather/rain/iss enabled but no location set; sky screens show a pin");
-        }
-        if cfg.github.enabled {
-            spawn_github(runtime, cfg, ctx);
-        }
+/// The globe's map is decoded on first use; do it now, off the render
+/// threads, when a screen will draw the globe (sen falls back to it).
+fn warm_globe(cfg: &Config, held: &[Role]) {
+    let draws = |r| cfg.uses_role(r) || held.contains(&r);
+    if !draws(Role::Iss) && !draws(Role::Sen) {
         return;
-    };
-    // sun and moon cost nothing and every sky role wants them
-    runtime.spawn(rackscreen_sources::astro::run_astro(lat, lon, ctx.clone()));
-    if cfg.weather.enabled {
-        runtime.spawn(rackscreen_sources::open_meteo::run_weather(
-            rackscreen_sources::open_meteo::WeatherConfig {
-                lat,
-                lon,
-                poll_secs: cfg.weather.poll_secs,
-            },
-            ctx.clone(),
-        ));
-    }
-    if cfg.rain.enabled {
-        runtime.spawn(rackscreen_sources::buienradar::run_rain(
-            rackscreen_sources::buienradar::RainConfig {
-                lat,
-                lon,
-                poll_secs: cfg.rain.poll_secs,
-            },
-            ctx.clone(),
-        ));
-    }
-    if cfg.iss.enabled {
-        runtime.spawn(rackscreen_sources::iss::run_iss(
-            rackscreen_sources::iss::IssConfig {
-                lat,
-                lon,
-                min_elevation: cfg.iss.min_elevation,
-                cache: crate::play::state_dir()
-                    .map(|d| rackscreen_sources::iss::tle_cache_path_in(&d)),
-            },
-            ctx.clone(),
-        ));
-    }
-    if cfg.github.enabled {
-        spawn_github(runtime, cfg, ctx);
     }
-}
-
-fn spawn_github(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: &SourceCtx) {
-    if cfg.github.token.is_empty() {
-        tracing::warn!("github enabled but no token set; gh-activity stays on the key icon");
-        return;
+    let warm = std::thread::Builder::new()
+        .name("globe-warm".into())
+        .spawn(rackscreen_render::globe::warm);
+    if let Err(e) = warm {
+        tracing::debug!("globe warm-up thread: {e}");
     }
-    runtime.spawn(rackscreen_sources::github::run_github(
-        rackscreen_sources::github::GithubConfig {
-            token: cfg.github.token.clone(),
-            poll_secs: cfg.github.poll_secs,
-            ci_repos: cfg.github.ci_repos.clone(),
-        },
-        ctx.clone(),
-    ));
-}
-
-fn spawn_k8s_sources(runtime: &tokio::runtime::Runtime, cfg: &Config, ctx: SourceCtx) {
-    let kubeconfig = expand_home(&cfg.k8s.kubeconfig);
-    let cfg2 = cfg.clone();
-    runtime.spawn(async move {
-        let client = match rackscreen_sources::k8s::make_client(&kubeconfig).await {
-            Ok(c) => c,
-            Err(e) => {
-                tracing::error!("kubernetes client: {e:#}");
-                return;
-            }
-        };
-        tokio::spawn(rackscreen_sources::k8s::run_pod_watch(
-            client.clone(),
-            ctx.clone(),
-        ));
-        tokio::spawn(rackscreen_sources::k8s::run_node_watch(
-            client.clone(),
-            ctx.clone(),
-        ));
-        let prom = rackscreen_sources::prometheus::PromConfig {
-            namespace: cfg2.prometheus.namespace.clone(),
-            service: cfg2.prometheus.service.clone(),
-            port: cfg2.prometheus.port,
-            poll_secs: cfg2.prometheus.poll_secs,
-            ignore_alerts: cfg2.prometheus.ignore_alerts.clone(),
-        };
-        tokio::spawn(rackscreen_sources::prometheus::run_prometheus(
-            client.clone(),
-            prom,
-            ctx.clone(),
-        ));
-        if cfg2.argocd.enabled {
-            tokio::spawn(rackscreen_sources::argocd::run_argocd(
-                client.clone(),
-                rackscreen_sources::argocd::ArgoConfig {
-                    namespace: cfg2.argocd.namespace.clone(),
-                },
-                ctx.clone(),
-            ));
-        }
-        if cfg2.qbittorrent.enabled {
-            let q = rackscreen_sources::qbittorrent::QbitConfig {
-                namespace: cfg2.qbittorrent.namespace.clone(),
-                service: cfg2.qbittorrent.service.clone(),
-                port: cfg2.qbittorrent.port,
-                user: cfg2.qbittorrent.user.clone(),
-                pass: cfg2.qbittorrent.pass.clone(),
-                poll_secs: cfg2.qbittorrent.poll_secs,
-            };
-            tokio::spawn(rackscreen_sources::qbittorrent::run_qbittorrent(
-                client.clone(),
-                q,
-                ctx.clone(),
-            ));
-        }
-        if cfg2.media.keyed() {
-            let app = |kind, a: &crate::config::ArrCfg| rackscreen_sources::arr::ArrApp {
-                kind,
-                service: a.service.clone(),
-                port: a.port,
-                api_key: a.api_key.trim().to_string(),
-            };
-            let apps: Vec<rackscreen_sources::arr::ArrApp> = [
-                app(rackscreen_sources::arr::ArrKind::Radarr, &cfg2.media.radarr),
-                app(rackscreen_sources::arr::ArrKind::Sonarr, &cfg2.media.sonarr),
-                app(rackscreen_sources::arr::ArrKind::Lidarr, &cfg2.media.lidarr),
-            ]
-            .into_iter()
-            .filter(|a| !a.api_key.is_empty())
-            .collect();
-            tokio::spawn(rackscreen_sources::arr::run_arr(
-                client,
-                rackscreen_sources::arr::ArrConfig {
-                    namespace: cfg2.media.namespace.clone(),
-                    apps,
-                    poll_secs: 10,
-                },
-                ctx,
-            ));
-        } else if cfg2.media.enabled {
-            tracing::warn!("media enabled but no arr api key set; the media card shows the qBittorrent torrent");
-        }
-    });
 }
 
 /// Resolves on SIGINT, SIGTERM (systemd stop/restart) or when the render loop
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index 1e47c26..e8d4b86 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -288,9 +288,8 @@ pub struct RenderLoop {
     pub control_rx: Receiver<Control>,
     /// Where the status snapshot goes and the live frames come from.
     pub hub: Option<Arc<Hub>>,
-    /// Raised while the SEN stream should run (`Model::sen_wanted`); `None`
-    /// when no screen has the role.
-    pub sen_demand: Option<tokio::sync::watch::Sender<bool>>,
+    /// Raised while the SEN stream should run (`Model::sen_wanted`).
+    pub sen_demand: tokio::sync::watch::Sender<bool>,
 }
 
 /// How often the Spotify token file is looked for, so a login made in
@@ -525,11 +524,10 @@ impl RenderLoop {
             // so none starts on the tick the night fade begins.
             model.set_night_day(phase == NightPhase::Day);
             model.tick(now);
-            if let Some(demand) = &self.sen_demand {
-                // only by day and with the roles on the panels
-                let want = phase == NightPhase::Day && pattern.is_none() && model.sen_wanted(now);
-                demand.send_if_modified(|on| std::mem::replace(on, want) != want);
-            }
+            // only by day and with the roles on the panels
+            let want = phase == NightPhase::Day && pattern.is_none() && model.sen_wanted(now);
+            self.sen_demand
+                .send_if_modified(|on| std::mem::replace(on, want) != want);
             if let Some(hub) = &self.hub {
                 if tick_now >= next_status {
                     let t = tick_now;
diff --git a/crates/app/src/sources.rs b/crates/app/src/sources.rs
index ad2169e..6717c18 100644
--- a/crates/app/src/sources.rs
+++ b/crates/app/src/sources.rs
@@ -1,3 +1,570 @@
+//! The data sources of a running monitor: which ones a config asks for, and
+//! starting and stopping only those that changed when it is edited.
+
+use std::collections::HashSet;
+use std::future::Future;
+use std::path::{Path, PathBuf};
+use std::pin::Pin;
+use std::sync::Arc;
+use std::time::Duration;
+
+use rackscreen_core::source_id::SourceId;
+use rackscreen_core::theme::Role;
+use rackscreen_sources::{
+    ai_models, argocd, arr, astro, bambu, buienradar, electricity, gif, github, homeassistant, iss,
+    jellyfin, k8s, open_meteo, portwatch, prometheus, qbittorrent, sen, spotify, EventTx,
+    SourceCtx,
+};
+use tokio::sync::{watch, OnceCell, Semaphore};
+use tokio::task::JoinHandle;
+use tokio_util::sync::CancellationToken;
+
+use crate::config::{expand_home, ArrCfg, BambuMode, Config};
+
+/// How long a stopped source gets to end by itself before it is aborted.
+const STOP_WAIT: Duration = Duration::from_secs(2);
+
+/// One source and the settings it runs with. The cluster's sources carry the
+/// kubeconfig's path.
+#[derive(Clone, Debug, PartialEq)]
+pub enum Spec {
+    Pods(PathBuf),
+    Nodes(PathBuf),
+    Prometheus(PathBuf, prometheus::PromConfig),
+    ArgoCd(PathBuf, argocd::ArgoConfig),
+    QBittorrent(PathBuf, qbittorrent::QbitConfig),
+    Arr(PathBuf, arr::ArrConfig),
+    Electricity(electricity::ElectricityConfig),
+    PortWatch(portwatch::PortWatchConfig),
+    AiModels(ai_models::AiModelsConfig),
+    Jellyfin(jellyfin::JellyfinConfig),
+    Bambu(bambu::BambuConfig),
+    HomeAssistant(homeassistant::HaConfig),
+    Spotify(spotify::SpotifyConfig),
+    Astro { lat: f64, lon: f64 },
+    Weather(open_meteo::WeatherConfig),
+    Rain(buienradar::RainConfig),
+    Iss(iss::IssConfig),
+    Github(github::GithubConfig),
+    Sen,
+    Gif(gif::GifSpec),
+}
+
+impl Spec {
+    pub fn id(&self) -> SourceId {
+        match self {
+            Spec::Pods(_) => SourceId::Pods,
+            Spec::Nodes(_) => SourceId::Nodes,
+            Spec::Prometheus(..) => SourceId::Prometheus,
+            Spec::ArgoCd(..) => SourceId::ArgoCd,
+            Spec::QBittorrent(..) => SourceId::QBittorrent,
+            Spec::Arr(..) => SourceId::Arr,
+            Spec::Electricity(_) => SourceId::Electricity,
+            Spec::PortWatch(_) => SourceId::PortWatch,
+            Spec::AiModels(_) => SourceId::AiModels,
+            Spec::Jellyfin(_) => SourceId::Jellyfin,
+            Spec::Bambu(_) => SourceId::Bambu,
+            Spec::HomeAssistant(_) => SourceId::HomeAssistant,
+            Spec::Spotify(_) => SourceId::Spotify,
+            Spec::Astro { .. } => SourceId::Astro,
+            Spec::Weather(_) => SourceId::Weather,
+            Spec::Rain(_) => SourceId::Rain,
+            Spec::Iss(_) => SourceId::Iss,
+            Spec::Github(_) => SourceId::Github,
+            Spec::Sen => SourceId::Sen,
+            Spec::Gif(g) => SourceId::Gif(g.index),
+        }
+    }
+
+    /// A source running with `self` does what `new` asks for.
+    fn covers(&self, new: &Spec) -> bool {
+        match (self, new) {
+            // the name is only for the log
+            (Spec::Gif(a), Spec::Gif(b)) => a.index == b.index && a.url == b.url,
+            _ => self == new,
+        }
+    }
+
+    /// What `self` sent still holds under `new`. Home Assistant's entities
+    /// are moved one by one (`Model::renumber`), so only another server or
+    /// login voids them.
+    fn keeps_data(&self, new: &Spec) -> bool {
+        matches!((self, new), (Spec::HomeAssistant(a), Spec::HomeAssistant(b))
+            if a.url == b.url && a.token == b.token)
+    }
+}
+
+/// The sources `cfg` asks for, in start order. `held` are widgets shown for
+/// a while outside the loops. With `fake` the simulated source stands in for
+/// everything but GIFs and the SEN stream.
+pub fn wanted(cfg: &Config, fake: bool, held: &[Role]) -> Vec<Spec> {
+    let mut roles: HashSet<Role> = cfg
+        .screens
+        .iter()
+        .filter_map(|s| cfg.screen_roles(s).ok())
+        .flatten()
+        .collect();
+    roles.extend(held);
+    let mut out = Vec::new();
+    if !fake {
+        cluster_specs(cfg, &mut out);
+        public_specs(cfg, &roles, &mut out);
+        located_specs(cfg, &mut out);
+    }
+    for (i, g) in cfg.gifs.iter().enumerate() {
+        let index = i as u16;
+        if roles.contains(&Role::Gif(index)) {
+            out.push(Spec::Gif(gif::GifSpec {
+                index,
+                name: g.name.clone(),
+                url: g.url.clone(),
+            }));
+        }
+    }
+    if roles.contains(&Role::Sen) {
+        out.push(Spec::Sen);
+    }
+    out
+}
+
+fn cluster_specs(cfg: &Config, out: &mut Vec<Spec>) {
+    let at = expand_home(&cfg.k8s.kubeconfig);
+    out.push(Spec::Pods(at.clone()));
+    out.push(Spec::Nodes(at.clone()));
+    let p = &cfg.prometheus;
+    out.push(Spec::Prometheus(
+        at.clone(),
+        prometheus::PromConfig {
+            namespace: p.namespace.clone(),
+            service: p.service.clone(),
+            port: p.port,
+            poll_secs: p.poll_secs,
+            ignore_alerts: p.ignore_alerts.clone(),
+        },
+    ));
+    if cfg.argocd.enabled {
+        out.push(Spec::ArgoCd(
+            at.clone(),
+            argocd::ArgoConfig {
+                namespace: cfg.argocd.namespace.clone(),
+            },
+        ));
+    }
+    if cfg.qbittorrent.enabled {
+        let q = &cfg.qbittorrent;
+        out.push(Spec::QBittorrent(
+            at.clone(),
+            qbittorrent::QbitConfig {
+                namespace: q.namespace.clone(),
+                service: q.service.clone(),
+                port: q.port,
+                user: q.user.clone(),
+                pass: q.pass.clone(),
+                poll_secs: q.poll_secs,
+            },
+        ));
+    }
+    if cfg.media.keyed() {
+        let app = |kind, a: &ArrCfg| arr::ArrApp {
+            kind,
+            service: a.service.clone(),
+            port: a.port,
+            api_key: a.api_key.trim().to_string(),
+        };
+        let apps = [
+            app(arr::ArrKind::Radarr, &cfg.media.radarr),
+            app(arr::ArrKind::Sonarr, &cfg.media.sonarr),
+            app(arr::ArrKind::Lidarr, &cfg.media.lidarr),
+        ];
+        out.push(Spec::Arr(
+            at,
+            arr::ArrConfig {
+                namespace: cfg.media.namespace.clone(),
+                apps: apps.into_iter().filter(|a| !a.api_key.is_empty()).collect(),
+                poll_secs: 10,
+            },
+        ));
+    }
+}
+
+/// Sources that need neither the cluster nor the rack's location.
+fn public_specs(cfg: &Config, roles: &HashSet<Role>, out: &mut Vec<Spec>) {
+    if cfg.electricity.enabled && !cfg.electricity.token.is_empty() {
+        out.push(Spec::Electricity(electricity::ElectricityConfig {
+            zone: cfg.electricity.zone.clone(),
+            token: cfg.electricity.token.clone(),
+            poll_secs: cfg.electricity.poll_secs,
+        }));
+    }
+    if roles.contains(&Role::PortWatch) {
+        out.push(Spec::PortWatch(portwatch::PortWatchConfig {
+            poll_secs: cfg.portwatch.effective_poll_secs(),
+        }));
+    }
+    if cfg.ai_models.ready() {
+        out.push(Spec::AiModels(ai_models::AiModelsConfig {
+            api_key: cfg.ai_models.api_key.trim().to_string(),
+            poll_secs: cfg.ai_models.effective_poll_secs(),
+        }));
+    }
+    if cfg.jellyfin.enabled && !cfg.jellyfin.url.trim().is_empty() {
+        out.push(Spec::Jellyfin(jellyfin::JellyfinConfig {
+            url: cfg.jellyfin.url.trim().to_string(),
+            api_key: cfg.jellyfin.api_key.clone(),
+            poll_secs: cfg.jellyfin.poll_secs,
+        }));
+    }
+    out.extend(bambu_spec(cfg));
+    let entities: Vec<homeassistant::HaQuery> = cfg
+        .homeassistant
+        .entities
+        .iter()
+        .enumerate()
+        .map(|(i, e)| (i as u16, e))
+        .filter(|(i, _)| roles.contains(&Role::Ha(*i)))
+        .map(|(index, e)| homeassistant::HaQuery {
+            index,
+            entity: e.entity.trim().to_string(),
+            attribute: Some(e.attribute.trim().to_string()).filter(|a| !a.is_empty()),
+            unit: Some(e.unit.trim().to_string()).filter(|u| !u.is_empty()),
+        })
+        .collect();
+    if cfg.homeassistant.ready() && !entities.is_empty() {
+        out.push(Spec::HomeAssistant(homeassistant::HaConfig {
+            url: cfg.homeassistant.url.trim().to_string(),
+            token: cfg.homeassistant.token.trim().to_string(),
+            poll_secs: cfg.homeassistant.poll_secs,
+            entities,
+        }));
+    }
+    // starts even before a login exists and picks one up once the web UI
+    // writes it
+    if cfg.spotify.enabled && !cfg.spotify.client_id.trim().is_empty() {
+        out.extend(crate::spotify::token_path().map(|token_path| {
+            Spec::Spotify(spotify::SpotifyConfig {
+                client_id: cfg.spotify.client_id.trim().to_string(),
+                token_path,
+            })
+        }));
+    }
+    if cfg.github.enabled && !cfg.github.token.is_empty() {
+        out.push(Spec::Github(github::GithubConfig {
+            token: cfg.github.token.clone(),
+            poll_secs: cfg.github.poll_secs,
+            ci_repos: cfg.github.ci_repos.clone(),
+        }));
+    }
+}
+
+/// Cloud mode starts before a login exists and picks one up once the web UI
+/// writes it.
+fn bambu_spec(cfg: &Config) -> Option<Spec> {
+    let b = &cfg.bambu;
+    if !b.ready() {
+        return None;
+    }
+    Some(Spec::Bambu(match b.mode {
+        BambuMode::Lan => {
+            bambu::BambuConfig::lan(&b.host, &b.serial, &b.access_code, crate::bambu::pin_path())
+        }
+        BambuMode::Cloud => bambu::BambuConfig::cloud(&b.serial, crate::bambu::token_path()?),
+    }))
+}
+
+fn located_specs(cfg: &Config, out: &mut Vec<Spec>) {
+    let Some((lat, lon)) = cfg.location() else {
+        return;
+    };
+    // sun and moon cost nothing and every sky role wants them
+    out.push(Spec::Astro { lat, lon });
+    if cfg.weather.enabled {
+        out.push(Spec::Weather(open_meteo::WeatherConfig {
+            lat,
+            lon,
+            poll_secs: cfg.weather.poll_secs,
+        }));
+    }
+    if cfg.rain.enabled {
+        out.push(Spec::Rain(buienradar::RainConfig {
+            lat,
+            lon,
+            poll_secs: cfg.rain.poll_secs,
+        }));
+    }
+    if cfg.iss.enabled {
+        out.push(Spec::Iss(iss::IssConfig {
+            lat,
+            lon,
+            min_elevation: cfg.iss.min_elevation,
+            cache: crate::play::state_dir().map(|d| iss::tle_cache_path_in(&d)),
+        }));
+    }
+}
+
+/// What is switched on but cannot run yet, for the log.
+pub fn incomplete(cfg: &Config) -> Vec<&'static str> {
+    let mut out = Vec::new();
+    let mut say = |when: bool, what| {
+        if when {
+            out.push(what);
+        }
+    };
+    say(
+        cfg.electricity.enabled && cfg.electricity.token.is_empty(),
+        "electricity enabled but no token set; electricity screens stay on no-data",
+    );
+    say(
+        cfg.ai_models.enabled && !cfg.ai_models.ready(),
+        "ai_models enabled but no api_key set; ai-models screen stays on set-token",
+    );
+    say(
+        cfg.jellyfin.enabled && cfg.jellyfin.url.trim().is_empty(),
+        "jellyfin enabled but no url set; the role says Check config",
+    );
+    say(
+        cfg.bambu.enabled && bambu_spec(cfg).is_none(),
+        "bambu enabled but not set up; the role says Check config",
+    );
+    say(
+        cfg.homeassistant.enabled && !cfg.homeassistant.ready(),
+        "homeassistant enabled but url or token missing; its roles say Check config",
+    );
+    say(
+        cfg.spotify.enabled && cfg.spotify.client_id.trim().is_empty(),
+        "spotify enabled but no client id set; add one in the web UI",
+    );
+    say(
+        cfg.github.enabled && cfg.github.token.is_empty(),
+        "github enabled but no token set; gh-activity stays on the key icon",
+    );
+    say(
+        cfg.media.enabled && !cfg.media.keyed(),
+        "media enabled but no arr api key set; the media card shows the qBittorrent torrent",
+    );
+    say(
+        (cfg.weather.enabled || cfg.rain.enabled || cfg.iss.enabled) && cfg.location().is_none(),
+        "weather/rain/iss enabled but no location set; sky screens show a pin",
+    );
+    out
+}
+
+pub type Task = Pin<Box<dyn Future<Output = ()> + Send>>;
+
+/// Turns a `Spec` into the task that runs it. Tests use their own.
+pub type Launch = Box<dyn FnMut(&Spec, SourceCtx) -> Task + Send>;
+
+struct Running {
+    spec: Spec,
+    stop: CancellationToken,
+    task: JoinHandle<()>,
+}
+
+/// The running sources. Every one has its own token, a child of the
+/// monitor's, so it can be stopped alone.
+pub struct SourceSet {
+    runtime: tokio::runtime::Handle,
+    tx: EventTx,
+    shutdown: CancellationToken,
+    launch: Launch,
+    running: Vec<Running>,
+}
+
+impl SourceSet {
+    pub fn new(
+        runtime: tokio::runtime::Handle,
+        tx: EventTx,
+        shutdown: CancellationToken,
+        launch: Launch,
+    ) -> SourceSet {
+        SourceSet {
+            runtime,
+            tx,
+            shutdown,
+            launch,
+            running: Vec::new(),
+        }
+    }
+
+    /// Stop every source `wanted` does not have, or has with other settings,
+    /// and wait until they sent their last event. Returns those whose data
+    /// no longer holds. Call `start_missing` once the model has let go of it.
+    ///
+    /// Blocks; not for a thread that runs a tokio runtime.
+    pub fn stop_unwanted(&mut self, wanted: &[Spec]) -> Vec<SourceId> {
+        let (keep, gone): (Vec<_>, Vec<_>) = std::mem::take(&mut self.running)
+            .into_iter()
+            .partition(|r| {
+                // one that ended by itself (no cluster to talk to) is tried
+                // again; a GIF is done once it is decoded
+                let ended = r.task.is_finished() && !matches!(r.spec, Spec::Gif(_));
+                !ended && wanted.iter().any(|w| r.spec.covers(w))
+            });
+        self.running = keep;
+        for r in &gone {
+            r.stop.cancel();
+        }
+        let mut forget = Vec::new();
+        self.runtime.block_on(async {
+            let deadline = tokio::time::Instant::now() + STOP_WAIT;
+            for mut r in gone {
+                let id = r.spec.id();
+                if tokio::time::timeout_at(deadline, &mut r.task)
+                    .await
+                    .is_err()
+                {
+                    tracing::debug!("{id:?} did not stop in time; aborted");
+                    r.task.abort();
+                    let _ = r.task.await;
+                }
+                if !wanted.iter().any(|w| w.id() == id && r.spec.keeps_data(w)) {
+                    forget.push(id);
+                }
+            }
+        });
+        forget
+    }
+
+    /// Start the sources of `wanted` that do not run yet.
+    pub fn start_missing(&mut self, wanted: &[Spec]) {
+        for spec in wanted {
+            if self.running.iter().any(|r| r.spec.covers(spec)) {
+                continue;
+            }
+            let stop = self.shutdown.child_token();
+            let ctx = SourceCtx {
+                tx: self.tx.clone(),
+                shutdown: stop.clone(),
+            };
+            tracing::debug!("source {:?} starts", spec.id());
+            let task = self.runtime.spawn((self.launch)(spec, ctx));
+            self.running.push(Running {
+                spec: spec.clone(),
+                stop,
+                task,
+            });
+        }
+    }
+
+    pub fn ids(&self) -> Vec<SourceId> {
+        self.running.iter().map(|r| r.spec.id()).collect()
+    }
+}
+
+/// The real sources.
+pub struct Launcher {
+    fake: bool,
+    sen_demand: watch::Receiver<bool>,
+    /// One GIF is loaded and decoded at a time.
+    gif_lock: Arc<Semaphore>,
+    /// The client all cluster sources share, made by the first; `None` in
+    /// the cell when that failed.
+    cluster: Option<(PathBuf, Arc<OnceCell<Option<k8s::KubeClient>>>)>,
+}
+
+impl Launcher {
+    pub fn new(fake: bool, sen_demand: watch::Receiver<bool>) -> Launcher {
+        Launcher {
+            fake,
+            sen_demand,
+            gif_lock: Arc::new(Semaphore::new(1)),
+            cluster: None,
+        }
+    }
+
+    pub fn into_launch(mut self) -> Launch {
+        Box::new(move |spec, ctx| self.task(spec, ctx))
+    }
+
+    fn task(&mut self, spec: &Spec, ctx: SourceCtx) -> Task {
+        match spec.clone() {
+            Spec::Pods(at) => self.on_cluster(at, ctx, k8s::run_pod_watch),
+            Spec::Nodes(at) => self.on_cluster(at, ctx, k8s::run_node_watch),
+            Spec::Prometheus(at, c) => self.on_cluster(at, ctx, move |client, ctx| {
+                prometheus::run_prometheus(client, c, ctx)
+            }),
+            Spec::ArgoCd(at, c) => self.on_cluster(at, ctx, move |client, ctx| {
+                argocd::run_argocd(client, c, ctx)
+            }),
+            Spec::QBittorrent(at, c) => self.on_cluster(at, ctx, move |client, ctx| {
+                qbittorrent::run_qbittorrent(client, c, ctx)
+            }),
+            Spec::Arr(at, c) => {
+                self.on_cluster(at, ctx, move |client, ctx| arr::run_arr(client, c, ctx))
+            }
+            Spec::Electricity(c) => Box::pin(electricity::run_electricity(c, ctx)),
+            Spec::PortWatch(c) => Box::pin(portwatch::run_portwatch(c, ctx)),
+            Spec::AiModels(c) => Box::pin(ai_models::run_ai_models(c, ctx)),
+            Spec::Jellyfin(c) => Box::pin(jellyfin::run_jellyfin(c, ctx)),
+            Spec::Bambu(c) => Box::pin(bambu::run_bambu(c, ctx)),
+            Spec::HomeAssistant(c) => Box::pin(homeassistant::run_homeassistant(c, ctx)),
+            Spec::Spotify(c) => Box::pin(spotify::run_spotify(c, ctx)),
+            Spec::Astro { lat, lon } => Box::pin(astro::run_astro(lat, lon, ctx)),
+            Spec::Weather(c) => Box::pin(open_meteo::run_weather(c, ctx)),
+            Spec::Rain(c) => Box::pin(buienradar::run_rain(c, ctx)),
+            Spec::Iss(c) => Box::pin(iss::run_iss(c, ctx)),
+            Spec::Github(c) => Box::pin(github::run_github(c, ctx)),
+            Spec::Sen => {
+                // the simulator plays a recorded segment in place of the stream
+                let feed = if self.fake {
+                    sen::Feed::Loop(rackscreen_sources::fake::SEN_DEMO_SEGMENT)
+                } else {
+                    sen::Feed::Live
+                };
+                Box::pin(sen::run_sen(feed, ctx, self.sen_demand.clone()))
+            }
+            Spec::Gif(g) => Box::pin(gif::run_gif(g, gif_cache(), self.gif_lock.clone(), ctx)),
+        }
+    }
+
+    fn client_cell(&mut self, kubeconfig: &Path) -> Arc<OnceCell<Option<k8s::KubeClient>>> {
+        match &self.cluster {
+            // the same file, and it did not fail
+            Some((at, cell)) if at == kubeconfig && !matches!(cell.get(), Some(None)) => {
+                cell.clone()
+            }
+            _ => {
+                let cell = Arc::new(OnceCell::new());
+                self.cluster = Some((kubeconfig.to_path_buf(), cell.clone()));
+                cell
+            }
+        }
+    }
+
+    fn on_cluster<F, Fut>(&mut self, kubeconfig: PathBuf, ctx: SourceCtx, run: F) -> Task
+    where
+        F: FnOnce(k8s::KubeClient, SourceCtx) -> Fut + Send + 'static,
+        Fut: Future<Output = ()> + Send + 'static,
+    {
+        let cell = self.client_cell(&kubeconfig);
+        Box::pin(async move {
+            let make = || async {
+                k8s::make_client(&kubeconfig)
+                    .await
+                    .inspect_err(|e| tracing::error!("kubernetes client: {e:#}"))
+                    .ok()
+            };
+            let client = tokio::select! {
+                _ = ctx.shutdown.cancelled() => return,
+                c = cell.get_or_init(make) => c.clone(),
+            };
+            if let Some(client) = client {
+                run(client, ctx).await;
+            }
+        })
+    }
+}
+
+fn gif_cache() -> gif::GifCache {
+    let dir = crate::config::gif_cache_dir().unwrap_or_else(|| {
+        let d = std::env::temp_dir().join("rackscreen-gifs");
+        tracing::warn!("no home directory; caching GIFs in {}", d.display());
+        d
+    });
+    // under sudo the cache is the invoking user's, so the files are theirs
+    let owner = crate::config::sudo_user().map(|u| (u.uid.as_raw(), u.gid.as_raw()));
+    gif::GifCache { dir, owner }
+}
+
 #[cfg(test)]
 mod tests {
     use super::*;
diff --git a/crates/app/tests/fps_60.rs b/crates/app/tests/fps_60.rs
index a350890..3854f21 100644
--- a/crates/app/tests/fps_60.rs
+++ b/crates/app/tests/fps_60.rs
@@ -174,7 +174,7 @@ fn four_screens_sustain_60fps_on_shared_spi_buses() {
         play_path: None,
         control_rx: ctrl_rx,
         hub: Some(hub.clone()),
-        sen_demand: None,
+        sen_demand: tokio::sync::watch::channel(false).0,
     };
 
     let rss_before = rss_mb();
diff --git a/crates/sources/src/ai_models.rs b/crates/sources/src/ai_models.rs
index aba8ff3..2648540 100644
--- a/crates/sources/src/ai_models.rs
+++ b/crates/sources/src/ai_models.rs
@@ -16,7 +16,7 @@ pub const BASE_URL: &str = "https://artificialanalysis.ai/api/v2/language/models
 const MAX_BYTES: usize = 4 * 1024 * 1024;
 const MAX_PAGES: u32 = 12;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct AiModelsConfig {
     pub api_key: String,
     pub poll_secs: u64,
diff --git a/crates/sources/src/argocd.rs b/crates/sources/src/argocd.rs
index 48f27e0..6a8b21b 100644
--- a/crates/sources/src/argocd.rs
+++ b/crates/sources/src/argocd.rs
@@ -14,7 +14,7 @@ use serde_json::Value;
 use crate::k8s::{LinkEdge, LINK_GRACE};
 use crate::SourceCtx;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct ArgoConfig {
     pub namespace: String,
 }
diff --git a/crates/sources/src/arr.rs b/crates/sources/src/arr.rs
index a2877cd..ca58a3f 100644
--- a/crates/sources/src/arr.rs
+++ b/crates/sources/src/arr.rs
@@ -37,7 +37,7 @@ impl ArrKind {
     }
 }
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct ArrApp {
     pub kind: ArrKind,
     pub service: String,
@@ -45,7 +45,7 @@ pub struct ArrApp {
     pub api_key: String,
 }
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct ArrConfig {
     pub namespace: String,
     /// Only apps with an API key.
diff --git a/crates/sources/src/bambu.rs b/crates/sources/src/bambu.rs
index 045ef1c..032b9b6 100644
--- a/crates/sources/src/bambu.rs
+++ b/crates/sources/src/bambu.rs
@@ -36,7 +36,7 @@ const PUSHALL_EVERY: Duration = Duration::from_secs(600);
 /// A full report is a few kilobytes; refuse anything absurd.
 const MAX_PACKET: usize = 1 << 20;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct BambuConfig {
     pub host: String,
     /// `PORT` on every printer; tests point it elsewhere.
diff --git a/crates/sources/src/buienradar.rs b/crates/sources/src/buienradar.rs
index 1a9baf4..88a9be4 100644
--- a/crates/sources/src/buienradar.rs
+++ b/crates/sources/src/buienradar.rs
@@ -10,7 +10,7 @@ use crate::electricity::{backoff_secs, HttpStatus};
 use crate::http::client;
 use crate::SourceCtx;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct RainConfig {
     pub lat: f64,
     pub lon: f64,
diff --git a/crates/sources/src/electricity.rs b/crates/sources/src/electricity.rs
index 8023acd..1c052c3 100644
--- a/crates/sources/src/electricity.rs
+++ b/crates/sources/src/electricity.rs
@@ -12,7 +12,7 @@ use crate::SourceCtx;
 
 const BASE: &str = "https://api.electricitymap.org/v3";
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct ElectricityConfig {
     pub zone: String,
     pub token: String,
diff --git a/crates/sources/src/gif.rs b/crates/sources/src/gif.rs
index b5a23d0..009d232 100644
--- a/crates/sources/src/gif.rs
+++ b/crates/sources/src/gif.rs
@@ -424,28 +424,12 @@ enum Failure {
     Final(anyhow::Error),
 }
 
-/// Fetch and decode every GIF the screens use, one task each. A GIF that
-/// fails to download is reported (`Event::GifFailed`) and tried again after
-/// `retry_delay`; one that does not decode is reported once and left.
-/// One GIF at a time is loaded and decoded, so the memory peak is one
-/// GIF's raw bytes and decode buffers.
-pub async fn run_gifs(gifs: Vec<GifSpec>, cache: GifCache, ctx: SourceCtx) {
-    let decode_lock = Arc::new(tokio::sync::Semaphore::new(1));
-    let tasks: Vec<_> = gifs
-        .into_iter()
-        .map(|spec| {
-            let ctx = ctx.clone();
-            let cache = cache.clone();
-            let lock = decode_lock.clone();
-            tokio::spawn(async move { run_one(spec, cache, lock, ctx).await })
-        })
-        .collect();
-    for t in tasks {
-        let _ = t.await;
-    }
-}
-
-async fn run_one(
+/// Fetch and decode one GIF. One that fails to download is reported
+/// (`Event::GifFailed`) and tried again after `retry_delay`; one that does
+/// not decode is reported once and left. The GIFs share `lock`, so one is
+/// loaded and decoded at a time and the memory peak is one GIF's raw bytes
+/// and decode buffers.
+pub async fn run_gif(
     spec: GifSpec,
     cache: GifCache,
     lock: Arc<tokio::sync::Semaphore>,
@@ -453,7 +437,11 @@ async fn run_one(
 ) {
     let mut failures = 0u32;
     loop {
-        let e = match load_and_decode(&spec, &cache, &lock).await {
+        let loaded = tokio::select! {
+            _ = ctx.shutdown.cancelled() => return,
+            r = load_and_decode(&spec, &cache, &lock) => r,
+        };
+        let e = match loaded {
             Ok(frames) => {
                 tracing::info!(
                     "gif:{}: {} frames, {:.1} s loop",
diff --git a/crates/sources/src/github.rs b/crates/sources/src/github.rs
index b08dbea..ccfdd34 100644
--- a/crates/sources/src/github.rs
+++ b/crates/sources/src/github.rs
@@ -30,7 +30,7 @@ const CI_RECENT_PUSH_SECS: i64 = 7 * 86_400;
 /// A repo that answers 404/403 is warned about this often.
 const CI_WARN_SECS: u64 = 3600;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct GithubConfig {
     pub token: String,
     pub poll_secs: u64,
diff --git a/crates/sources/src/homeassistant.rs b/crates/sources/src/homeassistant.rs
index 4fddee0..161cb85 100644
--- a/crates/sources/src/homeassistant.rs
+++ b/crates/sources/src/homeassistant.rs
@@ -22,7 +22,7 @@ pub struct HaQuery {
     pub unit: Option<String>,
 }
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct HaConfig {
     /// `http://homeassistant.local:8123`, no trailing slash needed.
     pub url: String,
diff --git a/crates/sources/src/iss.rs b/crates/sources/src/iss.rs
index 947cb75..00c133a 100644
--- a/crates/sources/src/iss.rs
+++ b/crates/sources/src/iss.rs
@@ -47,7 +47,7 @@ pub const TRACK_BACK_SECS: i64 = 60 * 60;
 pub const TRACK_AHEAD_SECS: i64 = 100 * 60;
 const TRACK_EVERY: Duration = Duration::from_secs(300);
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct IssConfig {
     pub lat: f64,
     pub lon: f64,
diff --git a/crates/sources/src/jellyfin.rs b/crates/sources/src/jellyfin.rs
index dc0a8cc..eb8780c 100644
--- a/crates/sources/src/jellyfin.rs
+++ b/crates/sources/src/jellyfin.rs
@@ -9,7 +9,7 @@ use crate::cover::CoverCache;
 use crate::http::client;
 use crate::SourceCtx;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct JellyfinConfig {
     pub url: String,
     pub api_key: String,
diff --git a/crates/sources/src/k8s.rs b/crates/sources/src/k8s.rs
index a7f9aeb..96b6060 100644
--- a/crates/sources/src/k8s.rs
+++ b/crates/sources/src/k8s.rs
@@ -14,6 +14,9 @@ use rackscreen_core::event::{Event, LinkTarget};
 
 use crate::SourceCtx;
 
+/// For callers without a kube dependency of their own.
+pub type KubeClient = Client;
+
 pub async fn make_client(kubeconfig: &Path) -> Result<Client> {
     let kc = Kubeconfig::read_from(kubeconfig)
         .with_context(|| format!("read {}", kubeconfig.display()))?;
diff --git a/crates/sources/src/open_meteo.rs b/crates/sources/src/open_meteo.rs
index 56c956f..c2b6e4b 100644
--- a/crates/sources/src/open_meteo.rs
+++ b/crates/sources/src/open_meteo.rs
@@ -11,7 +11,7 @@ use crate::electricity::{backoff_secs, HttpStatus};
 use crate::http::client;
 use crate::SourceCtx;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct WeatherConfig {
     pub lat: f64,
     pub lon: f64,
diff --git a/crates/sources/src/portwatch.rs b/crates/sources/src/portwatch.rs
index 72b7df0..57279da 100644
--- a/crates/sources/src/portwatch.rs
+++ b/crates/sources/src/portwatch.rs
@@ -20,7 +20,7 @@ const MAX_BYTES: usize = 4 * 1024 * 1024;
 /// The leader's name is the site's untrusted text: at most this many chars.
 const MAX_NAME_CHARS: usize = 40;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct PortWatchConfig {
     pub poll_secs: u64,
 }
diff --git a/crates/sources/src/prometheus.rs b/crates/sources/src/prometheus.rs
index a474a47..f34c675 100644
--- a/crates/sources/src/prometheus.rs
+++ b/crates/sources/src/prometheus.rs
@@ -13,7 +13,7 @@ use serde_json::Value;
 use crate::tunnel::{find_pod_for_service, Tunnel};
 use crate::SourceCtx;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct PromConfig {
     pub namespace: String,
     pub service: String,
diff --git a/crates/sources/src/qbittorrent.rs b/crates/sources/src/qbittorrent.rs
index ddfaffa..934cf16 100644
--- a/crates/sources/src/qbittorrent.rs
+++ b/crates/sources/src/qbittorrent.rs
@@ -11,7 +11,7 @@ use serde::Deserialize;
 use crate::tunnel::{find_pod_for_service, Tunnel};
 use crate::SourceCtx;
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct QbitConfig {
     pub namespace: String,
     pub service: String,
diff --git a/crates/sources/src/spotify.rs b/crates/sources/src/spotify.rs
index 1a8bebd..50c772a 100644
--- a/crates/sources/src/spotify.rs
+++ b/crates/sources/src/spotify.rs
@@ -439,7 +439,7 @@ pub fn refresh_failure(status: u16, retry_after: Option<u64>, code: &str) -> any
     }
 }
 
-#[derive(Clone, Debug)]
+#[derive(Clone, Debug, PartialEq)]
 pub struct SpotifyConfig {
     pub client_id: String,
     pub token_path: PathBuf,
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-app -p rackscreen-sources --features rackscreen-app/sim,rackscreen-app/pi
cargo clippy -p rackscreen-app -p rackscreen-sources --all-targets --features rackscreen-app/sim,rackscreen-app/pi -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor(app): sources start and stop one by one

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 7: Apply a config to the running monitor

**Files:**
- Modify: `crates/app/src/live.rs`, `crates/app/src/runloop.rs`, `crates/app/src/supervisor.rs`, `crates/app/src/worker.rs` (code and tests)
- Modify: `crates/app/src/run.rs`, `crates/app/src/hub.rs`, `crates/core/src/source_id.rs` (`link`)

**Interfaces:**
- Consumes: `LiveConfig` (Task 5), `SourceSet`, `wanted`, `incomplete` (Task 6), `Model::{hold, end_holds, stop_show, forget}` (Tasks 2 to 4).
- Produces:
  - `crate::live::{ApplyKind, apply_kind, needs_monitor_restart}`: `ApplyKind::{None, Live, Monitor, Process}` with `name(self) -> &'static str`; `apply_kind(old: &Config, new: &Config) -> ApplyKind`
  - `crate::hub::HoldRequest { screen: Option<usize>, role: Role, secs: u32 }` (`Copy + Eq`)
  - `SupervisorCmd::Apply`, `SupervisorCmd::Hold(HoldRequest)`, `SupervisorCmd::Stop`
  - `Control::Apply(Box<Apply>)`, `Control::Stop`; `Apply { live: Option<LiveConfig>, forget: Vec<SourceId>, hold: Option<HoldRequest>, done: mpsc::Sender<()> }`
  - `Monitor::needs_restart(&self, cfg: &Config) -> bool`, `apply(&mut self, cfg: &Config) -> Result<()>`, `end_all(&mut self) -> Result<()>`, `hold(&mut self, h: HoldRequest) -> Result<()>`, `next_due(&self) -> Option<Instant>`, `end_due_holds(&mut self) -> Result<()>`

**Rules:**
- `Monitor::apply` compares with the config it runs with, not with the file before the save. An edit over SSH that nobody applied is then noticed. On a hardware difference the supervisor restarts the monitor; a second `Apply` for a config that already runs does nothing, so two quick saves restart it once.
- Stop goes through the supervisor like a hold does. Straight to the render loop it would overtake a hold that was asked for just before, and that hold would stay.
- `Apply` without a running monitor is an attempt to start it: the edit may be what repairs a bad config.
- A held widget's source runs until the hold is over plus 30 s, because the screens start and end one after the other. `next_due` lets the supervisor wake for that.
- Another brightness changes every pixel, so the next frame of each panel is a full one.

- [ ] **Step 1: Write the failing tests** (`plan_apply 7 tests`)

<!-- patch 7 tests -->
~~~~diff
diff --git a/crates/app/src/live.rs b/crates/app/src/live.rs
index eacc9c4..4fd7e45 100644
--- a/crates/app/src/live.rs
+++ b/crates/app/src/live.rs
@@ -373,6 +373,52 @@ mod tests {
         assert!(!m.screen(0).unwrap().transitioning());
     }
 
+    #[test]
+    fn apply_kind_follows_what_changed() {
+        use ApplyKind::*;
+        type Edit = fn(&mut Config);
+        let kind = |edit: Edit| {
+            let mut new = Config::default();
+            edit(&mut new);
+            apply_kind(&Config::default(), &new)
+        };
+        let cases: [(Edit, ApplyKind); 24] = [
+            (|_| {}, None),
+            (|c| c.gif_search.giphy_key = "k".into(), None),
+            (|c| c.web.port = 1, Process),
+            (|c| c.web.password = "x".into(), Process),
+            (
+                |c| {
+                    c.web.port = 1;
+                    c.display.fps = 30;
+                },
+                Process,
+            ),
+            (|c| drop(c.screens.pop()), Monitor),
+            (|c| c.screens[0].spi = 9, Monitor),
+            (|c| c.screens[0].cs = 9, Monitor),
+            (|c| c.screens[0].dc = 99, Monitor),
+            (|c| c.screens[0].rst = 99, Monitor),
+            (|c| c.screens[0].rotate = 180, Monitor),
+            (|c| c.screens[0].hflip = true, Monitor),
+            (|c| c.screens[0].hz = 1, Monitor),
+            (|c| c.display.fps = 30, Monitor),
+            (|c| c.display.spi_chunk = 1, Monitor),
+            (|c| c.screens[0].roles = vec!["moon".into()], Live),
+            (|c| c.screens[0].cycle_secs = 99, Live),
+            (|c| c.display.brightness = 0.3, Live),
+            (|c| c.night.enabled = !c.night.enabled, Live),
+            (|c| c.thresholds.hot_cpu = 1.0, Live),
+            (|c| c.shows.every_mins = 99, Live),
+            (|c| c.github.token = "t".into(), Live),
+            (|c| c.k8s.kubeconfig = "/x".into(), Live),
+            (|c| c.power.nut.ups = "other".into(), Live),
+        ];
+        for (i, (edit, want)) in cases.into_iter().enumerate() {
+            assert_eq!(kind(edit), want, "case {i}");
+        }
+    }
+
     #[test]
     fn a_fake_source_configures_everything() {
         let c = LiveConfig::from_config(&Config::default(), true).unwrap();
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index e8d4b86..cb1f91a 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -888,4 +888,147 @@ mod tests {
             .iter()
             .all(|r| r.state == "ok" && r.detail == "simulated"));
     }
+
+    /// A render loop on two panels nobody looks at.
+    struct Rig {
+        hub: Arc<Hub>,
+        events: std::sync::mpsc::Sender<Event>,
+        control: std::sync::mpsc::Sender<Control>,
+        stop: Arc<AtomicBool>,
+        thread: Option<std::thread::JoinHandle<()>>,
+    }
+
+    impl Rig {
+        fn start(cfg: &crate::config::Config) -> Rig {
+            let hub = Arc::new(Hub::new(
+                "/tmp/none.yaml".into(),
+                true,
+                "0",
+                crate::logs::LogSink::new(5),
+                cfg.screens.len(),
+            ));
+            let (events, rx) = std::sync::mpsc::channel();
+            let (control, control_rx) = std::sync::mpsc::channel();
+            let stop = Arc::new(AtomicBool::new(false));
+            let live = LiveConfig::from_config(cfg, true).unwrap();
+            let screens = (0..cfg.screens.len())
+                .map(|i| ScreenSlot::new(i, Role::Cpu, Orient::identity(), Mailbox::new()))
+                .collect();
+            let render = RenderLoop {
+                rx,
+                screens,
+                live,
+                fps: 30,
+                stop: stop.clone(),
+                play_path: None,
+                control_rx,
+                hub: Some(hub.clone()),
+                sen_demand: tokio::sync::watch::channel(false).0,
+            };
+            let thread = std::thread::spawn(move || render.run().unwrap());
+            Rig {
+                hub,
+                events,
+                control,
+                stop,
+                thread: Some(thread),
+            }
+        }
+
+        fn apply(
+            &self,
+            live: Option<LiveConfig>,
+            forget: Vec<rackscreen_core::source_id::SourceId>,
+            hold: Option<crate::hub::HoldRequest>,
+        ) {
+            let (done, ack) = std::sync::mpsc::channel();
+            self.control
+                .send(Control::Apply(Box::new(Apply {
+                    live,
+                    forget,
+                    hold,
+                    done,
+                })))
+                .unwrap();
+            ack.recv_timeout(Duration::from_secs(5)).unwrap();
+        }
+
+        /// The first status that is `ok`, within a few seconds.
+        fn until(&self, what: &str, ok: impl Fn(&StatusSnapshot) -> bool) -> StatusSnapshot {
+            let end = Instant::now() + Duration::from_secs(8);
+            loop {
+                let s = self.hub.status();
+                if ok(&s) {
+                    return s;
+                }
+                assert!(Instant::now() < end, "never: {what}; last {s:?}");
+                std::thread::sleep(Duration::from_millis(20));
+            }
+        }
+    }
+
+    impl Drop for Rig {
+        fn drop(&mut self) {
+            self.stop.store(true, Ordering::Relaxed);
+            if let Some(t) = self.thread.take() {
+                let _ = t.join();
+            }
+        }
+    }
+
+    fn two_screens() -> crate::config::Config {
+        let mut c = crate::config::Config::default();
+        c.screens.truncate(2);
+        c.shows.enabled = false;
+        c.night.enabled = false;
+        c.screens[0].roles = vec!["cpu".into(), "mem".into()];
+        c.screens[0].cycle_secs = 60;
+        c.screens[1].roles = vec!["pods".into()];
+        c
+    }
+
+    #[test]
+    fn settings_change_while_the_loop_runs() {
+        let cfg = two_screens();
+        let r = Rig::start(&cfg);
+        r.until("a first status", |s| s.screens.len() == 2);
+        let mut new = cfg.clone();
+        new.screens[0].roles = vec!["moon".into(), "cpu".into()];
+        new.screens[1].roles = vec!["rain".into()];
+        new.display.brightness = 0.4;
+        r.apply(
+            Some(LiveConfig::from_config(&new, true).unwrap()),
+            vec![],
+            None,
+        );
+        let s = r.until("the new loop", |s| s.screens[0].roles == ["moon", "cpu"]);
+        assert_eq!(s.screens[0].role, "cpu", "the picture stays");
+        r.until("the other screen changed", |s| s.screens[1].role == "rain");
+        assert!(!r.stop.load(Ordering::Relaxed));
+    }
+
+    #[test]
+    fn events_sent_before_a_change_are_applied_before_it() {
+        use rackscreen_core::source_id::SourceId;
+        let r = Rig::start(&two_screens());
+        r.until("a first status", |s| s.screens.len() == 2);
+        // the last words of a source that was stopped
+        r.events
+            .send(Event::PodSnapshot {
+                running: 3,
+                pending: 0,
+                failed: 0,
+                total: 3,
+            })
+            .unwrap();
+        r.apply(None, vec![SourceId::Pods], None);
+        let at = r.hub.status_age_ms();
+        std::thread::sleep(Duration::from_millis(1100 - at.min(1000)));
+        let s = r.hub.status();
+        assert!(
+            s.tiles.iter().all(|t| t.key != "pods" || t.value != "3"),
+            "{:?}",
+            s.tiles
+        );
+    }
 }
diff --git a/crates/app/src/supervisor.rs b/crates/app/src/supervisor.rs
index c7a67c3..9ddc463 100644
--- a/crates/app/src/supervisor.rs
+++ b/crates/app/src/supervisor.rs
@@ -149,16 +149,21 @@ mod tests {
         let stop = AtomicBool::new(false);
         tx.send(SupervisorCmd::RestartMonitor).unwrap();
         assert_eq!(
-            wait(Some(&stop), &rx).await,
+            wait(Some(&stop), &rx, None).await,
             Wake::Cmd(SupervisorCmd::RestartMonitor)
         );
         stop.store(true, Ordering::Relaxed);
-        assert_eq!(wait(Some(&stop), &rx).await, Wake::MonitorStopped);
+        assert_eq!(wait(Some(&stop), &rx, None).await, Wake::MonitorStopped);
         // without a monitor the stop flag is not consulted
         tx.send(SupervisorCmd::RestartProcess).unwrap();
         assert_eq!(
-            wait(None, &rx).await,
+            wait(None, &rx, None).await,
             Wake::Cmd(SupervisorCmd::RestartProcess)
         );
+        // a command goes before something that is due
+        let past = Some(Instant::now());
+        tx.send(SupervisorCmd::Apply).unwrap();
+        assert_eq!(wait(None, &rx, past).await, Wake::Cmd(SupervisorCmd::Apply));
+        assert_eq!(wait(None, &rx, past).await, Wake::Due);
     }
 }
diff --git a/crates/app/src/worker.rs b/crates/app/src/worker.rs
index eceb7ab..fdff75c 100644
--- a/crates/app/src/worker.rs
+++ b/crates/app/src/worker.rs
@@ -536,4 +536,25 @@ mod tests {
         assert!(!f.run(&mut r, job(scene(70.0))).skipped);
         assert_eq!(tap.seq(0), 2, "no watchers again");
     }
+
+    #[test]
+    fn a_new_brightness_pushes_the_whole_panel_once() {
+        let mb = Mailbox::new();
+        let mut r = Renderer::new().unwrap();
+        let mut f = ScreenFrames::new(Orient::identity(), mb.clone(), 1.0);
+        f.run(&mut r, job(scene(10.0)));
+        let packed = |mb: &Mailbox| match mb.take() {
+            DisplayCmd::Frame(f) => (f.rects.clone(), f.bytes.clone()),
+            DisplayCmd::Quit => panic!("no frame"),
+        };
+        let (_, bright) = packed(&mb);
+        f.set_brightness(1.0);
+        assert!(f.run(&mut r, job(scene(10.0))).skipped, "the same level");
+        f.set_brightness(0.5);
+        assert!(!f.run(&mut r, job(scene(10.0))).skipped);
+        let (rects, dim) = packed(&mb);
+        assert_eq!(rects, full_round());
+        assert_ne!(dim, bright);
+        assert!(f.run(&mut r, job(scene(10.0))).skipped);
+    }
 }
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-app --features rackscreen-app/sim,rackscreen-app/pi
```

Expected: it does not compile, among others with

```text
error[E0599]: no variant, associated function, or constant named `Apply` found for enum `hub::SupervisorCmd`
error[E0599]: no method named `set_brightness` found for struct `worker::ScreenFrames`
```

- [ ] **Step 3: Write the code** (`plan_apply 7 code`)

<!-- patch 7 code -->
~~~~diff
diff --git a/crates/app/src/hub.rs b/crates/app/src/hub.rs
index edcece8..49b43e2 100644
--- a/crates/app/src/hub.rs
+++ b/crates/app/src/hub.rs
@@ -11,9 +11,11 @@ use std::time::Instant;
 use rackscreen_core::event::Event;
 use rackscreen_core::gif::GifState;
 use rackscreen_core::shows::schedule::Request;
+use rackscreen_core::source_id::SourceId;
 use rackscreen_core::theme::Role;
 use serde::Serialize;
 
+use crate::live::LiveConfig;
 use crate::logs::LogSink;
 
 // ---------------------------------------------------------------- frames
@@ -247,6 +249,31 @@ pub enum Control {
     /// `screen` (or every cycling screen, left to right) changes to its
     /// next role now, in the configured style: the web UI's "try it".
     TransitionTest { screen: Option<usize> },
+    /// Change over to new settings (from the supervisor).
+    Apply(Box<Apply>),
+    /// End every held widget and the running show (from the supervisor).
+    Stop,
+}
+
+/// Show `role` on `screen` (or on every one) for `secs`, in a loop or not.
+#[derive(Clone, Copy, Debug, PartialEq, Eq)]
+pub struct HoldRequest {
+    pub screen: Option<usize>,
+    pub role: Role,
+    pub secs: u32,
+}
+
+/// One change to a running render loop. The sources that had to stop have
+/// stopped, and the new ones start only once `done` got its answer, so no
+/// event meets the wrong settings.
+#[derive(Clone, Debug)]
+pub struct Apply {
+    /// The edited config; `None` for only a hold or stopped sources.
+    pub live: Option<LiveConfig>,
+    /// Sources whose data no longer holds.
+    pub forget: Vec<SourceId>,
+    pub hold: Option<HoldRequest>,
+    pub done: mpsc::Sender<()>,
 }
 
 /// Senders into the current render loop: model events (`Event::ForceNight`
@@ -419,6 +446,14 @@ pub enum SupervisorCmd {
     /// Exit the process with code 0 (the `web:` block changed; systemd
     /// starts us again). In `--sim` the supervisor only logs it.
     RestartProcess,
+    /// Reload the config and change the running monitor over to it, or start
+    /// it again when the displays have to be opened again.
+    Apply,
+    /// Hold a widget; its source is started when no loop needs it.
+    Hold(HoldRequest),
+    /// End every held widget and the running show. Goes this way so it
+    /// cannot overtake a `Hold` that was asked for just before.
+    Stop,
 }
 
 // ---------------------------------------------------------------- hub
diff --git a/crates/app/src/live.rs b/crates/app/src/live.rs
index 4fd7e45..bec9397 100644
--- a/crates/app/src/live.rs
+++ b/crates/app/src/live.rs
@@ -17,6 +17,62 @@ use rackscreen_core::transition::Transitions;
 use crate::config::Config;
 use crate::runloop::{music_ready, LinkCfg, NightWindow};
 
+/// What it takes for an edited config to show.
+#[derive(Clone, Copy, Debug, PartialEq, Eq)]
+pub enum ApplyKind {
+    /// Nothing changed, or only `gif_search:`, which the web server reads
+    /// from the file on every search.
+    None,
+    /// The running monitor takes it over.
+    Live,
+    /// The displays have to be opened again.
+    Monitor,
+    /// The `web:` block changed: the whole process starts again.
+    Process,
+}
+
+impl ApplyKind {
+    pub fn name(self) -> &'static str {
+        match self {
+            ApplyKind::None => "none",
+            ApplyKind::Live => "live",
+            ApplyKind::Monitor => "monitor",
+            ApplyKind::Process => "process",
+        }
+    }
+}
+
+/// What the displays were opened with: the panels, their wiring and the frame rate.
+fn hardware(c: &Config) -> impl PartialEq {
+    let panels: Vec<_> = c
+        .screens
+        .iter()
+        .map(|s| (s.spi, s.cs, s.dc, s.rst, s.rotate, s.hflip, s.hz))
+        .collect();
+    (panels, c.display.fps, c.display.spi_chunk)
+}
+
+/// Going from `old` to `new` needs the displays opened again.
+pub fn needs_monitor_restart(old: &Config, new: &Config) -> bool {
+    hardware(old) != hardware(new)
+}
+
+pub fn apply_kind(old: &Config, new: &Config) -> ApplyKind {
+    let same_but_search = Config {
+        gif_search: new.gif_search.clone(),
+        ..old.clone()
+    };
+    if old.web != new.web {
+        ApplyKind::Process
+    } else if needs_monitor_restart(old, new) {
+        ApplyKind::Monitor
+    } else if same_but_search != *new {
+        ApplyKind::Live
+    } else {
+        ApplyKind::None
+    }
+}
+
 /// When shows play, and which.
 #[derive(Clone, Debug)]
 pub struct ShowPlan {
diff --git a/crates/app/src/run.rs b/crates/app/src/run.rs
index 190a74f..46a1fc2 100644
--- a/crates/app/src/run.rs
+++ b/crates/app/src/run.rs
@@ -3,16 +3,16 @@
 use std::sync::atomic::{AtomicBool, Ordering};
 use std::sync::{mpsc, Arc};
 use std::thread::JoinHandle;
-use std::time::Duration;
+use std::time::{Duration, Instant};
 
-use anyhow::Result;
+use anyhow::{Context, Result};
 use rackscreen_core::theme::Role;
 use rackscreen_sources::SourceCtx;
 use tokio_util::sync::CancellationToken;
 
 use crate::config::{expand_home, Config};
-use crate::hub::{ControlHandle, Hub};
-use crate::live::LiveConfig;
+use crate::hub::{Apply, Control, ControlHandle, HoldRequest, Hub};
+use crate::live::{needs_monitor_restart, LiveConfig};
 use crate::panels::{open_panels, Panels};
 use crate::runloop::{RenderLoop, ScreenSlot};
 use crate::sources::{self, Launcher, SourceSet};
@@ -50,7 +50,13 @@ pub struct Monitor {
     runtime: tokio::runtime::Runtime,
     render_thread: Option<JoinHandle<()>>,
     panels: Option<Panels>,
-    _sources: SourceSet,
+    sources: SourceSet,
+    /// The config the monitor runs with.
+    cfg: Config,
+    fake: bool,
+    control: mpsc::Sender<Control>,
+    /// Widgets shown outside the loops, and until when their sources stay.
+    held: Vec<(Role, Instant)>,
     /// The hub whose control handle points at this monitor's render loop.
     hub: Option<Arc<Hub>>,
 }
@@ -76,12 +82,7 @@ impl Monitor {
         // a config that cannot be used fails here, before anything runs
         let fake = source == SourceKind::Fake;
         let live = LiveConfig::from_config(cfg, fake)?;
-        if let Some(h) = &hub {
-            h.power_config(crate::power::PowerInit {
-                power: cfg.power.clone(),
-                kubeconfig: expand_home(&cfg.k8s.kubeconfig),
-            });
-        }
+        send_power_config(hub.as_deref(), cfg);
         let (tx, rx) = mpsc::channel();
         let (control_tx, control_rx) = mpsc::channel();
         let shutdown = CancellationToken::new();
@@ -137,12 +138,7 @@ impl Monitor {
             shutdown.clone(),
             Launcher::new(fake, sen_wanted).into_launch(),
         );
-        if !fake {
-            for what in sources::incomplete(cfg) {
-                tracing::warn!("{what}");
-            }
-        }
-        rackscreen_sources::sen::set_fps(cfg.sen.fps);
+        prepare_sources(cfg, fake);
         sources.start_missing(&sources::wanted(cfg, fake, &[]));
         warm_globe(cfg, &[]);
 
@@ -171,7 +167,7 @@ impl Monitor {
             h.frames.set_active(cfg.screens.len());
             h.set_control(Some(ControlHandle {
                 events: tx.clone(),
-                control: control_tx,
+                control: control_tx.clone(),
             }));
         }
         let render_thread = std::thread::Builder::new()
@@ -193,11 +189,101 @@ impl Monitor {
             runtime,
             render_thread: Some(render_thread),
             panels: Some(panels),
-            _sources: sources,
+            sources,
+            cfg: cfg.clone(),
+            fake,
+            control: control_tx.clone(),
+            held: Vec::new(),
             hub,
         })
     }
 
+    /// `cfg` cannot be applied: the displays have to be opened again.
+    pub fn needs_restart(&self, cfg: &Config) -> bool {
+        needs_monitor_restart(&self.cfg, cfg)
+    }
+
+    /// Change the running monitor over to `cfg`: the panels keep their
+    /// picture and sources whose settings did not change keep running. An
+    /// error leaves it half changed; restart it then.
+    pub fn apply(&mut self, cfg: &Config) -> Result<()> {
+        if *cfg == self.cfg {
+            return Ok(());
+        }
+        anyhow::ensure!(
+            !self.needs_restart(cfg),
+            "the displays have to be opened again"
+        );
+        let live = LiveConfig::from_config(cfg, self.fake)?;
+        send_power_config(self.hub.as_deref(), cfg);
+        prepare_sources(cfg, self.fake);
+        let old = std::mem::replace(&mut self.cfg, cfg.clone());
+        // a held GIF or entity may have another number now, or be gone
+        let roles = cfg.pickable_roles();
+        self.held.retain_mut(|(role, _)| {
+            let name = old.role_name(*role);
+            let now = roles.iter().find(|r| cfg.role_name(**r) == name);
+            now.inspect(|r| *role = **r).is_some()
+        });
+        self.change(Some(live), None)
+    }
+
+    /// Hold a widget over the loops (`Model::hold`). Its source runs for as
+    /// long, in a loop or not.
+    pub fn hold(&mut self, h: HoldRequest) -> Result<()> {
+        let until = Instant::now() + Duration::from_secs(h.secs as u64) + HOLD_SLACK;
+        self.held.push((h.role, until));
+        self.change(None, Some(h))
+    }
+
+    /// End every held widget and the running show.
+    pub fn end_all(&mut self) -> Result<()> {
+        let soon = Instant::now() + HOLD_SLACK;
+        for (_, until) in &mut self.held {
+            *until = (*until).min(soon);
+        }
+        self.control
+            .send(Control::Stop)
+            .ok()
+            .context("the render loop is gone")
+    }
+
+    /// When the first held widget's source can stop.
+    pub fn next_due(&self) -> Option<Instant> {
+        self.held.iter().map(|(_, until)| *until).min()
+    }
+
+    /// Stop the sources of held widgets whose time is over.
+    pub fn end_due_holds(&mut self) -> Result<()> {
+        let now = Instant::now();
+        self.held.retain(|(_, until)| *until > now);
+        self.change(None, None)
+    }
+
+    /// Stop what is no longer wanted, change the render loop over, start
+    /// what is new; in that order, so no event meets the wrong settings.
+    fn change(&mut self, live: Option<LiveConfig>, hold: Option<HoldRequest>) -> Result<()> {
+        let held: Vec<Role> = self.held.iter().map(|(r, _)| *r).collect();
+        let wanted = sources::wanted(&self.cfg, self.fake, &held);
+        let forget = self.sources.stop_unwanted(&wanted);
+        let (done, taken) = mpsc::channel();
+        self.control
+            .send(Control::Apply(Box::new(Apply {
+                live,
+                forget,
+                hold,
+                done,
+            })))
+            .ok()
+            .context("the render loop is gone")?;
+        taken
+            .recv_timeout(TAKE_OVER_WAIT)
+            .context("the render loop did not take the change over")?;
+        self.sources.start_missing(&wanted);
+        warm_globe(&self.cfg, &held);
+        Ok(())
+    }
+
     pub fn stop(&self) {
         self.stop.store(true, Ordering::Relaxed);
     }
@@ -242,6 +328,33 @@ impl Drop for Monitor {
     }
 }
 
+/// How long the render loop gets to change over; it does so between two
+/// frames, at night within half a second.
+const TAKE_OVER_WAIT: Duration = Duration::from_secs(5);
+
+/// A held widget's source runs this much longer than asked: the screens
+/// start and end one after the other.
+const HOLD_SLACK: Duration = Duration::from_secs(30);
+
+/// The power controller outlives monitors: every one hands it its config.
+fn send_power_config(hub: Option<&Hub>, cfg: &Config) {
+    if let Some(h) = hub {
+        h.power_config(crate::power::PowerInit {
+            power: cfg.power.clone(),
+            kubeconfig: expand_home(&cfg.k8s.kubeconfig),
+        });
+    }
+}
+
+fn prepare_sources(cfg: &Config, fake: bool) {
+    if !fake {
+        for what in sources::incomplete(cfg) {
+            tracing::warn!("{what}");
+        }
+    }
+    rackscreen_sources::sen::set_fps(cfg.sen.fps);
+}
+
 /// The globe's map is decoded on first use; do it now, off the render
 /// threads, when a screen will draw the globe (sen falls back to it).
 fn warm_globe(cfg: &Config, held: &[Role]) {
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index cb1f91a..e2634c0 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -22,7 +22,7 @@ use rackscreen_display::{DisplayCmd, Mailbox, PushStats};
 use rackscreen_render::frame::Orient;
 
 use crate::hub::{
-    gif_status, Control, GifStatus, Hub, LinkStatus, NightStatus, ScreenStat, ScreenStatus,
+    gif_status, Apply, Control, GifStatus, Hub, LinkStatus, NightStatus, ScreenStat, ScreenStatus,
     StatusSnapshot,
 };
 use crate::live::LiveConfig;
@@ -416,12 +416,7 @@ impl RenderLoop {
             let (minutes, unix, offset) = cached_clock;
             model.set_unix_now(unix);
             model.set_utc_offset_secs(offset);
-            while let Ok(ev) = self.rx.try_recv() {
-                if let Event::Link { target, .. } = &ev {
-                    heard.insert(*target);
-                }
-                model.apply(ev, now);
-            }
+            self.drain_events(&mut model, &mut heard, now);
             while let Ok(c) = self.control_rx.try_recv() {
                 match c {
                     Control::Identify { secs } => {
@@ -454,6 +449,14 @@ impl RenderLoop {
                         }
                     }
                     Control::Play(req) => apply_play(req, &mut model, phase),
+                    Control::Apply(change) => {
+                        self.take_over(*change, &mut model, &mut heard, &workers, now)
+                    }
+                    Control::Stop => {
+                        tracing::info!("stop: held widgets and the show end");
+                        model.end_holds(now);
+                        model.stop_show(now);
+                    }
                     Control::TransitionTest { screen } => {
                         let which = match screen {
                             Some(i) => format!("screen {}", i + 1),
@@ -668,6 +671,52 @@ impl RenderLoop {
         Ok(())
     }
 
+    fn drain_events(&self, model: &mut Model, heard: &mut HashSet<LinkTarget>, now: Secs) {
+        while let Ok(ev) = self.rx.try_recv() {
+            if let Event::Link { target, .. } = &ev {
+                heard.insert(*target);
+            }
+            model.apply(ev, now);
+        }
+    }
+
+    /// Change over to new settings between two frames.
+    fn take_over(
+        &mut self,
+        change: Apply,
+        model: &mut Model,
+        heard: &mut HashSet<LinkTarget>,
+        workers: &[ScreenWorker],
+        now: Secs,
+    ) {
+        // what the stopped sources sent last belongs to the old settings:
+        // GIF and entity events carry places in the old lists
+        self.drain_events(model, heard, now);
+        for link in change.forget.iter().filter_map(|id| id.link()) {
+            heard.remove(&link);
+        }
+        model.forget(&change.forget);
+        if let Some(live) = change.live {
+            live.update(&self.live, model, now);
+            for w in workers {
+                w.set_brightness(live.brightness);
+            }
+            for (s, e) in self.screens.iter_mut().zip(&live.entries) {
+                s.role = e.first().map_or(s.role, |e| e.role);
+            }
+            self.live = live;
+            tracing::info!("settings applied");
+        }
+        if let Some(h) = change.hold {
+            let name = self.role_name(h.role);
+            match model.hold(h.screen, h.role, h.secs as Secs, now) {
+                Ok(()) => tracing::info!("show now: {name} for {} s", h.secs),
+                Err(why) => tracing::info!("show now: {name} refused: {}", why.message()),
+            }
+        }
+        let _ = change.done.send(());
+    }
+
     /// The name a role has in the config: `gif:<name>` for a GIF.
     fn role_name(&self, role: Role) -> String {
         match role {
diff --git a/crates/app/src/supervisor.rs b/crates/app/src/supervisor.rs
index 9ddc463..9c78448 100644
--- a/crates/app/src/supervisor.rs
+++ b/crates/app/src/supervisor.rs
@@ -5,7 +5,7 @@
 use std::sync::atomic::{AtomicBool, Ordering};
 use std::sync::mpsc::{Receiver, TryRecvError};
 use std::sync::Arc;
-use std::time::Duration;
+use std::time::{Duration, Instant};
 
 use anyhow::Result;
 
@@ -21,6 +21,8 @@ pub enum Wake {
     /// The render loop stopped on its own (window closed, renderer error).
     MonitorStopped,
     Cmd(SupervisorCmd),
+    /// `due` has come.
+    Due,
 }
 
 /// What the supervisor loop decided to do when it returned.
@@ -34,9 +36,14 @@ pub enum Exit {
     MonitorDied,
 }
 
-/// Wait for a signal, a supervisor command or the stop flag of the running
-/// monitor (`None` when it failed to start: then only signals and commands).
-async fn wait(stop: Option<&AtomicBool>, rx: &Receiver<SupervisorCmd>) -> Wake {
+/// Wait for a signal, a supervisor command, `due` or the stop flag of the
+/// running monitor (`None` when it failed to start: then only signals and
+/// commands).
+async fn wait(
+    stop: Option<&AtomicBool>,
+    rx: &Receiver<SupervisorCmd>,
+    due: Option<Instant>,
+) -> Wake {
     let poll = async {
         loop {
             if stop.is_some_and(|s| s.load(Ordering::Relaxed)) {
@@ -50,6 +57,9 @@ async fn wait(stop: Option<&AtomicBool>, rx: &Receiver<SupervisorCmd>) -> Wake {
                 }
                 Err(TryRecvError::Empty) => {}
             }
+            if due.is_some_and(|d| Instant::now() >= d) {
+                return Wake::Due;
+            }
             tokio::time::sleep(Duration::from_millis(100)).await;
         }
     };
@@ -87,7 +97,7 @@ pub fn supervise(
         };
         let monitor =
             config.and_then(|c| Monitor::start_with_hub(&c, opts.clone(), Some(hub.clone())));
-        let (monitor, stop) = match monitor {
+        let (mut monitor, stop) = match monitor {
             Ok(m) => {
                 hub.set_monitor("running", None);
                 let stop = m.stop_flag();
@@ -100,7 +110,26 @@ pub fn supervise(
                 (None, None)
             }
         };
-        let wake = runtime.block_on(wait(stop.as_deref(), &rx));
+        // Most edits change the running monitor; the rest leaves this loop.
+        let wake = loop {
+            let due = monitor.as_ref().and_then(Monitor::next_due);
+            let wake = runtime.block_on(wait(stop.as_deref(), &rx, due));
+            let changed = match (&mut monitor, wake) {
+                (Some(m), Wake::Cmd(SupervisorCmd::Apply)) => match load() {
+                    Ok(c) if m.needs_restart(&c) => break wake,
+                    c => c.and_then(|c| m.apply(&c)),
+                },
+                (Some(m), Wake::Cmd(SupervisorCmd::Hold(h))) => m.hold(h),
+                (Some(m), Wake::Cmd(SupervisorCmd::Stop)) => m.end_all(),
+                (None, Wake::Cmd(SupervisorCmd::Stop)) => Ok(()),
+                (Some(m), Wake::Due) => m.end_due_holds(),
+                _ => break wake,
+            };
+            if let Err(e) = changed {
+                tracing::warn!("cannot change the running monitor, restarting it: {e:#}");
+                break Wake::Cmd(SupervisorCmd::RestartMonitor);
+            }
+        };
         // The monitor is dropped (and its threads joined) before anything else.
         drop(monitor);
         match wake {
@@ -118,7 +147,14 @@ pub fn supervise(
                 hub.set_monitor("error", Some("the render loop stopped".into()));
                 return Ok(Exit::MonitorDied);
             }
-            Wake::Cmd(SupervisorCmd::RestartMonitor) => {
+            // without a running monitor an edit may be what gets it going
+            Wake::Cmd(
+                SupervisorCmd::RestartMonitor
+                | SupervisorCmd::Apply
+                | SupervisorCmd::Hold(_)
+                | SupervisorCmd::Stop,
+            )
+            | Wake::Due => {
                 tracing::info!("restarting the monitor");
                 hub.set_monitor("starting", None);
             }
diff --git a/crates/app/src/worker.rs b/crates/app/src/worker.rs
index fdff75c..4401162 100644
--- a/crates/app/src/worker.rs
+++ b/crates/app/src/worker.rs
@@ -1,6 +1,7 @@
 //! One render thread per screen: skip unchanged scenes, render, darken for
 //! the night fade, diff, pack and hand the frame to the display thread.
 
+use std::sync::atomic::{AtomicU32, Ordering};
 use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
 use std::sync::Arc;
 use std::thread::JoinHandle;
@@ -93,6 +94,7 @@ impl BlendCache {
 pub struct ScreenFrames {
     orient: Orient,
     mailbox: Mailbox,
+    brightness: f32,
     /// Pre-shifted big-endian RGB565 LUT for this screen's brightness.
     lut: PackLut,
     /// The frame being rendered, unrotated.
@@ -115,6 +117,7 @@ impl ScreenFrames {
         Self {
             orient,
             mailbox,
+            brightness,
             lut: PackLut::new(brightness),
             cur: new_pixmap(),
             prev: new_pixmap(),
@@ -132,6 +135,16 @@ impl ScreenFrames {
         self
     }
 
+    /// Pack at another brightness from the next frame on, which is a full
+    /// one: every pixel of the panel changes.
+    pub fn set_brightness(&mut self, brightness: f32) {
+        if brightness != self.brightness {
+            self.brightness = brightness;
+            self.lut = PackLut::new(brightness);
+            self.first = true;
+        }
+    }
+
     /// Copy the latest frame (`prev` after a flush) into the tap when it
     /// wants one: there are watchers and the throttle allows it. Called on
     /// every job, so a change that fell in a throttled slot still reaches
@@ -257,6 +270,8 @@ impl ScreenFrames {
 pub struct ScreenWorker {
     jobs: Option<SyncSender<Job>>,
     done: Receiver<Done>,
+    /// The brightness for the next job, as `f32` bits.
+    brightness: Arc<AtomicU32>,
     handle: Option<JoinHandle<()>>,
 }
 
@@ -271,6 +286,8 @@ impl ScreenWorker {
         let (jobs, job_rx) = sync_channel::<Job>(1);
         let (done_tx, done) = sync_channel::<Done>(1);
         let (ready_tx, ready_rx) = sync_channel::<Result<()>>(1);
+        let wanted = Arc::new(AtomicU32::new(brightness.to_bits()));
+        let level = wanted.clone();
         let handle = std::thread::Builder::new()
             .name(format!("render-{index}"))
             .spawn(move || {
@@ -289,6 +306,7 @@ impl ScreenWorker {
                     frames = frames.with_tap(index, tap);
                 }
                 for job in job_rx {
+                    frames.set_brightness(f32::from_bits(level.load(Ordering::Relaxed)));
                     if done_tx.send(frames.run(&mut renderer, job)).is_err() {
                         break;
                     }
@@ -300,10 +318,16 @@ impl ScreenWorker {
         Ok(Self {
             jobs: Some(jobs),
             done,
+            brightness: wanted,
             handle: Some(handle),
         })
     }
 
+    pub fn set_brightness(&self, brightness: f32) {
+        self.brightness
+            .store(brightness.to_bits(), Ordering::Relaxed);
+    }
+
     pub fn send(&self, job: Job) -> Result<()> {
         self.jobs
             .as_ref()
diff --git a/crates/core/src/source_id.rs b/crates/core/src/source_id.rs
index df930bb..9556d9f 100644
--- a/crates/core/src/source_id.rs
+++ b/crates/core/src/source_id.rs
@@ -1,5 +1,7 @@
 //! Names for the data sources the monitor runs, one per spawned task.
 
+use crate::event::LinkTarget;
+
 #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
 pub enum SourceId {
     Pods,
@@ -24,3 +26,20 @@ pub enum SourceId {
     /// One per GIF, by its index in the config's `gifs:` list.
     Gif(u16),
 }
+
+impl SourceId {
+    /// The link this source reports as up or down, when it has one.
+    pub fn link(self) -> Option<LinkTarget> {
+        match self {
+            SourceId::Pods | SourceId::Nodes => Some(LinkTarget::K8sApi),
+            SourceId::Prometheus => Some(LinkTarget::Prometheus),
+            SourceId::ArgoCd => Some(LinkTarget::ArgoCd),
+            SourceId::QBittorrent => Some(LinkTarget::QBittorrent),
+            SourceId::Electricity => Some(LinkTarget::Electricity),
+            SourceId::Weather => Some(LinkTarget::Weather),
+            SourceId::Rain => Some(LinkTarget::Rain),
+            SourceId::Github => Some(LinkTarget::Github),
+            _ => None,
+        }
+    }
+}
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-app --features rackscreen-app/sim,rackscreen-app/pi
cargo clippy -p rackscreen-app -p rackscreen-core --all-targets --features rackscreen-app/sim,rackscreen-app/pi -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(app): apply a config to the running monitor

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 8: Status: where every loop stands

**Files:**
- Create: `crates/core/src/model/place.rs`
- Modify: `crates/core/src/model.rs`, `crates/core/src/screens.rs` (`coming`), `crates/core/src/shows/schedule.rs` (`left`)
- Modify: `crates/app/src/hub.rs`, `crates/app/src/runloop.rs` (code and tests)

**Interfaces:**
- Consumes: `Model::{hold_on, next_show_in}` (Tasks 2 and 3), `Control` and `Apply` (Task 7).
- Produces:
  - `rackscreen_core::model::Place { entry: Option<usize>, elapsed: Secs, dwell: Secs, waiting: bool, next: Option<usize> }`, `Model::place(&self, screen: usize, now: Secs) -> Option<Place>`
  - in the status JSON per screen: `entry`, `elapsed_secs`, `dwell_secs`, `waiting`, `next`, `hold: { role, left_secs } | null`
  - in the status JSON for the rack: `play: { id, title, kind, left_secs } | null`, `next_show_secs: number | null`

**Rules:**
- `elapsed` stands still under a hold and during a show, because the loop does. `role` and `showing` keep their old meaning: the loop's role.
- `play.kind` is `show`, or `gif` / `widget` when every screen holds the same one ("play a GIF on the rack").
- A request from the web is reported at once instead of up to a second later. The frame statistics keep their one second window.

- [ ] **Step 1: Write the failing tests** (`plan_apply 8 tests`)

<!-- patch 8 tests -->
~~~~diff
diff --git a/crates/app/src/hub.rs b/crates/app/src/hub.rs
index 49b43e2..12d1848 100644
--- a/crates/app/src/hub.rs
+++ b/crates/app/src/hub.rs
@@ -804,6 +804,12 @@ mod tests {
             cycle_secs: 15,
             cycle_progress: 0.0,
             showing: "role",
+            entry: Some(0),
+            elapsed_secs: 1.5,
+            dwell_secs: 15.0,
+            waiting: false,
+            next: None,
+            hold: None,
         });
         hub.publish_status(s);
         assert_eq!(hub.status().screens.len(), 1);
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index e2634c0..180c440 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -1080,4 +1080,38 @@ mod tests {
             s.tiles
         );
     }
+
+    #[test]
+    fn a_hold_and_a_stop_show_in_the_status() {
+        let mut cfg = two_screens();
+        cfg.gifs = vec![crate::config::GifCfg {
+            name: "cat".into(),
+            url: "https://example.com/cat.gif".into(),
+        }];
+        let r = Rig::start(&cfg);
+        let s = r.until("a first status", |s| s.screens.len() == 2);
+        assert_eq!((s.screens[0].entry, s.screens[0].next), (Some(0), Some(1)));
+        assert_eq!((s.screens[1].next, s.screens[1].dwell_secs), (None, 15.0));
+        assert_eq!((s.play, s.next_show_secs), (None, None));
+        let hold = |screen, role| {
+            let secs = 20;
+            Some(crate::hub::HoldRequest { screen, role, secs })
+        };
+        r.apply(None, vec![], hold(Some(0), Role::Weather));
+        let s = r.until("one hold", |s| s.screens[0].hold.is_some());
+        let h = s.screens[0].hold.as_ref().unwrap();
+        assert_eq!(h.role, "weather");
+        assert!(h.left_secs > 15.0 && h.left_secs <= 20.0, "{h:?}");
+        assert_eq!(s.screens[0].role, "cpu", "the loop's role stays reported");
+        assert!(s.screens[1].hold.is_none() && s.play.is_none());
+        r.apply(None, vec![], hold(None, Role::Gif(0)));
+        let s = r.until("a GIF on the rack", |s| s.play.is_some());
+        let play = s.play.unwrap();
+        assert_eq!((play.id.as_str(), play.kind), ("gif:cat", "gif"));
+        assert_eq!(play.title, "cat");
+        r.control.send(Control::Stop).unwrap();
+        r.until("the loops again", |s| {
+            s.play.is_none() && s.screens.iter().all(|s| s.hold.is_none())
+        });
+    }
 }
diff --git a/crates/core/src/model/place.rs b/crates/core/src/model/place.rs
new file mode 100644
index 0000000..f9c6fb2
--- /dev/null
+++ b/crates/core/src/model/place.rs
@@ -0,0 +1,70 @@
+#[cfg(test)]
+mod tests {
+    use super::super::*;
+    use crate::shows::schedule::Request;
+
+    fn model(roles: Vec<Role>) -> Model {
+        let mut m = Model::new(Thresholds::default());
+        m.set_screens(vec![roles; 2], vec![15.0; 2]);
+        for s in &mut m.screens {
+            s.set_since(0.0);
+        }
+        m
+    }
+
+    #[test]
+    fn a_place_follows_the_loop() {
+        let mut m = model(vec![Role::Cpu, Role::Mem, Role::Cpu]);
+        m.tick(5.0);
+        let p = m.place(0, 5.0).unwrap();
+        assert_eq!((p.entry, p.next), (Some(0), Some(1)));
+        assert_eq!((p.elapsed, p.dwell), (5.0, 15.0));
+        assert!(!p.waiting);
+        // one at a time: the other screen waits
+        m.set_one_at_a_time(true);
+        m.tick(15.1);
+        let p: Vec<_> = (0..2).map(|i| m.place(i, 15.1).unwrap()).collect();
+        assert_eq!(p.iter().filter(|p| p.waiting).count(), 1);
+        assert!(p.iter().all(|p| p.next == Some(1)), "also in the change");
+        assert_eq!(m.place(9, 15.1), None);
+    }
+
+    #[test]
+    fn a_role_that_cannot_show_is_not_next() {
+        let mut m = model(vec![Role::Cpu, Role::Sen, Role::Mem]);
+        m.tick(5.0);
+        assert_eq!(m.place(0, 5.0).unwrap().next, Some(2));
+        let m = model(vec![Role::Cpu]);
+        assert_eq!(m.place(0, 5.0).unwrap().next, None);
+    }
+
+    #[test]
+    fn a_place_stands_still_under_a_hold() {
+        let mut m = model(vec![Role::Cpu, Role::Mem]);
+        m.tick(5.0);
+        m.hold(Some(0), Role::Weather, 30.0, 5.0).unwrap();
+        for now in [6.0, 20.0, 34.0] {
+            m.tick(now);
+            let p = m.place(0, now).unwrap();
+            assert_eq!((p.elapsed, p.waiting), (5.0, false), "at {now}");
+        }
+        m.tick(40.0);
+        let p = m.place(0, 40.0).unwrap();
+        assert!((p.elapsed - 9.6).abs() < 1e-6, "{}", p.elapsed);
+    }
+
+    #[test]
+    fn a_place_stands_still_during_a_show() {
+        let mut m = model(vec![Role::Cpu, Role::Mem]);
+        m.tick(5.0);
+        assert!(m.request_show(Request::Random));
+        m.tick(5.05);
+        assert!(m.show_run().is_some());
+        let before = m.place(0, 5.05).unwrap().elapsed;
+        assert!((before - 5.05).abs() < 1e-6, "{before}");
+        m.tick(12.0);
+        assert!((m.place(0, 12.0).unwrap().elapsed - before).abs() < 1e-6);
+        m.stop_show(12.0);
+        assert!((m.place(0, 12.0).unwrap().elapsed - before).abs() < 1e-6);
+    }
+}
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-app -p rackscreen-core --features rackscreen-app/sim,rackscreen-app/pi -- --skip shows::
```

Expected: it does not compile, among others with

```text
error[E0609]: no field `hold` on type `hub::ScreenStatus`
error[E0609]: no field `play` on type `hub::StatusSnapshot`
```

- [ ] **Step 3: Write the code** (`plan_apply 8 code`)

<!-- patch 8 code -->
~~~~diff
diff --git a/crates/app/src/hub.rs b/crates/app/src/hub.rs
index 12d1848..7130047 100644
--- a/crates/app/src/hub.rs
+++ b/crates/app/src/hub.rs
@@ -297,6 +297,36 @@ pub struct ScreenStatus {
     pub cycle_progress: f64,
     /// `role`, `show`, `night`, `pattern` or `identify`.
     pub showing: &'static str,
+    /// Place of the current role in `roles`, which can list a role twice;
+    /// `None` while a role that was taken out is still up.
+    pub entry: Option<usize>,
+    /// How long the current role has been up, of `dwell_secs`. Stands still
+    /// under a held widget or a show, like the loop.
+    pub elapsed_secs: f64,
+    pub dwell_secs: f64,
+    /// The time is over; the screen waits for its turn to change.
+    pub waiting: bool,
+    /// The place in `roles` that comes next.
+    pub next: Option<usize>,
+    /// A widget shown over the loop.
+    pub hold: Option<HoldStatus>,
+}
+
+#[derive(Clone, Debug, Serialize, PartialEq)]
+pub struct HoldStatus {
+    pub role: String,
+    pub left_secs: f64,
+}
+
+/// What plays on the whole rack.
+#[derive(Clone, Debug, Serialize, PartialEq)]
+pub struct PlayStatus {
+    /// A show's id, or the role that every screen holds.
+    pub id: String,
+    pub title: String,
+    /// `show`, `gif` or `widget`.
+    pub kind: &'static str,
+    pub left_secs: f64,
 }
 
 #[derive(Clone, Debug, Serialize, PartialEq)]
@@ -403,6 +433,9 @@ pub fn gif_status(name: &str, used: bool, state: &GifState) -> GifStatus {
 pub struct StatusSnapshot {
     pub night: NightStatus,
     pub screens: Vec<ScreenStatus>,
+    pub play: Option<PlayStatus>,
+    /// Seconds until the next scheduled show, when one will come.
+    pub next_show_secs: Option<f64>,
     pub links: Vec<LinkStatus>,
     pub stats: Vec<ScreenStat>,
     pub tiles: Vec<TileStatus>,
diff --git a/crates/app/src/runloop.rs b/crates/app/src/runloop.rs
index 180c440..908d531 100644
--- a/crates/app/src/runloop.rs
+++ b/crates/app/src/runloop.rs
@@ -22,8 +22,8 @@ use rackscreen_display::{DisplayCmd, Mailbox, PushStats};
 use rackscreen_render::frame::Orient;
 
 use crate::hub::{
-    gif_status, Apply, Control, GifStatus, Hub, LinkStatus, NightStatus, ScreenStat, ScreenStatus,
-    StatusSnapshot,
+    gif_status, Apply, Control, GifStatus, HoldStatus, Hub, LinkStatus, NightStatus, PlayStatus,
+    ScreenStat, ScreenStatus, StatusSnapshot,
 };
 use crate::live::LiveConfig;
 use crate::night::{NightFrame, NightPhase};
@@ -229,6 +229,11 @@ fn merge_push(acc: &mut PushStats, p: PushStats) {
     acc.bytes += p.bytes;
 }
 
+/// Status times to a tenth of a second.
+fn tenths(secs: Secs) -> f64 {
+    (secs * 10.0).round() / 10.0
+}
+
 /// The next frame deadline: one tick after the last, or `now` when the loop
 /// fell more than a tick behind it (no burst of catch-up frames).
 pub fn advance(deadline: Instant, tick: Duration, now: Instant) -> Instant {
@@ -417,7 +422,10 @@ impl RenderLoop {
             model.set_unix_now(unix);
             model.set_utc_offset_secs(offset);
             self.drain_events(&mut model, &mut heard, now);
+            // someone is watching what they asked for: report it at once
+            let mut report = false;
             while let Ok(c) = self.control_rx.try_recv() {
+                report = true;
                 match c {
                     Control::Identify { secs } => {
                         let secs = secs.clamp(1.0, IDENTIFY_MAX_SECS);
@@ -532,7 +540,8 @@ impl RenderLoop {
             self.sen_demand
                 .send_if_modified(|on| std::mem::replace(on, want) != want);
             if let Some(hub) = &self.hub {
-                if tick_now >= next_status {
+                let due = tick_now >= next_status;
+                if due {
                     let t = tick_now;
                     let secs = t.duration_since(last_status).as_secs_f32().max(1e-3);
                     last_status = t;
@@ -553,6 +562,8 @@ impl RenderLoop {
                         };
                         merge_push(&mut push_acc[i], p);
                     }
+                }
+                if due || report {
                     hub.publish_status(
                         self.snapshot(&model, phase, now, pattern, &heard, &web_stats),
                     );
@@ -754,6 +765,36 @@ impl RenderLoop {
             .collect()
     }
 
+    /// The running show, or the widget that every screen of a rack holds.
+    fn playing(&self, model: &Model, now: Secs) -> Option<PlayStatus> {
+        if let Some(run) = model.show_run() {
+            return Some(PlayStatus {
+                id: run.def.id.to_string(),
+                title: run.def.name.to_string(),
+                kind: "show",
+                left_secs: tenths(run.left(now)),
+            });
+        }
+        let holds: Vec<_> = (0..self.screens.len())
+            .map(|i| model.hold_on(i))
+            .collect::<Option<_>>()?;
+        let last = holds.last()?;
+        if holds.len() < 2 || holds.iter().any(|h| h.role != last.role) {
+            return None;
+        }
+        let id = self.role_name(last.role);
+        let gif = matches!(last.role, Role::Gif(_));
+        Some(PlayStatus {
+            title: match id.split_once(':') {
+                Some((_, name)) => name.to_string(),
+                None => last.role.title().to_string(),
+            },
+            kind: if gif { "gif" } else { "widget" },
+            left_secs: tenths(holds.iter().map(|h| h.left(now)).fold(0.0, f64::max)),
+            id,
+        })
+    }
+
     fn snapshot(
         &self,
         model: &Model,
@@ -776,6 +817,7 @@ impl RenderLoop {
             .map(|s| {
                 let st = model.screen(s.index);
                 let role = model.current_role(s.index);
+                let place = model.place(s.index, now);
                 ScreenStatus {
                     index: s.index,
                     role: self.role_name(role),
@@ -789,6 +831,15 @@ impl RenderLoop {
                     cycle_secs: st.map_or(0, |st| st.cycle_secs().round() as u64),
                     cycle_progress: st.map_or(0.0, |st| st.progress(now)),
                     showing,
+                    entry: place.and_then(|p| p.entry),
+                    elapsed_secs: place.map_or(0.0, |p| tenths(p.elapsed)),
+                    dwell_secs: place.map_or(0.0, |p| p.dwell),
+                    waiting: place.is_some_and(|p| p.waiting),
+                    next: place.and_then(|p| p.next),
+                    hold: model.hold_on(s.index).map(|h| HoldStatus {
+                        role: self.role_name(h.role),
+                        left_secs: tenths(h.left(now)),
+                    }),
                 }
             })
             .collect();
@@ -798,6 +849,8 @@ impl RenderLoop {
                 active: phase != NightPhase::Day,
             },
             screens,
+            play: self.playing(model, now),
+            next_show_secs: model.next_show_in(now).map(tenths),
             links: link_rows(model.link(), self.live.links, heard, model),
             stats: stats.to_vec(),
             tiles: model.tiles().into_iter().map(Into::into).collect(),
diff --git a/crates/core/src/model.rs b/crates/core/src/model.rs
index 16a8ac1..8de4ff2 100644
--- a/crates/core/src/model.rs
+++ b/crates/core/src/model.rs
@@ -17,8 +17,10 @@ use std::sync::Arc;
 
 mod holds;
 mod live;
+mod place;
 
 pub use live::Moves;
+pub use place::Place;
 
 /// Dwell per role on a cycling screen when the caller gives none.
 pub const DEFAULT_CYCLE_SECS: Secs = 15.0;
diff --git a/crates/core/src/model/place.rs b/crates/core/src/model/place.rs
index f9c6fb2..36bee2b 100644
--- a/crates/core/src/model/place.rs
+++ b/crates/core/src/model/place.rs
@@ -1,3 +1,46 @@
+//! Where each loop stands, for the web UI's timeline.
+
+use super::Model;
+use crate::anim::Secs;
+
+/// A screen's place in its loop. Under a held widget or a show the loop
+/// stands still, and so does this.
+#[derive(Clone, Copy, Debug, PartialEq)]
+pub struct Place {
+    /// The current entry; `None` while a role that left the loop is still up.
+    pub entry: Option<usize>,
+    /// Seconds the current entry has been up, and how long it stays.
+    pub elapsed: Secs,
+    pub dwell: Secs,
+    /// The time is over; the screen waits for its turn to change.
+    pub waiting: bool,
+    /// The entry that comes, without the ones that cannot show now.
+    pub next: Option<usize>,
+}
+
+impl Model {
+    pub fn place(&self, screen: usize, now: Secs) -> Option<Place> {
+        let s = self.screens.get(screen)?;
+        // a show moved the dwell past its end when it began; a hold will
+        // when it is over
+        let show_end = self.shows.current().map(|r| r.started + r.total());
+        let covered = self.hold_on(screen).map(|h| h.covers_from);
+        let at = match (show_end, covered) {
+            (Some(end), _) => end.max(now),
+            (None, Some(from)) => from.min(now),
+            (None, None) => now,
+        };
+        let next = s.coming(|r| self.role_available(r));
+        Some(Place {
+            entry: s.entry(),
+            elapsed: s.elapsed(at),
+            dwell: s.cycle_secs(),
+            waiting: at == now && next.is_some() && s.ready_to_transition(now),
+            next,
+        })
+    }
+}
+
 #[cfg(test)]
 mod tests {
     use super::super::*;
diff --git a/crates/core/src/screens.rs b/crates/core/src/screens.rs
index ec45530..a849053 100644
--- a/crates/core/src/screens.rs
+++ b/crates/core/src/screens.rs
@@ -186,6 +186,14 @@ impl ScreenState {
             .or_else(|| left.then_some((self.current + 1) % n))
     }
 
+    /// The entry that comes: where a running transition goes, else `next_entry`.
+    pub fn coming(&self, can_show: impl Fn(Role) -> bool) -> Option<usize> {
+        match self.transition_started {
+            Some(_) => Some(self.target),
+            None => self.next_entry(can_show),
+        }
+    }
+
     /// The current role cannot show but another entry can, so the screen
     /// should leave it now (`request_leave`).
     pub fn stranded(&self, can_show: impl Fn(Role) -> bool) -> bool {
diff --git a/crates/core/src/shows/schedule.rs b/crates/core/src/shows/schedule.rs
index 3bfaafd..8c95991 100644
--- a/crates/core/src/shows/schedule.rs
+++ b/crates/core/src/shows/schedule.rs
@@ -81,6 +81,11 @@ impl ShowRun {
         self.out_start() + self.phase_secs()
     }
 
+    /// Seconds until the panels have their roles back.
+    pub fn left(&self, now: Secs) -> Secs {
+        (self.started + self.total() - now).max(0.0)
+    }
+
     /// Seconds into the run, with a hair of slack so `started + 0.2` lands
     /// in the next phase despite float rounding.
     fn elapsed(&self, now: Secs) -> Secs {
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-app -p rackscreen-core --features rackscreen-app/sim,rackscreen-app/pi -- --skip shows:: &
cargo test -p rackscreen-core --lib -- shows:: &
wait
cargo clippy -p rackscreen-app -p rackscreen-core --all-targets --features rackscreen-app/sim,rackscreen-app/pi -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: report where every loop stands

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 9: `PATCH /api/config` and one way to save

**Files:**
- Create: `crates/web/src/config_patch.rs`
- Modify: `crates/web/Cargo.toml` (`serde_ignored = "0.1"`), `crates/web/src/config_api.rs` (code and tests), `crates/web/src/lib.rs`, `crates/web/src/status.rs`
- Test: `crates/web/tests/api.rs`

**Interfaces:**
- Consumes: `apply_kind`, `ApplyKind`, `SupervisorCmd::Apply` (Task 7).
- Produces:
  - `PATCH /api/config` with `{ "set": {path: value}, "expect": {path: value} }`
  - every save answers `{ config, secrets, rev, restart, apply }`; `apply` is `none | live | monitor | process`, `restart` is `none | monitor | process`
  - `GET /api/config` has `rev` too, `GET /api/status` has the same hash as `config_rev`; `POST /api/config/validate` has `apply`
  - 409 answers `{ error, config, secrets, rev }`

**Rules:**
- A path is keys and list places joined by dots (`screens.0.roles`). What it is in must exist; `serde_ignored` finds keys the config does not know, also inside a value.
- `expect` compares with what the client saw: secrets are `null`, 25 equals 25.0, 0.3 equals the `f32` nearest to it, and a list that is left out when empty equals `[]`.
- `config_rev` hashes the file, so an edit over SSH counts.
- A live change and one that needs a monitor restart both send `SupervisorCmd::Apply`; the supervisor compares with what runs.

- [ ] **Step 1: Write the failing tests** (`plan_apply 9 tests`)

<!-- patch 9 tests -->
~~~~diff
diff --git a/crates/web/src/config_api.rs b/crates/web/src/config_api.rs
index 6c29956..0c11383 100644
--- a/crates/web/src/config_api.rs
+++ b/crates/web/src/config_api.rs
@@ -410,24 +410,23 @@ mod tests {
     }
 
     #[test]
-    fn restart_kind_follows_what_changed() {
-        let a = Config::default();
-        assert_eq!(restart_kind(&a, &a), "none");
-        let mut b = a.clone();
-        b.display.fps = 30;
-        assert_eq!(restart_kind(&a, &b), "monitor");
-        let mut c = a.clone();
-        c.web.port = 1;
-        assert_eq!(restart_kind(&a, &c), "process");
-        let mut d = b.clone();
-        d.web.password = "x".into();
-        assert_eq!(restart_kind(&a, &d), "process");
-        let mut e = a.clone();
-        e.gif_search.giphy_key = "k".into();
-        assert_eq!(
-            restart_kind(&a, &e),
-            "none",
-            "the search keys need no restart"
-        );
+    fn only_a_monitor_or_process_change_is_a_restart() {
+        use ApplyKind::*;
+        assert_eq!([None, Live].map(restart), ["none", "none"]);
+        assert_eq!([Monitor, Process].map(restart), ["monitor", "process"]);
+    }
+
+    #[test]
+    fn the_rev_follows_the_file() {
+        let dir = tempfile::tempdir().unwrap();
+        let path = dir.path().join("config.yaml");
+        let missing = config_rev(&path);
+        std::fs::write(&path, "a: 1\n").unwrap();
+        let a = config_rev(&path);
+        assert_eq!(a.len(), 16);
+        assert_ne!(a, missing);
+        assert_eq!(a, config_rev(&path));
+        std::fs::write(&path, "a: 2\n").unwrap();
+        assert_ne!(a, config_rev(&path));
     }
 }
diff --git a/crates/web/src/config_patch.rs b/crates/web/src/config_patch.rs
new file mode 100644
index 0000000..38285b8
--- /dev/null
+++ b/crates/web/src/config_patch.rs
@@ -0,0 +1,108 @@
+#[cfg(test)]
+mod tests {
+    use super::*;
+    use rackscreen_app::config::RoleEntry;
+    use serde_json::json;
+
+    fn map(v: Value) -> Map<String, Value> {
+        v.as_object().unwrap().clone()
+    }
+
+    fn stored() -> Config {
+        let mut c = Config::default();
+        c.github.token = "old".into();
+        c
+    }
+
+    #[test]
+    fn sets_fields_places_and_whole_blocks() {
+        let c = patched(
+            &stored(),
+            map(json!({
+                "shows.every_mins": 20,
+                "screens.1.roles": ["moon", {"role": "iss", "secs": 30}],
+                "screens.0.roles.0": "weather",
+                "gifs": [{"name": "cat", "url": "https://example.com/cat.gif"}],
+                "power.mode": "off",
+                "github": {"enabled": true},
+            })),
+        )
+        .unwrap();
+        let mut want = stored();
+        want.shows.every_mins = 20;
+        want.screens[1].roles = vec![
+            "moon".into(),
+            RoleEntry {
+                role: "iss".into(),
+                secs: Some(30),
+            },
+        ];
+        want.screens[0].roles[0] = "weather".into();
+        want.gifs = c.gifs.clone();
+        want.power.mode = c.power.mode;
+        want.github.enabled = true;
+        assert_eq!(c, want, "and nothing else, the token included");
+        assert_eq!(c.gifs[0].name, "cat");
+        assert_ne!(c.power.mode, stored().power.mode);
+    }
+
+    #[test]
+    fn secrets_are_kept_cleared_and_set() {
+        let token = |v: Value| {
+            patched(&stored(), map(json!({ "github.token": v })))
+                .unwrap()
+                .github
+                .token
+        };
+        assert_eq!(token(Value::Null), "old");
+        assert_eq!(token(json!("")), "");
+        assert_eq!(token(json!("new")), "new");
+    }
+
+    #[test]
+    fn unknown_paths_and_bad_values_are_errors() {
+        for (path, value) in [
+            ("nope", json!(1)),
+            ("shows.nope", json!(1)),
+            ("nope.every_mins", json!(1)),
+            ("shows.every_mins.x", json!(1)),
+            ("screens.4.cycle_secs", json!(20)),
+            ("screens.x.cycle_secs", json!(20)),
+            ("screens.0.nope", json!(1)),
+            ("screens.0.roles", json!([{"role": "cpu", "nope": 1}])),
+            ("", json!(1)),
+        ] {
+            let e = patched(&stored(), map(json!({ path: value }))).unwrap_err();
+            assert_eq!(e.0, axum::http::StatusCode::BAD_REQUEST, "{path}");
+            assert!(e.1.contains("unknown setting"), "{path}: {}", e.1);
+        }
+        let e = patched(&stored(), map(json!({"shows.every_mins": "often"}))).unwrap_err();
+        assert!(e.1.contains("often"), "{}", e.1);
+    }
+
+    #[test]
+    fn expect_compares_like_a_config() {
+        let mut c = stored();
+        c.display.brightness = 0.3;
+        c.location.lat = Some(52.0);
+        let (masked, _) = crate::config_api::masked(&c).unwrap();
+        let off = |expect: Value| unexpected(&masked, &map(expect)).map(str::to_string);
+        assert_eq!(
+            off(json!({
+                "display.brightness": 0.3,
+                "location.lat": 52,
+                "gifs": [],
+                "location.lon": null,
+                "github.token": null,
+                "screens.0.roles": masked["screens"][0]["roles"],
+            })),
+            None
+        );
+        assert_eq!(off(json!({"location.lat": 52.5})).unwrap(), "location.lat");
+        assert_eq!(off(json!({"display.fps": 61})).unwrap(), "display.fps");
+        assert_eq!(
+            off(json!({"screens.0.roles": []})).unwrap(),
+            "screens.0.roles"
+        );
+    }
+}
diff --git a/crates/web/tests/api.rs b/crates/web/tests/api.rs
index 2221af7..d3465ee 100644
--- a/crates/web/tests/api.rs
+++ b/crates/web/tests/api.rs
@@ -206,7 +206,17 @@ async fn status_has_the_documented_shape() {
     let (st, _, body) = send(&f.app, get("/api/status")).await;
     assert_eq!(st, StatusCode::OK);
     for key in [
-        "monitor", "night", "screens", "links", "stats", "tiles", "host", "age_ms",
+        "monitor",
+        "night",
+        "screens",
+        "play",
+        "next_show_secs",
+        "links",
+        "stats",
+        "tiles",
+        "host",
+        "age_ms",
+        "config_rev",
     ] {
         assert!(body.get(key).is_some(), "{key} missing: {body}");
     }
@@ -252,7 +262,7 @@ async fn config_round_trip_masks_merges_and_asks_for_a_restart() {
     assert_eq!(body["config"]["display"]["fps"], 30);
     assert_eq!(body["config"]["jellyfin"]["api_key"], Value::Null);
     assert_eq!(body["secrets"]["jellyfin.api_key"], true);
-    assert_eq!(rx.try_recv().unwrap(), SupervisorCmd::RestartMonitor);
+    assert_eq!(rx.try_recv().unwrap(), SupervisorCmd::Apply);
     let stored = Config::load_or_default(&f.hub.config_path).unwrap();
     assert_eq!(stored.display.fps, 30);
     assert_eq!(
@@ -346,6 +356,97 @@ async fn config_round_trip_masks_merges_and_asks_for_a_restart() {
     );
 }
 
+fn patch(body: Value) -> Request<Body> {
+    post_json("PATCH", "/api/config", body, true, None)
+}
+
+#[tokio::test]
+async fn a_patch_sets_some_paths_and_applies_them() {
+    let f = fixture("");
+    let rx = f.hub.supervisor_mailbox();
+    let (_, _, before) = send(&f.app, get("/api/config")).await;
+    let (st, _, body) = send(
+        &f.app,
+        patch(json!({
+            "set": {"screens.0.roles": ["moon", "cpu"], "shows.every_mins": 20},
+            "expect": {"shows.every_mins": before["config"]["shows"]["every_mins"]},
+        })),
+    )
+    .await;
+    assert_eq!(st, StatusCode::OK, "{body}");
+    assert_eq!(
+        (&body["apply"], &body["restart"]),
+        (&json!("live"), &json!("none"))
+    );
+    assert_eq!(
+        body["config"]["screens"][0]["roles"],
+        json!(["moon", "cpu"])
+    );
+    assert_eq!(body["config"]["github"]["token"], Value::Null);
+    assert_eq!(rx.try_recv().unwrap(), SupervisorCmd::Apply);
+    let stored = Config::load_or_default(&f.hub.config_path).unwrap();
+    assert_eq!(stored.shows.every_mins, 20);
+    assert_eq!(stored.github.token, "ghp_stored");
+    // the revision is the one the status and the config report
+    assert_ne!(body["rev"], before["rev"]);
+    let (_, _, status) = send(&f.app, get("/api/status")).await;
+    assert_eq!(status["config_rev"], body["rev"]);
+    let (_, _, now) = send(&f.app, get("/api/config")).await;
+    assert_eq!(now["rev"], body["rev"]);
+    // the same again changes nothing
+    let (_, _, body) = send(&f.app, patch(json!({"set": {"shows.every_mins": 20}}))).await;
+    assert_eq!(body["apply"], "none");
+    assert!(rx.try_recv().is_err());
+    // a hardware field opens the displays again
+    let (_, _, body) = send(&f.app, patch(json!({"set": {"display.fps": 30}}))).await;
+    assert_eq!(
+        (&body["apply"], &body["restart"]),
+        (&json!("monitor"), &json!("monitor"))
+    );
+    assert_eq!(rx.try_recv().unwrap(), SupervisorCmd::Apply);
+}
+
+#[tokio::test]
+async fn a_refused_patch_changes_nothing() {
+    let f = fixture("");
+    let rx = f.hub.supervisor_mailbox();
+    let file = || std::fs::read(&f.hub.config_path).unwrap();
+    let before = file();
+    for (set, why) in [
+        (
+            json!({"shows.every_mins": 20, "shows.nope": 1}),
+            "shows.nope",
+        ),
+        (
+            json!({"shows.every_mins": 20, "screens.0.roles": ["foo"]}),
+            "foo",
+        ),
+        (json!({"shows.every_mins": "often"}), "often"),
+    ] {
+        let (st, _, body) = send(&f.app, patch(json!({ "set": set }))).await;
+        assert_eq!(st, StatusCode::BAD_REQUEST, "{body}");
+        assert!(body["error"].as_str().unwrap().contains(why), "{body}");
+    }
+    let (st, _, body) = send(
+        &f.app,
+        patch(json!({
+            "set": {"shows.every_mins": 20},
+            "expect": {"shows.every_mins": 99},
+        })),
+    )
+    .await;
+    assert_eq!(st, StatusCode::CONFLICT);
+    assert!(body["error"].as_str().unwrap().contains("shows.every_mins"));
+    assert_ne!(body["config"]["shows"]["every_mins"], 99);
+    assert_eq!(body["config"]["github"]["token"], Value::Null);
+    assert!(body["rev"].is_string() && body["secrets"].is_object());
+    // arming needs a password, on this way too
+    let (st, _, _) = send(&f.app, patch(json!({"set": {"power.mode": "armed"}}))).await;
+    assert_eq!(st, StatusCode::FORBIDDEN);
+    assert_eq!(file(), before);
+    assert!(rx.try_recv().is_err());
+}
+
 #[tokio::test]
 async fn yaml_round_trip() {
     let f = fixture("");
@@ -715,7 +816,10 @@ async fn yaml_goes_through_the_same_checks_as_the_form() {
         ),
     )
     .await;
-    assert_eq!(body, json!({"ok": true, "restart": "none"}));
+    assert_eq!(
+        body,
+        json!({"ok": true, "restart": "none", "apply": "none"})
+    );
 }
 
 #[tokio::test]
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test --no-fail-fast -p rackscreen-web
```

Expected: it does not compile, among others with

```text
error[E0432]: unresolved import `ApplyKind`
```

- [ ] **Step 3: Write the code** (`plan_apply 9 code`)

`Cargo.lock` is not in the block; the next cargo command adds `serde_ignored` to it. Commit it with the task.

<!-- patch 9 code -->
~~~~diff
diff --git a/crates/web/Cargo.toml b/crates/web/Cargo.toml
index 518e86b..b23d4f0 100644
--- a/crates/web/Cargo.toml
+++ b/crates/web/Cargo.toml
@@ -13,6 +13,7 @@ rackscreen-ops = { path = "../ops", default-features = false }
 anyhow.workspace = true
 serde.workspace = true
 serde_json.workspace = true
+serde_ignored = "0.1"
 tokio = { workspace = true, features = ["rt-multi-thread", "macros", "time", "sync", "process", "io-util"] }
 tokio-stream = { version = "0.1", features = ["sync"] }
 tracing.workspace = true
diff --git a/crates/web/src/config_api.rs b/crates/web/src/config_api.rs
index 0c11383..2c58eae 100644
--- a/crates/web/src/config_api.rs
+++ b/crates/web/src/config_api.rs
@@ -1,19 +1,23 @@
-//! `/api/config`: the config as JSON with secrets masked, saving with a hot
-//! restart, the raw YAML, and validation without saving.
+//! `/api/config`: the config as JSON with secrets masked, saving (whole or
+//! some paths) and applying it, the raw YAML, and validation without saving.
 
+use std::path::Path;
 use std::sync::Arc;
 use std::time::Duration;
 
 use axum::extract::State;
 use axum::http::header::SET_COOKIE;
-use axum::http::HeaderMap;
+use axum::http::{HeaderMap, StatusCode};
 use axum::response::{IntoResponse, Response};
 use axum::Json;
 use rackscreen_app::config::Config;
 use rackscreen_app::hub::SupervisorCmd;
+use rackscreen_app::live::{apply_kind, ApplyKind};
 use serde::Deserialize;
-use serde_json::{Map, Value};
+use serde_json::{json, Map, Value};
+use sha2::{Digest, Sha256};
 
+use crate::config_patch::{patched, unexpected, PatchBody};
 use crate::{ApiError, ApiResult, AppState};
 
 /// Dotted paths of the fields that never reach the browser.
@@ -33,8 +37,12 @@ pub const SECRET_PATHS: [&str; 13] = [
     "gif_search.tenor_key",
 ];
 
-fn get_path<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
-    path.split('.').try_fold(v, |cur, k| cur.get(k))
+/// The value at a dotted path; a number is a place in a list.
+pub fn get_path<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
+    path.split('.').try_fold(v, |cur, k| match cur {
+        Value::Array(a) => a.get(k.parse::<usize>().ok()?),
+        _ => cur.get(k),
+    })
 }
 
 fn get_path_mut<'a>(v: &'a mut Value, path: &str) -> Option<&'a mut Value> {
@@ -92,35 +100,46 @@ pub fn merge_secrets(incoming: &mut Value, stored: &Value) {
     }
 }
 
-/// `{ "config": ..., "secrets": ... }` for `cfg`.
-pub fn masked(cfg: &Config) -> Result<(Value, Map<String, Value>), ApiError> {
+/// `cfg` as JSON, secrets included.
+pub fn to_json(cfg: &Config) -> Result<Value, ApiError> {
     let mut v = serde_json::to_value(cfg).map_err(|e| ApiError::internal(e.to_string()))?;
     // a default `power:` block is skipped in the file; the UI still needs it
     if v.get("power").is_none() {
         v["power"] =
             serde_json::to_value(&cfg.power).map_err(|e| ApiError::internal(e.to_string()))?;
     }
+    Ok(v)
+}
+
+/// `cfg` as JSON without its secrets, and which of them are set.
+pub fn masked(cfg: &Config) -> Result<(Value, Map<String, Value>), ApiError> {
+    let mut v = to_json(cfg)?;
     let secrets = mask_secrets(&mut v);
     Ok((v, secrets))
 }
 
-/// What a save needs: the monitor only, the whole process (the `web:`
-/// block changed), or nothing (no change, or only `gif_search:`, which the
-/// web server reads from the file on every search).
-pub fn restart_kind(old: &Config, new: &Config) -> &'static str {
-    let monitor_sees = Config {
-        gif_search: new.gif_search.clone(),
-        ..old.clone()
-    };
-    if old.web != new.web {
-        "process"
-    } else if monitor_sees != *new {
-        "monitor"
-    } else {
-        "none"
+/// What of the running service starts over: `none`, `monitor` or `process`.
+fn restart(kind: ApplyKind) -> &'static str {
+    match kind {
+        ApplyKind::None | ApplyKind::Live => "none",
+        ApplyKind::Monitor | ApplyKind::Process => kind.name(),
     }
 }
 
+/// A short hash of the config file, so a client sees that it changed, also
+/// when it was edited over SSH.
+pub fn config_rev(path: &Path) -> String {
+    let text = std::fs::read(path).unwrap_or_default();
+    hex::encode(&Sha256::digest(&text)[..8])
+}
+
+/// `{ "config": ..., "secrets": ..., "rev": ... }` for the stored `cfg`.
+fn answer(state: &AppState, cfg: &Config) -> Result<Value, ApiError> {
+    let (config, secrets) = masked(cfg)?;
+    let rev = config_rev(&state.hub.config_path);
+    Ok(json!({ "config": config, "secrets": secrets, "rev": rev }))
+}
+
 fn load_stored(state: &AppState) -> Result<Config, ApiError> {
     Config::load_or_default(&state.hub.config_path)
         .map_err(|e| ApiError::internal(format!("{e:#}")))
@@ -128,10 +147,7 @@ fn load_stored(state: &AppState) -> Result<Config, ApiError> {
 
 pub async fn get_config(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
     let cfg = load_stored(&state)?;
-    let (config, secrets) = masked(&cfg)?;
-    Ok(Json(
-        serde_json::json!({ "config": config, "secrets": secrets }),
-    ))
+    Ok(Json(answer(&state, &cfg)?))
 }
 
 #[derive(Deserialize)]
@@ -178,7 +194,7 @@ fn check_armed(stored: &Config, cfg: &Config) -> Result<(), ApiError> {
     let unguarded = |c: &Config| c.power.mode == Mode::Armed && c.web.password.is_empty();
     if unguarded(cfg) && !unguarded(stored) {
         return Err(ApiError(
-            axum::http::StatusCode::FORBIDDEN,
+            StatusCode::FORBIDDEN,
             crate::power::NEEDS_PASSWORD.into(),
         ));
     }
@@ -187,20 +203,16 @@ fn check_armed(stored: &Config, cfg: &Config) -> Result<(), ApiError> {
 
 /// Every candidate config, from the form or the YAML editor, goes through
 /// here before it is called valid or saved: validation plus the bind check.
-/// Returns the restart a save would need.
-fn check(state: &AppState, stored: &Config, cfg: &Config) -> Result<&'static str, ApiError> {
+fn check(state: &AppState, stored: &Config, cfg: &Config) -> Result<(), ApiError> {
     cfg.validate()?;
     check_armed(stored, cfg)?;
-    check_bind(stored, cfg, state.port)?;
-    Ok(restart_kind(stored, cfg))
+    check_bind(stored, cfg, state.port)
 }
 
 /// The incoming JSON merged with the stored secrets, normalised and checked.
 fn parse_incoming(state: &AppState, mut incoming: Value) -> Result<(Config, Config), ApiError> {
     let stored = load_stored(state)?;
-    let stored_json =
-        serde_json::to_value(&stored).map_err(|e| ApiError::internal(e.to_string()))?;
-    merge_secrets(&mut incoming, &stored_json);
+    merge_secrets(&mut incoming, &to_json(&stored)?);
     let mut cfg: Config = serde_json::from_value(incoming)
         .map_err(|e| ApiError::bad_request(format!("config: {e}")))?;
     cfg.normalize()?;
@@ -216,16 +228,16 @@ fn parse_yaml(state: &AppState, yaml: &str) -> Result<(Config, Config), ApiError
     Ok((stored, cfg))
 }
 
-/// Save `cfg`, update the password, ask the supervisor, answer. A password
+/// Save `cfg`, update the password, have it applied, answer. A password
 /// change keeps the session that made it (or starts one when the request
 /// had none, e.g. the first password set) and ends every other.
-async fn save_and_restart(
+async fn save_and_apply(
     state: &Arc<AppState>,
     headers: &HeaderMap,
     stored: Config,
     cfg: Config,
 ) -> Result<Response, ApiError> {
-    let kind = restart_kind(&stored, &cfg);
+    let kind = apply_kind(&stored, &cfg);
     let mut new_cookie = None;
     if stored != cfg {
         cfg.save(&state.hub.config_path)
@@ -237,14 +249,20 @@ async fn save_and_restart(
             new_cookie = Some(state.new_session());
         }
     }
-    let (config, secrets) = masked(&cfg)?;
-    match kind {
-        "monitor" => {
-            if !state.hub.request(SupervisorCmd::RestartMonitor) {
-                tracing::warn!("config saved, but no supervisor to restart the monitor");
-            }
+    let mut body = answer(state, &cfg)?;
+    body["restart"] = restart(kind).into();
+    body["apply"] = kind.name().into();
+    let ask = |cmd| {
+        if !state.hub.request(cmd) {
+            tracing::warn!("config saved, but no supervisor to apply it");
         }
-        "process" => {
+    };
+    match kind {
+        ApplyKind::None => {}
+        // the supervisor compares with what runs, and restarts the monitor
+        // when it has to; two quick saves then restart it only once
+        ApplyKind::Live | ApplyKind::Monitor => ask(SupervisorCmd::Apply),
+        ApplyKind::Process => {
             let hub = state.hub.clone();
             // let the answer leave first
             tokio::spawn(async move {
@@ -254,14 +272,8 @@ async fn save_and_restart(
                 }
             });
         }
-        _ => {}
     }
-    let mut resp = Json(serde_json::json!({
-        "config": config,
-        "secrets": secrets,
-        "restart": kind,
-    }))
-    .into_response();
+    let mut resp = Json(body).into_response();
     if let Some(id) = new_cookie {
         resp.headers_mut().insert(
             SET_COOKIE,
@@ -278,7 +290,27 @@ pub async fn put_config(
 ) -> Result<Response, ApiError> {
     let _lock = state.config_lock.lock().await;
     let (stored, cfg) = parse_incoming(&state, body.config)?;
-    save_and_restart(&state, &headers, stored, cfg).await
+    save_and_apply(&state, &headers, stored, cfg).await
+}
+
+/// Change some paths (`PatchBody`), all or none. When an expected value is
+/// no longer stored the answer is 409 with the config as it is now.
+pub async fn patch_config(
+    State(state): State<Arc<AppState>>,
+    headers: HeaderMap,
+    Json(body): Json<PatchBody>,
+) -> Result<Response, ApiError> {
+    let _lock = state.config_lock.lock().await;
+    let stored = load_stored(&state)?;
+    let mut now = answer(&state, &stored)?;
+    if let Some(path) = unexpected(&now["config"], &body.expect) {
+        now["error"] = format!("{path} was changed somewhere else").into();
+        return Ok((StatusCode::CONFLICT, Json(now)).into_response());
+    }
+    let mut cfg = patched(&stored, body.set)?;
+    cfg.normalize()?;
+    check(&state, &stored, &cfg)?;
+    save_and_apply(&state, &headers, stored, cfg).await
 }
 
 /// `{"config": ...}` or `{"yaml": "..."}`: the same checks as the save.
@@ -299,9 +331,10 @@ pub async fn validate(
     };
     Ok(Json(match r {
         Ok((stored, cfg)) => {
-            serde_json::json!({ "ok": true, "restart": restart_kind(&stored, &cfg) })
+            let kind = apply_kind(&stored, &cfg);
+            json!({ "ok": true, "restart": restart(kind), "apply": kind.name() })
         }
-        Err(e) => serde_json::json!({ "ok": false, "error": e.1 }),
+        Err(e) => json!({ "ok": false, "error": e.1 }),
     }))
 }
 
@@ -315,7 +348,7 @@ pub async fn get_yaml(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
             .to_yaml()
             .map_err(|e| ApiError::internal(format!("{e:#}")))?
     };
-    Ok(Json(serde_json::json!({ "yaml": yaml })))
+    Ok(Json(json!({ "yaml": yaml })))
 }
 
 #[derive(Deserialize)]
@@ -330,7 +363,7 @@ pub async fn put_yaml(
 ) -> Result<Response, ApiError> {
     let _lock = state.config_lock.lock().await;
     let (stored, cfg) = parse_yaml(&state, &body.yaml)?;
-    save_and_restart(&state, &headers, stored, cfg).await
+    save_and_apply(&state, &headers, stored, cfg).await
 }
 
 #[cfg(test)]
diff --git a/crates/web/src/config_patch.rs b/crates/web/src/config_patch.rs
index 38285b8..18651e3 100644
--- a/crates/web/src/config_patch.rs
+++ b/crates/web/src/config_patch.rs
@@ -1,3 +1,115 @@
+//! `PATCH /api/config`: set some dotted paths of the stored config, all of
+//! them or none. Pure; `config_api` loads, checks, saves and applies.
+
+use rackscreen_app::config::Config;
+use serde::Deserialize;
+use serde_json::{Map, Value};
+
+use crate::config_api::{get_path, merge_secrets};
+use crate::ApiError;
+
+/// `{"set": {"screens.0.cycle_secs": 20}, "expect": {"screens.0.cycle_secs": 15}}`
+#[derive(Deserialize)]
+#[serde(deny_unknown_fields)]
+pub struct PatchBody {
+    pub set: Map<String, Value>,
+    /// What the client thinks is stored; when it is not, nothing is set.
+    #[serde(default)]
+    pub expect: Map<String, Value>,
+}
+
+fn unknown(path: &str) -> ApiError {
+    ApiError::bad_request(format!("unknown setting: {path}"))
+}
+
+/// Set `path` in `v`. A key may be new (a field left out of the JSON when it
+/// is empty), but what it is in must exist; so must a place in a list.
+fn set_path(v: &mut Value, path: &str, to: Value) -> Result<(), ApiError> {
+    let (parent, key) = match path.rsplit_once('.') {
+        Some((p, k)) => (p.split('.').try_fold(v, step), k),
+        None => (Some(v), path),
+    };
+    match parent {
+        Some(Value::Object(o)) => {
+            o.insert(key.to_string(), to);
+            Ok(())
+        }
+        Some(list @ Value::Array(_)) => {
+            *step(list, key).ok_or_else(|| unknown(path))? = to;
+            Ok(())
+        }
+        _ => Err(unknown(path)),
+    }
+}
+
+fn step<'a>(v: &'a mut Value, key: &str) -> Option<&'a mut Value> {
+    match v {
+        Value::Object(o) => o.get_mut(key),
+        Value::Array(a) => a.get_mut(key.parse::<usize>().ok()?),
+        _ => None,
+    }
+}
+
+/// `stored` with the paths of `set` changed, not validated yet. Secrets
+/// follow the rule of the whole config: `null` keeps, `""` clears.
+pub fn patched(stored: &Config, set: Map<String, Value>) -> Result<Config, ApiError> {
+    let before = crate::config_api::to_json(stored)?;
+    let mut json = before.clone();
+    // sorted, so a block comes before the paths in it
+    let mut set: Vec<(String, Value)> = set.into_iter().collect();
+    set.sort_by(|a, b| a.0.cmp(&b.0));
+    for (path, to) in set {
+        set_path(&mut json, &path, to)?;
+    }
+    merge_secrets(&mut json, &before);
+    let mut ignored = None;
+    let cfg = serde_ignored::deserialize(json, |path| {
+        ignored.get_or_insert_with(|| path.to_string());
+    })
+    .map_err(|e| ApiError::bad_request(format!("config: {e}")))?;
+    match ignored {
+        Some(path) => Err(unknown(&path)),
+        None => Ok(cfg),
+    }
+}
+
+/// The first path of `expect` whose value in `masked` (the config as the
+/// client sees it) is another one.
+pub fn unexpected<'a>(masked: &Value, expect: &'a Map<String, Value>) -> Option<&'a str> {
+    expect
+        .iter()
+        .find(|(path, want)| !same(get_path(masked, path).unwrap_or(&Value::Null), want))
+        .map(|(path, _)| path.as_str())
+}
+
+/// Equal for the config: 25 is 25.0, the `f32` nearest to 0.3 is 0.3, and a
+/// field that is left out when empty is the same as an empty one.
+fn same(a: &Value, b: &Value) -> bool {
+    let empty = |v: &Value| match v {
+        Value::Null => true,
+        Value::String(s) => s.is_empty(),
+        Value::Array(a) => a.is_empty(),
+        _ => false,
+    };
+    match (a, b) {
+        (Value::Number(x), Value::Number(y)) => {
+            x == y
+                || (x.is_f64() || y.is_f64())
+                    && x.as_f64().map(|n| n as f32) == y.as_f64().map(|n| n as f32)
+        }
+        (Value::Array(x), Value::Array(y)) => {
+            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
+        }
+        (Value::Object(x), Value::Object(y)) => {
+            let get = |o: &Map<String, Value>, k: &String| o.get(k).cloned().unwrap_or(Value::Null);
+            x.keys()
+                .chain(y.keys())
+                .all(|k| same(&get(x, k), &get(y, k)))
+        }
+        _ => a == b || empty(a) && empty(b),
+    }
+}
+
 #[cfg(test)]
 mod tests {
     use super::*;
diff --git a/crates/web/src/lib.rs b/crates/web/src/lib.rs
index dd28b80..a5a5f86 100644
--- a/crates/web/src/lib.rs
+++ b/crates/web/src/lib.rs
@@ -5,6 +5,7 @@
 pub mod auth;
 pub mod bambu;
 pub mod config_api;
+pub mod config_patch;
 pub mod control;
 pub mod gif_memory;
 pub mod gif_search;
@@ -85,7 +86,9 @@ pub fn router(state: Arc<AppState>) -> Router {
         .route("/shows/{id}/card.png", get(show_cards::card))
         .route(
             "/config",
-            get(config_api::get_config).put(config_api::put_config),
+            get(config_api::get_config)
+                .put(config_api::put_config)
+                .patch(config_api::patch_config),
         )
         .route(
             "/config/yaml",
diff --git a/crates/web/src/status.rs b/crates/web/src/status.rs
index 0ac834d..591b18d 100644
--- a/crates/web/src/status.rs
+++ b/crates/web/src/status.rs
@@ -43,6 +43,10 @@ pub fn status_json(state: &AppState) -> Value {
         serde_json::to_value(state.hub.monitor()).expect("monitor serialises"),
     );
     obj.insert("age_ms".into(), age_ms.into());
+    obj.insert(
+        "config_rev".into(),
+        crate::config_api::config_rev(&state.hub.config_path).into(),
+    );
     obj.insert(
         "host".into(),
         serde_json::to_value(host::host_info()).expect("host serialises"),
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-web
cargo clippy -p rackscreen-web --all-targets -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(web): PATCH config, and live changes without a restart

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

---

### Task 10: Show now, stop, and what the old UI says

**Files:**
- Modify: `crates/web/src/control.rs`, `crates/web/src/lib.rs`, `crates/app/src/hub.rs` (`Default` on `ScreenStatus`)
- Modify: `web/src/mock/index.ts`, `web/src/components/yaml-editor.tsx`, `web/src/pages/system.tsx`, `README.md`
- Test: `crates/web/tests/api.rs`

**Interfaces:**
- Consumes: `HoldRequest`, `SupervisorCmd::Hold`, `SupervisorCmd::Stop` (Task 7), `HoldRefused` and the hold constants (Task 3).
- Produces: `POST /api/control/show` `{ role, screen?, secs? }` and `POST /api/control/stop`.

**Rules:**
- 400 for an unknown widget, screen or time; 409 with the reason during a show, at night, during a power takeover and while the test pattern is on; 503 without a running monitor.
- Both requests go through the supervisor: the widget's source may have to start first, and stop must stay behind the show it ends.
- The mock API restarted on every save or never; it now follows the same rule as the Pi.

- [ ] **Step 1: Write the failing tests** (`plan_apply 10 tests`)

<!-- patch 10 tests -->
~~~~diff
diff --git a/crates/web/tests/api.rs b/crates/web/tests/api.rs
index d3465ee..96f25a9 100644
--- a/crates/web/tests/api.rs
+++ b/crates/web/tests/api.rs
@@ -633,6 +633,66 @@ async fn control_endpoints_validate_before_reaching_the_loop() {
     assert_eq!(st, StatusCode::BAD_REQUEST, "no login started");
 }
 
+#[tokio::test]
+async fn show_now_checks_then_asks_the_supervisor() {
+    use rackscreen_app::hub::{ControlHandle, HoldRequest, ScreenStatus, StatusSnapshot};
+    use rackscreen_core::theme::Role;
+    let f = fixture("");
+    let show = |body: Value| post_json("POST", "/api/control/show", body, true, None);
+    let stop = || post_json("POST", "/api/control/stop", json!({}), true, None);
+    for bad in [
+        json!({"role": "nope"}),
+        json!({"role": "gif:nope"}),
+        json!({"role": "moon", "screen": 9}),
+        json!({"role": "moon", "secs": 2}),
+        json!({"role": "moon", "secs": 301}),
+    ] {
+        let (st, _, body) = send(&f.app, show(bad)).await;
+        assert_eq!(st, StatusCode::BAD_REQUEST, "{body}");
+    }
+    for req in [show(json!({"role": "moon"})), stop()] {
+        let (st, _, _) = send(&f.app, req).await;
+        assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE, "no monitor");
+    }
+    let (events, _events) = std::sync::mpsc::channel();
+    let (control, _loop) = std::sync::mpsc::channel();
+    f.hub.set_control(Some(ControlHandle { events, control }));
+    let rx = f.hub.supervisor_mailbox();
+    let showing = |showing| {
+        f.hub.publish_status(StatusSnapshot {
+            screens: vec![ScreenStatus {
+                showing,
+                ..Default::default()
+            }],
+            ..Default::default()
+        })
+    };
+    for (what, why) in [("show", "show"), ("night", "night"), ("pattern", "pattern")] {
+        showing(what);
+        let (st, _, body) = send(&f.app, show(json!({"role": "moon"}))).await;
+        assert_eq!(st, StatusCode::CONFLICT);
+        assert!(body["error"].as_str().unwrap().contains(why), "{body}");
+    }
+    assert!(rx.try_recv().is_err());
+    showing("role");
+    // the moon is in no default loop; 30 s when not said
+    let (st, _, body) = send(&f.app, show(json!({"role": "moon"}))).await;
+    assert_eq!(st, StatusCode::OK, "{body}");
+    let want = |screen, role, secs| SupervisorCmd::Hold(HoldRequest { screen, role, secs });
+    assert_eq!(rx.try_recv().unwrap(), want(None, Role::Moon, 30));
+    let one = json!({"role": "cpu", "screen": 1, "secs": 300});
+    let (st, _, _) = send(&f.app, show(one)).await;
+    assert_eq!(st, StatusCode::OK);
+    assert_eq!(rx.try_recv().unwrap(), want(Some(1), Role::Cpu, 300));
+    let (st, _, _) = send(&f.app, stop()).await;
+    assert_eq!(st, StatusCode::OK);
+    assert_eq!(
+        rx.try_recv().unwrap(),
+        SupervisorCmd::Stop,
+        "in line behind the shows"
+    );
+}
+
 #[tokio::test]
 async fn a_foreign_origin_cannot_watch_or_write() {
     let f = fixture("");
~~~~

- [ ] **Step 2: Run them to see them fail**

```bash
cargo test -p rackscreen-web --test api
```

Expected: it does not compile, among others with

```text
error[E0277]: the trait bound `ScreenStatus: Default` is not satisfied
```

- [ ] **Step 3: Write the code** (`plan_apply 10 code`)

<!-- patch 10 code -->
~~~~diff
diff --git a/README.md b/README.md
index 809bb29..eb7c5f1 100644
--- a/README.md
+++ b/README.md
@@ -315,9 +315,14 @@ The running service serves a website on port 8740 (`web:` in the config; `bind:
 - **Power** — the UPS safe shutdown: status and actions, the setup checklist, triggers with recommendations, history; see [UPS safe shutdown](#ups-safe-shutdown).
 - **Display**, **Shows**, **Logs** (live stream with level filter and search) and **System** (version and one-click update, web password, the raw YAML with validation, config backup and restore, restart).
 
-Saving validates the config, writes it atomically and restarts the monitor in-process (about a second; the panels go dark briefly) while the website stays up. A change to the `web:` block restarts the whole process; systemd brings it back and the page reconnects. Secrets (tokens, API keys, passwords) are never sent to the browser; a field shows whether one is set and can be replaced or cleared.
+Saving validates the config, writes it atomically and changes the running panels over to it at once: they keep their picture, and only sources whose settings changed fetch again. A change to the number of screens, their wiring, rotation or SPI clock, or to `display.fps` or `display.spi_chunk` opens the displays again (about a second; the panels go dark briefly) while the website stays up. A change to the `web:` block restarts the whole process; systemd brings it back and the page reconnects. Secrets (tokens, API keys, passwords) are never sent to the browser; a field shows whether one is set and can be replaced or cleared.
 
-Everything the UI does is a JSON API under `/api` (`/api/status`, `/api/config`, `/api/control/...`, `/api/live` for frames, `/api/logs/stream` for logs). Non-GET requests need the header `X-RackScreen: 1`; with a password set, a session cookie.
+Everything the UI does is a JSON API under `/api` (`/api/status`, `/api/config`, `/api/control/...`, `/api/live` for frames, `/api/logs/stream` for logs). `PATCH /api/config` changes a few settings by path, `POST /api/control/show` puts any widget on one screen or all of them for 3 to 300 seconds, and `POST /api/control/stop` ends that and a running show. Non-GET requests need the header `X-RackScreen: 1`; with a password set, a session cookie.
+
+    curl -X PATCH http://<pi>:8740/api/config -H 'X-RackScreen: 1' -H 'Content-Type: application/json' \
+      -d '{"set": {"screens.0.roles": ["cpu", "moon"], "shows.every_mins": 20}}'
+    curl -X POST http://<pi>:8740/api/control/show -H 'X-RackScreen: 1' -H 'Content-Type: application/json' \
+      -d '{"role": "weather", "screen": 0, "secs": 30}'
 
 ## Tailscale
 
diff --git a/crates/app/src/hub.rs b/crates/app/src/hub.rs
index 7130047..ad1ffab 100644
--- a/crates/app/src/hub.rs
+++ b/crates/app/src/hub.rs
@@ -286,7 +286,7 @@ pub struct ControlHandle {
 
 // ---------------------------------------------------------------- status
 
-#[derive(Clone, Debug, Serialize, PartialEq)]
+#[derive(Clone, Debug, Serialize, PartialEq, Default)]
 pub struct ScreenStatus {
     pub index: usize,
     pub role: String,
diff --git a/crates/web/src/control.rs b/crates/web/src/control.rs
index a8b9389..be8adac 100644
--- a/crates/web/src/control.rs
+++ b/crates/web/src/control.rs
@@ -1,12 +1,14 @@
-//! `/api/control/*`: identify, test pattern, jump to a role, play a show,
-//! a transition test, night override and a hot restart.
+//! `/api/control/*`: identify, test pattern, jump to a role, show a widget
+//! now, play a show, stop both, a transition test, night override and a hot
+//! restart.
 
 use std::sync::Arc;
 
 use axum::extract::State;
 use axum::Json;
 use rackscreen_app::config::Config;
-use rackscreen_app::hub::{Control, ControlHandle, SupervisorCmd};
+use rackscreen_app::hub::{Control, ControlHandle, HoldRequest, SupervisorCmd};
+use rackscreen_core::hold::{HoldRefused, DEFAULT_HOLD_SECS, MAX_HOLD_SECS, MIN_HOLD_SECS};
 use serde::Deserialize;
 use serde_json::{json, Value};
 
@@ -96,6 +98,79 @@ pub async fn role(
     )
 }
 
+/// Why nothing can go over the loops now, from what the panels show.
+fn covered(showing: Option<&str>) -> Option<&'static str> {
+    match showing? {
+        "show" => Some(HoldRefused::Show.message()),
+        "night" => Some(HoldRefused::Night.message()),
+        "pattern" | "identify" => Some("The test pattern is on: turn it off first."),
+        _ => None,
+    }
+}
+
+#[derive(Deserialize)]
+pub struct ShowBody {
+    pub role: String,
+    /// One screen (0-based), or all of them when left out.
+    pub screen: Option<usize>,
+    #[serde(default = "default_hold")]
+    pub secs: u32,
+}
+
+fn default_hold() -> u32 {
+    DEFAULT_HOLD_SECS
+}
+
+/// Hold any widget over a screen's loop for a while, in that loop or not.
+pub async fn show(
+    State(state): State<Arc<AppState>>,
+    Json(body): Json<ShowBody>,
+) -> ApiResult<Value> {
+    let cfg = Config::load_or_default(&state.hub.config_path)
+        .map_err(|e| ApiError::internal(format!("{e:#}")))?;
+    let role = cfg
+        .pickable_roles()
+        .into_iter()
+        .find(|r| cfg.role_name(*r) == body.role)
+        .ok_or_else(|| ApiError::bad_request(format!("unknown role '{}'", body.role)))?;
+    if body.screen.is_some_and(|i| i >= cfg.screens.len()) {
+        return Err(ApiError::bad_request(HoldRefused::NoScreen.message()));
+    }
+    if !(MIN_HOLD_SECS..=MAX_HOLD_SECS).contains(&body.secs) {
+        return Err(ApiError::bad_request(format!(
+            "secs must be {MIN_HOLD_SECS} to {MAX_HOLD_SECS}"
+        )));
+    }
+    handle(&state)?;
+    let outage = state.hub.power_status().and_then(|p| p.view);
+    if outage.is_some_and(|v| v.takeover) {
+        return Err(ApiError::conflict(HoldRefused::Power.message()));
+    }
+    let status = state.hub.status();
+    if let Some(why) = covered(status.screens.first().map(|s| s.showing)) {
+        return Err(ApiError::conflict(why));
+    }
+    // the supervisor starts the widget's source when no loop needs it
+    let asked = state.hub.request(SupervisorCmd::Hold(HoldRequest {
+        screen: body.screen,
+        role,
+        secs: body.secs,
+    }));
+    if !asked {
+        return Err(ApiError::unavailable("no supervisor is listening"));
+    }
+    Ok(Json(json!({ "ok": true })))
+}
+
+/// End every widget shown that way and the running show.
+pub async fn stop(State(state): State<Arc<AppState>>) -> ApiResult<Value> {
+    handle(&state)?;
+    if !state.hub.request(SupervisorCmd::Stop) {
+        return Err(ApiError::unavailable("no supervisor is listening"));
+    }
+    Ok(Json(json!({ "ok": true })))
+}
+
 #[derive(Deserialize)]
 pub struct PlayBody {
     pub show: String,
@@ -128,7 +203,7 @@ pub async fn night(
             )))
         }
     };
-    // kept in the hub, so a monitor restart (every config save) keeps it;
+    // kept in the hub, so a monitor restart keeps it;
     // without a running loop it applies once the monitor is back
     let applied = state.hub.set_night_override(v);
     Ok(Json(json!({ "ok": true, "applied": applied })))
@@ -147,13 +222,8 @@ pub fn transition_test_refusal(
     roles: impl Fn(usize) -> Option<usize>,
     screens: usize,
 ) -> Option<String> {
-    match showing {
-        Some("show") => return Some("Wait for the show to finish first.".into()),
-        Some("night") => return Some("The panels are asleep: switch night mode off first.".into()),
-        Some("pattern" | "identify") => {
-            return Some("The test pattern is on: turn it off first.".into())
-        }
-        _ => {}
+    if let Some(why) = covered(showing) {
+        return Some(why.into());
     }
     match screen {
         Some(i) if i >= screens => Some(format!("There is no screen {}.", i + 1)),
diff --git a/crates/web/src/lib.rs b/crates/web/src/lib.rs
index a5a5f86..bdc1c70 100644
--- a/crates/web/src/lib.rs
+++ b/crates/web/src/lib.rs
@@ -98,6 +98,8 @@ pub fn router(state: Arc<AppState>) -> Router {
         .route("/control/identify", post(control::identify))
         .route("/control/pattern", post(control::pattern))
         .route("/control/role", post(control::role))
+        .route("/control/show", post(control::show))
+        .route("/control/stop", post(control::stop))
         .route("/control/play", post(control::play))
         .route("/control/transition-test", post(control::transition_test))
         .route("/control/night", post(control::night))
diff --git a/web/src/components/yaml-editor.tsx b/web/src/components/yaml-editor.tsx
index e7a7072..5cc7699 100644
--- a/web/src/components/yaml-editor.tsx
+++ b/web/src/components/yaml-editor.tsx
@@ -189,7 +189,7 @@ export default function YamlEditor() {
           {check.state === "ok" && (
             <>
               <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-success" />
-              <span className="text-muted-foreground">Valid. Saving restarts the panels.</span>
+              <span className="text-muted-foreground">Valid. Most changes show at once.</span>
             </>
           )}
           {check.state === "error" && (
diff --git a/web/src/mock/index.ts b/web/src/mock/index.ts
index 132ead6..ffc189e 100644
--- a/web/src/mock/index.ts
+++ b/web/src/mock/index.ts
@@ -275,12 +275,21 @@ function validate(c: Config): string | null {
   return null
 }
 
+/** What the displays were opened with; any other change applies at once. */
+const hardware = (c: Config) =>
+  JSON.stringify([
+    c.screens.map((s) => [s.spi, s.cs, s.dc, s.rst, s.rotate, s.hflip, s.hz]),
+    c.display.fps,
+    c.display.spi_chunk,
+  ])
+
 function save(incoming: Config, fromYaml: boolean) {
   const err = validate(incoming)
   if (err) return json(400, { error: err })
   const webChanged =
     JSON.stringify({ ...state.config.web, password: null }) !==
     JSON.stringify({ ...incoming.web, password: null })
+  const restart = webChanged ? "process" : hardware(state.config) === hardware(incoming) ? "none" : "monitor"
   for (const p of SECRET_PATHS) {
     const v = getAt(incoming, p)
     if (fromYaml) {
@@ -292,9 +301,6 @@ function save(incoming: Config, fromYaml: boolean) {
   let c = structuredClone(incoming)
   for (const p of SECRET_PATHS) c = setAt(c, p, null)
   state.config = c
-  const onlySearch =
-    JSON.stringify({ ...state.config, gif_search: null }) === JSON.stringify({ ...c, gif_search: null })
-  const restart = webChanged ? "process" : onlySearch ? "none" : "monitor"
   if (webChanged) {
     state.started = Math.floor(Date.now() / 1000) + 4
     state.offline = true
@@ -303,7 +309,7 @@ function save(incoming: Config, fromYaml: boolean) {
     state.restartingUntil = Date.now() + 1500
     state.monitorSince = Math.floor(Date.now() / 1000) + 1
   }
-  pushLog("INFO", `config saved; restarting the ${restart}`)
+  pushLog("INFO", restart === "none" ? "settings applied" : `config saved; restarting the ${restart}`)
   return json(200, { config: maskedConfig(), secrets: secretsMap(), restart })
 }
 
diff --git a/web/src/pages/system.tsx b/web/src/pages/system.tsx
index e771517..3c8e5de 100644
--- a/web/src/pages/system.tsx
+++ b/web/src/pages/system.tsx
@@ -385,7 +385,7 @@ function ConfigSection() {
           <AlertDialogHeader>
             <AlertDialogTitle>Restore {pending?.name}?</AlertDialogTitle>
             <AlertDialogDescription>
-              It replaces the whole config, secrets included, after it passes validation. The panels restart.
+              It replaces the whole config, secrets included, after it passes validation.
               {d.changes.length > 0 && " Unsaved changes on the other pages are dropped."}
             </AlertDialogDescription>
           </AlertDialogHeader>
~~~~

- [ ] **Step 4: Run the tests and the linter**

```bash
cargo fmt --all --check
cargo test -p rackscreen-web
cargo clippy -p rackscreen-web -p rackscreen-app --all-targets --features rackscreen-app/sim,rackscreen-app/pi -- -D warnings
```

Expected: every test passes, no warnings.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat(web): show a widget now, and stop

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

- [ ] **Step 6: Run the whole CI set**

```bash
npm --prefix web run build && npm --prefix web run lint
cargo fmt --all --check
cargo clippy --workspace --all-targets --features sim,pi -- -D warnings
cargo clippy --no-default-features --features pi -- -D warnings
cargo clippy --no-default-features --features sim -- -D warnings
cargo test --workspace --features sim,pi
cargo test -p rackscreen-app --features rackscreen-app/sim,rackscreen-app/pi --test fps_60 -- --ignored --nocapture
```

Expected: no warnings, 1121 tests pass, and `fps_60` reports about 60 fps on all four screens.

- [ ] **Step 7: Try it in the simulator**

```bash
cp config.example.yaml /tmp/rs.yaml
cargo run --features sim -- run --sim --config /tmp/rs.yaml --web-port 9000
```

In a second shell:

```bash
api() { curl -s -X "$1" "http://127.0.0.1:9000/api/$2" -H 'X-RackScreen: 1' -H 'Content-Type: application/json' -d "$3"; echo; }
since() { curl -s http://127.0.0.1:9000/api/status | grep -o '"since_unix":[0-9]*'; }
since
api PATCH config '{"set":{"screens.0.roles":["moon","cpu"],"display.brightness":0.4}}' | grep -o '"apply":"[a-z]*"'
api POST control/show '{"role":"weather","screen":0,"secs":20}'
api POST control/stop '{}'
sleep 2; since
curl -s http://127.0.0.1:9000/api/status | grep -c '"left_secs"'
api PATCH config '{"set":{"display.fps":30}}' | grep -o '"apply":"[a-z]*"'
sleep 3; since
```

Expected: `"apply":"live"`, `{"ok":true}` twice, the same `since_unix` before and after (the monitor kept running), `0` (the stop ended the hold), then `"apply":"monitor"` and a new `since_unix`. At night (the example config has a night window) the show answers why not; switch it off first with `api POST control/night '{"mode":"off"}'`.

---

## On the Pi, after the release

This needs a release on the Pi (push, tag, `sudo rackscreen update`), so it waits for Silke's go-ahead. The `ui-redesign` branch can do it after any step, because the current UI keeps working.

- [ ] Note `render_ms`, `push_ms` and `fps` per screen from `/api/status`, and the service's memory, before the update and after.
- [ ] Move a widget to another screen while watching both panels: no dark panel, and no widget falls back to its waiting screen.
- [ ] Change the brightness: every panel follows at once. Change `prometheus.poll_secs`: only the Prometheus widgets wait for data for a moment.
- [ ] Show a widget that is in no loop, and stop it: its source starts, and stops after the hold.
- [ ] Rotate a screen: the panels go dark for about a second, as before.

## What this plan covers

| Spec | Task |
|---|---|
| `PATCH`: paths together, 400, 409, secrets, answer | 9 |
| `apply_kind` | 7 |
| `SourceSet`, one code path, data forgotten | 4, 6 |
| `Control::Apply`, queue emptied first, GIFs move by link | 4, 5, 7 |
| Loop edits keep the picture | 1 |
| Restart as fallback, with the reason in the log | 7 |
| Status fields, `config_rev` | 8, 9 |
| Show now and stop | 2, 3, 7, 10 |
| Applied equals freshly started | 5 |

Sources, history, pictures and strips are step 2 of the spec and get their own plan.
