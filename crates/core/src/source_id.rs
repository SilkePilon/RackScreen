//! Names for the data sources the monitor runs, one per spawned task.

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
