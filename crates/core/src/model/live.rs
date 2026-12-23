//! Changing the model's settings while it runs: loops, thresholds, the
//! numbers behind `Role::Gif` and `Role::Ha`, and forgetting the data of a
//! source that stopped.

use super::*;
use crate::gif::GifState;
use crate::source_id::SourceId;

/// Where the entries of a list went when the list was edited. An entry that
/// is gone gets a number past the end, so it keeps its data while a panel
/// still shows it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Moves {
    to: Vec<u16>,
    /// The first number past everything placed.
    next: u16,
}

impl Moves {
    /// Match the entries of `old` to equal ones in `new`, each used once and
    /// the same place first.
    pub fn between<T: PartialEq>(old: &[T], new: &[T]) -> Moves {
        let mut to: Vec<Option<usize>> = vec![None; old.len()];
        let mut taken = vec![false; new.len()];
        for (i, o) in old.iter().enumerate() {
            if new.get(i) == Some(o) {
                to[i] = Some(i);
                taken[i] = true;
            }
        }
        for (i, o) in old.iter().enumerate() {
            if to[i].is_none() {
                to[i] = (0..new.len()).find(|&j| !taken[j] && new[j] == *o);
                if let Some(j) = to[i] {
                    taken[j] = true;
                }
            }
        }
        let mut next = new.len();
        let to = to
            .into_iter()
            .map(|j| {
                j.unwrap_or_else(|| {
                    next += 1;
                    next - 1
                }) as u16
            })
            .collect();
        Moves {
            to,
            next: next as u16,
        }
    }

    /// The new number of `i`.
    pub fn at(&self, i: u16) -> u16 {
        let i = i as usize;
        // numbers past the old list are left-overs of an earlier edit
        self.to
            .get(i)
            .copied()
            .unwrap_or_else(|| self.next + (i - self.to.len()) as u16)
    }
}

impl Model {
    pub fn set_thresholds(&mut self, t: Thresholds) {
        self.thresholds = t;
    }

    /// Take over edited loops (`ScreenState::set_entries`): what the panels
    /// show stays. The number of screens cannot change while running.
    pub fn update_screen_entries(&mut self, entries: Vec<Vec<Entry>>, now: Secs) {
        debug_assert_eq!(entries.len(), self.screens.len());
        for (s, e) in self.screens.iter_mut().zip(entries) {
            s.set_entries(e, now);
        }
    }

    /// The config's GIF or entity list changed: give every loop, hold and
    /// decoded GIF its new number. `slots` are the entities as the new
    /// config has them; one that only moved keeps its state and sparkline.
    pub fn renumber(&mut self, gifs: &Moves, ha: &Moves, slots: Vec<HaSlot>) {
        let role = |r: Role| match r {
            Role::Gif(i) => Role::Gif(gifs.at(i)),
            Role::Ha(i) => Role::Ha(ha.at(i)),
            r => r,
        };
        for s in &mut self.screens {
            s.renumber(role);
        }
        for h in self.holds.iter_mut().flatten() {
            h.role = role(h.role);
            h.over = h.over.map(role);
        }
        for (i, state) in std::mem::take(&mut self.gifs).into_iter().enumerate() {
            *self.gif_slot(gifs.at(i as u16)) = state;
        }
        for id in &mut self.parting {
            if let SourceId::Gif(i) = id {
                *i = gifs.at(*i);
            }
        }
        let old = std::mem::take(&mut self.ha);
        self.ha = slots.into_iter().map(HaState::new).collect();
        for (i, mut state) in old.into_iter().enumerate() {
            let j = ha.at(i as u16);
            if let Some(new) = self.ha.get_mut(j as usize) {
                state.slot = new.slot.clone();
                *new = state;
            } else if self.on_screen(Role::Ha(j)) {
                self.ha
                    .resize_with(j as usize + 1, || HaState::new(HaSlot::default()));
                self.ha[j as usize] = state;
            }
        }
    }

    /// A loop has `role`, or a panel still shows it.
    pub fn on_screen(&self, role: Role) -> bool {
        self.screens.iter().any(|s| s.holds(role))
            || self
                .holds
                .iter()
                .flatten()
                .any(|h| h.role == role || h.over == Some(role))
    }

    /// Drop what sources that stopped have sent: old data must not pass for
    /// live, and a source started again begins from nothing. A widget that
    /// was taken off a screen keeps its picture until the panel has changed.
    pub fn forget(&mut self, sources: &[SourceId]) {
        for id in sources {
            if self.widgets_of(*id).is_empty() {
                self.forget_one(*id);
            } else if !self.parting.contains(id) {
                self.parting.push(*id);
            }
        }
    }

    /// The widgets on a panel or in a loop of a source that only runs for them.
    fn widgets_of(&self, id: SourceId) -> Vec<Role> {
        let all: Vec<Role> = match id {
            SourceId::Gif(i) => vec![Role::Gif(i)],
            SourceId::PortWatch => vec![Role::PortWatch],
            SourceId::AiModels => vec![Role::AiModels],
            SourceId::Sen => vec![Role::Sen],
            SourceId::HomeAssistant => (0..self.ha.len()).map(|i| Role::Ha(i as u16)).collect(),
            _ => Vec::new(),
        };
        all.into_iter().filter(|r| self.on_screen(*r)).collect()
    }

    /// Forget the sources in `parting` once no panel fades out from their
    /// widget any more. One that is still asked for started again, with other
    /// settings: it begins from nothing at once. A GIF is the same picture
    /// then, with another number at most.
    pub(super) fn part(&mut self) {
        for id in std::mem::take(&mut self.parting) {
            let widgets = self.widgets_of(id);
            let asked = widgets.iter().any(|r| {
                self.screens.iter().any(|s| s.wants(*r))
                    || self.holds.iter().flatten().any(|h| h.role == *r)
            });
            match id {
                SourceId::Gif(_) if asked => {}
                _ if asked || widgets.is_empty() => self.forget_one(id),
                _ => self.parting.push(id),
            }
        }
    }

    fn forget_one(&mut self, id: SourceId) {
        if let Some(link) = id.link() {
            self.links.forget(link);
        }
        match id {
            SourceId::Pods => {
                let s = &mut self.state;
                (s.pods_running, s.pods_pending) = (0, 0);
                (s.pods_failed, s.pods_total) = (0, 0);
                s.have_pods = false;
            }
            SourceId::Nodes => {
                let s = &mut self.state;
                (s.nodes_ready, s.nodes_total) = (0, 0);
                s.nodes_not_ready.clear();
                s.have_nodes = false;
            }
            SourceId::Prometheus => self.forget_prometheus(),
            SourceId::ArgoCd => {
                self.apps = AppsState::default();
                self.deploys = DeployLog::default();
            }
            SourceId::QBittorrent => {
                self.state.torrents.clear();
            }
            SourceId::Arr => {
                self.media.download = None;
                self.media.last_added = None;
            }
            SourceId::Electricity => {
                self.electricity = ElectricityState::default();
                self.renewable_hist = Hourly::new();
            }
            SourceId::PortWatch => self.portwatch = None,
            SourceId::AiModels => self.ai_models = None,
            SourceId::Jellyfin => {
                self.jellyfin = JellyfinState::default();
                self.forget_track(crate::event::MusicSource::Jellyfin);
            }
            SourceId::Spotify => self.forget_track(crate::event::MusicSource::Spotify),
            SourceId::Bambu => self.printer = PrinterState::default(),
            SourceId::HomeAssistant => {
                for h in &mut self.ha {
                    *h = HaState::new(std::mem::take(&mut h.slot));
                }
            }
            SourceId::Astro => self.sky = SkyState::default(),
            SourceId::Weather => {
                self.weather = WeatherState::default();
                self.air = AirState::default();
            }
            SourceId::Rain => {
                self.rain = RainState::default();
            }
            SourceId::Iss => self.iss = IssState::default(),
            SourceId::Github => {
                self.github = GithubState::default();
                self.ci = CiState::default();
            }
            SourceId::Sen => self.sen = SenState::default(),
            // it may only have moved: freed when no loop has it
            SourceId::Gif(i) => *self.gif_slot(i) = GifState::Loading,
        }
    }

    fn forget_prometheus(&mut self) {
        let fresh = Model::new(self.thresholds);
        let old = std::mem::take(&mut self.state);
        self.state = ClusterState {
            // from the cluster's API and qBittorrent, not from Prometheus
            pods_running: old.pods_running,
            pods_pending: old.pods_pending,
            pods_failed: old.pods_failed,
            pods_total: old.pods_total,
            nodes_ready: old.nodes_ready,
            nodes_total: old.nodes_total,
            nodes_not_ready: old.nodes_not_ready,
            torrents: old.torrents,
            have_pods: old.have_pods,
            have_nodes: old.have_nodes,
            ..ClusterState::default()
        };
        self.net = fresh.net;
        self.traffic = fresh.traffic;
        self.restarts = fresh.restarts;
        self.uptime = fresh.uptime;
        self.fans = fresh.fans;
        self.mains = fresh.mains;
        self.load = fresh.load;
        self.media = MediaState {
            download: self.media.download.take(),
            last_added: self.media.last_added.take(),
            ..fresh.media
        };
        self.cpu_hist = fresh.cpu_hist;
        self.mem_hist = fresh.mem_hist;
        self.net_hist = fresh.net_hist;
        self.traffic_hist = fresh.traffic_hist;
        self.restarts_hist = fresh.restarts_hist;
        self.mains_hist = fresh.mains_hist;
        self.ups_nominal_w = None;
        if !self.ups_nut {
            // upsd has its own readings and its own watts
            self.ups = fresh.ups;
        }
        if self.nut_watts.is_none() {
            self.watts_hist = fresh.watts_hist;
            self.watts_hour = fresh.watts_hour;
            self.watts_external = false;
        }
        self.exporter_missing.clear();
    }

    fn forget_track(&mut self, source: crate::event::MusicSource) {
        match source {
            crate::event::MusicSource::Spotify => self.music.spotify = None,
            crate::event::MusicSource::Jellyfin => self.music.jellyfin = None,
        }
        if self.music.current().is_none() {
            self.music = MusicState::default();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gif::{GifFrames, GifRef, FRAME_BYTES};

    fn gif(index: u16) -> Event {
        let frames = GifFrames::new(vec![(vec![index as u8; FRAME_BYTES], 50)]).unwrap();
        Event::Gif {
            index,
            frames: GifRef(Arc::new(frames)),
        }
    }

    fn ready(m: &Model, i: u16) -> bool {
        matches!(m.gif(i), GifState::Ready(_))
    }

    fn loops(roles: &[Role]) -> Vec<Vec<Entry>> {
        vec![roles.iter().map(|&r| Entry::new(r, 10.0)).collect()]
    }

    #[test]
    fn moves_follow_equal_entries() {
        let m = Moves::between(&["a", "b", "c"], &["b", "c", "d"]);
        assert_eq!([m.at(0), m.at(1), m.at(2)], [3, 0, 1], "a is past the end");
        assert_eq!(m.at(3), 4, "a left-over of an earlier edit");
        // twins: each its own place, the same one when it can
        let m = Moves::between(&["x", "x"], &["x", "x"]);
        assert_eq!([m.at(0), m.at(1)], [0, 1]);
        let m = Moves::between(&["x", "x"], &["y", "x"]);
        assert_eq!([m.at(0), m.at(1)], [2, 1]);
    }

    #[test]
    fn a_deleted_gif_moves_the_others_and_is_freed_after_its_change() {
        let mut m = Model::new(Thresholds::default());
        m.set_screen_entries(loops(&[Role::Gif(0), Role::Gif(1), Role::Cpu]));
        m.apply(gif(0), 0.0);
        m.apply(gif(1), 0.0);
        m.tick(1.0);
        // the first GIF, on the panel now, is deleted from the config
        let gifs = Moves::between(&["a", "b"], &["b"]);
        m.forget(&[SourceId::Gif(0), SourceId::Gif(1)]);
        m.renumber(&gifs, &Moves::default(), vec![]);
        m.update_screen_entries(loops(&[Role::Gif(0), Role::Cpu]), 2.0);
        assert_eq!(m.current_role(0), Role::Gif(1), "still up, renumbered");
        m.tick(2.0);
        assert!(ready(&m, 0) && ready(&m, 1), "fades out from its picture");
        assert_eq!(
            m.screen(0).unwrap().transition(2.1).unwrap().to,
            Role::Gif(0)
        );
        m.tick(2.5);
        m.tick(2.6);
        assert!(ready(&m, 0));
        assert!(!ready(&m, 1), "freed");
    }

    #[test]
    fn a_gif_taken_out_of_the_loop_is_freed_but_not_a_held_one() {
        let mut m = Model::new(Thresholds::default());
        m.set_screen_entries(loops(&[Role::Cpu, Role::Gif(0)]));
        m.apply(gif(0), 0.0);
        m.tick(1.0);
        m.hold(Some(0), Role::Gif(0), 10.0, 1.0).unwrap();
        m.update_screen_entries(loops(&[Role::Cpu]), 2.0);
        m.tick(5.0);
        assert!(ready(&m, 0), "the hold shows it");
        m.tick(12.0);
        m.update_screen_entries(loops(&[Role::Mem]), 12.0);
        m.tick(12.1);
        assert!(ready(&m, 0), "as long as its source counts as running");
        m.forget(&[SourceId::Gif(0)]);
        assert!(!ready(&m, 0));
    }

    #[test]
    fn a_widget_keeps_its_data_until_the_panel_has_changed() {
        let mut m = Model::new(Thresholds::default());
        m.set_screen_entries(loops(&[Role::Sen, Role::Cpu]));
        m.set_ha_slots(vec![HaSlot::default()]);
        m.set_screen_entries(loops(&[Role::Ha(0), Role::Cpu]));
        let value = Event::HomeAssistant {
            index: 0,
            status: crate::event::HaStatus::Ok,
            entity: None,
        };
        m.apply(value.clone(), 0.0);
        m.tick(1.0);
        // taken out of the loop while it is up
        m.forget(&[SourceId::HomeAssistant]);
        m.update_screen_entries(loops(&[Role::Cpu]), 2.0);
        m.tick(2.0);
        m.tick(2.1);
        assert!(m.ha(0).unwrap().have, "fades out with its value");
        m.tick(2.5);
        m.tick(2.6);
        assert!(!m.ha(0).unwrap().have);
        // still in the loop: the source has other settings now
        m.update_screen_entries(loops(&[Role::Ha(0)]), 3.0);
        m.apply(value, 3.0);
        m.forget(&[SourceId::HomeAssistant]);
        m.tick(3.0);
        assert!(!m.ha(0).unwrap().have, "nothing of the old address");
    }

    #[test]
    fn an_entity_that_moved_keeps_its_state() {
        let mut m = Model::new(Thresholds::default());
        m.set_ha_slots(vec![HaSlot::default(), HaSlot::default()]);
        m.set_screen_entries(loops(&[Role::Ha(1)]));
        m.apply(
            Event::HomeAssistant {
                index: 1,
                status: crate::event::HaStatus::Ok,
                entity: None,
            },
            0.0,
        );
        let label = HaSlot {
            label: Some("Desk".into()),
            ..HaSlot::default()
        };
        let ha = Moves::between(&["door", "desk"], &["desk"]);
        m.renumber(&Moves::default(), &ha, vec![label.clone()]);
        assert_eq!(m.current_role(0), Role::Ha(0));
        let st = m.ha(0).unwrap();
        assert!(st.have);
        assert_eq!(st.slot, label, "with the new label");
        assert!(m.ha(1).is_none(), "on no screen: gone");
    }

    #[test]
    fn forgetting_prometheus_leaves_the_other_sources_alone() {
        let mut m = Model::new(Thresholds::default());
        for target in [LinkTarget::K8sApi, LinkTarget::Prometheus] {
            m.apply(Event::link_up(target), 0.0);
        }
        m.apply(
            Event::PodSnapshot {
                running: 4,
                pending: 0,
                failed: 0,
                total: 4,
            },
            0.0,
        );
        m.apply(
            Event::Metrics {
                cpu_pct: 50.0,
                mem_pct: 50.0,
                mem_used_gb: 1.0,
                mem_total_gb: 2.0,
                hot_cpu: None,
                hot_mem: None,
            },
            0.0,
        );
        m.apply(Event::UpsNut(Some(Default::default())), 0.0);
        m.apply(Event::Download(None), 0.0);
        m.apply(Event::NoExporter { role: Role::Fans }, 0.0);
        m.forget(&[SourceId::Prometheus]);
        assert!(!m.state().have_metrics && !m.link().prom);
        assert!(m.cpu_history().is_empty());
        assert!(!m.exporter_missing(Role::Fans));
        assert!(m.state().have_pods && m.link().api);
        assert_eq!(m.state().pods_running, 4);
        assert!(m.ups().have, "from upsd");
        m.forget(&[SourceId::Pods, SourceId::Nodes]);
        assert!(!m.state().have_pods && !m.link().api);
    }

    #[test]
    fn every_source_can_be_forgotten() {
        use SourceId::*;
        let mut m = Model::new(Thresholds::default());
        m.apply(
            Event::Rain {
                from: 0,
                mm_per_h: vec![1.0],
            },
            0.0,
        );
        m.apply(Event::link_up(LinkTarget::Rain), 0.0);
        m.apply(
            Event::Music {
                source: crate::event::MusicSource::Spotify,
                track: None,
            },
            0.0,
        );
        m.forget(&[
            Pods,
            Nodes,
            Prometheus,
            ArgoCd,
            QBittorrent,
            Arr,
            Electricity,
            PortWatch,
            AiModels,
            Jellyfin,
            Bambu,
            HomeAssistant,
            Spotify,
            Astro,
            Weather,
            Rain,
            Iss,
            Github,
            Sen,
            Gif(0),
        ]);
        assert!(!m.rain().have && !m.link().rain);
        assert!(!m.music().have);
    }
}
