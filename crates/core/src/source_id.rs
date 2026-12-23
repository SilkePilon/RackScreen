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
            SourceId::Arr => Some(LinkTarget::Arr),
            SourceId::Electricity => Some(LinkTarget::Electricity),
            SourceId::PortWatch => Some(LinkTarget::PortWatch),
            SourceId::AiModels => Some(LinkTarget::AiModels),
            SourceId::Jellyfin => Some(LinkTarget::Jellyfin),
            SourceId::Bambu => Some(LinkTarget::Bambu),
            SourceId::HomeAssistant => Some(LinkTarget::HomeAssistant),
            SourceId::Spotify => Some(LinkTarget::Spotify),
            SourceId::Weather => Some(LinkTarget::Weather),
            SourceId::Rain => Some(LinkTarget::Rain),
            SourceId::Iss => Some(LinkTarget::Iss),
            SourceId::Github => Some(LinkTarget::Github),
            SourceId::Sen => Some(LinkTarget::Sen),
            // computed on the Pi, and one picture that is loaded once
            SourceId::Astro | SourceId::Gif(_) => None,
        }
    }
}
