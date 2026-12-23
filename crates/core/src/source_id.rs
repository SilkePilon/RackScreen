//! Names for the data sources the monitor runs, one per spawned task.

use crate::event::LinkTarget;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SourceId {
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
    /// One per GIF, by its index in the config's `gifs:` list.
    Gif(u16),
}

impl SourceId {
    /// The link this source reports as up or down, when it has one.
    pub fn link(self) -> Option<LinkTarget> {
        match self {
            SourceId::Pods | SourceId::Nodes => Some(LinkTarget::K8sApi),
            SourceId::Prometheus => Some(LinkTarget::Prometheus),
            SourceId::ArgoCd => Some(LinkTarget::ArgoCd),
            SourceId::QBittorrent => Some(LinkTarget::QBittorrent),
            SourceId::Electricity => Some(LinkTarget::Electricity),
            SourceId::Weather => Some(LinkTarget::Weather),
            SourceId::Rain => Some(LinkTarget::Rain),
            SourceId::Github => Some(LinkTarget::Github),
            _ => None,
        }
    }
}
