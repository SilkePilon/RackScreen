// Every setting of the config: its title, its help line and its built-in
// default. A `*` stands for the place in a list. Where each one lives in the UI
// is `places` in data/catalog.ts.

export interface SettingMeta {
  title: string
  description: string
  /** The built-in default from config.rs. */
  def?: unknown
}

const list = {
  "k8s.kubeconfig": {
    title: "Kubeconfig",
    description: "Where the kubeconfig file is on the Pi.",
    def: "~/k8s-monitor.yaml",
  },
  "prometheus.namespace": {
    title: "Namespace",
    description: "Where Prometheus runs in the cluster.",
    def: "monitoring",
  },
  "prometheus.service": {
    title: "Service",
    description: "The name of its service, or auto for the first one with this port.",
    def: "auto",
  },
  "prometheus.port": {
    title: "Port",
    description: "The port of the service in the cluster.",
    def: 9090,
  },
  "prometheus.poll_secs": {
    title: "Poll interval",
    description: "At least 1 second.",
    def: 5,
  },
  "prometheus.ignore_alerts": {
    title: "Ignored alerts",
    description: "Alerts that never count as firing.",
    def: ["Watchdog", "InfoInhibitor"],
  },
  "argocd.enabled": {
    title: "Argo CD",
    description: "For the Deploys widget.",
    def: true,
  },
  "argocd.namespace": {
    title: "Namespace",
    description: "Where Argo CD runs in the cluster.",
    def: "argocd",
  },
  "qbittorrent.enabled": {
    title: "qBittorrent",
    description: "The current download, on the Downloads widget.",
    def: true,
  },
  "qbittorrent.namespace": {
    title: "Namespace",
    description: "Where qBittorrent runs in the cluster.",
    def: "arr-stack",
  },
  "qbittorrent.service": {
    title: "Service",
    description: "The name of its service.",
    def: "qbittorrent",
  },
  "qbittorrent.port": {
    title: "Port",
    description: "The port of its web page.",
    def: 8080,
  },
  "qbittorrent.user": {
    title: "User",
    description: "Leave it empty when qBittorrent asks for no login on its own network.",
    def: "",
  },
  "qbittorrent.pass": {
    title: "Password",
    description: "The password of its web page.",
  },
  "qbittorrent.poll_secs": {
    title: "Poll interval",
    description: "At least 1 second.",
    def: 3,
  },

  "electricity.enabled": {
    title: "Electricity Maps",
    description: "For the Power mix and Renewable widgets.",
    def: false,
  },
  "electricity.zone": {
    title: "Zone",
    description: "The code of your grid, such as NL, BE or DK-DK1.",
    def: "NL",
  },
  "electricity.token": {
    title: "API token",
    description: "Free, for personal use, from Electricity Maps.",
  },
  "electricity.poll_secs": {
    title: "Poll interval",
    description: "At least 60 seconds.",
    def: 300,
  },

  "location.lat": {
    title: "Latitude",
    description: "Decimal degrees, -90 to 90; blank clears.",
    def: null,
  },
  "location.lon": {
    title: "Longitude",
    description: "Decimal degrees, -180 to 180; blank clears.",
    def: null,
  },
  "weather.enabled": {
    title: "Weather",
    description: "Weather, wind and air quality, from Open-Meteo.",
    def: false,
  },
  "weather.poll_secs": {
    title: "Poll interval",
    description: "At least 60 seconds.",
    def: 600,
  },
  "rain.enabled": {
    title: "Rain",
    description: "The next two hours, from Buienradar. Only in the Netherlands and Belgium.",
    def: false,
  },
  "rain.poll_secs": {
    title: "Poll interval",
    description: "At least 60 seconds.",
    def: 300,
  },
  "iss.enabled": {
    title: "ISS passes",
    description: "Where the ISS is, and when it passes over you.",
    def: false,
  },
  "iss.min_elevation": {
    title: "Minimum elevation",
    description: "How high above the horizon the ISS has to come to count as a pass.",
    def: 10,
  },

  "sen.fps": {
    title: "Frame rate",
    description: "Fewer pictures are easier on the Pi.",
    def: 15,
  },

  "media.enabled": {
    title: "Media queues",
    description: "Library counts and the queue, on the Downloads widget.",
    def: false,
  },
  "media.namespace": {
    title: "Namespace",
    description: "Where they run in the cluster.",
    def: "arr-stack",
  },
  ...arr("radarr", "Radarr", 7878),
  ...arr("sonarr", "Sonarr", 8989),
  ...arr("lidarr", "Lidarr", 8686),
  "jellyfin.enabled": {
    title: "Jellyfin",
    description: "Now playing from your Jellyfin server.",
    def: false,
  },
  "jellyfin.url": {
    title: "Server address",
    description: "As you open it in a browser.",
    def: "",
  },
  "jellyfin.api_key": {
    title: "API key",
    description: "In the dashboard of Jellyfin, under API Keys.",
  },
  "jellyfin.poll_secs": {
    title: "Poll interval",
    description: "At least 2 seconds.",
    def: 5,
  },

  "bambu.enabled": {
    title: "Bambu Lab printer",
    description: "Print progress from the printer itself (LAN only mode) or through a Bambu Lab account.",
    def: false,
  },
  "bambu.mode": {
    title: "Connection",
    description: "On the LAN, the printer needs LAN only mode and Developer Mode. Bambu Cloud needs neither.",
    def: "lan",
  },
  "bambu.region": {
    title: "Region",
    description: "China is for accounts of bambulab.cn.",
    def: "global",
  },
  "bambu.host": {
    title: "Printer address",
    description: "On the printer: Settings, then WLAN.",
    def: "",
  },
  "bambu.serial": {
    title: "Serial number",
    description: "On the printer: Settings, then Device.",
    def: "",
  },
  "bambu.access_code": {
    title: "Access code",
    description: "On the printer: Settings, then WLAN, below LAN only mode.",
  },
  "homeassistant.enabled": {
    title: "Home Assistant",
    description: "Every entity you add becomes a widget.",
    def: false,
  },
  "homeassistant.url": {
    title: "Server address",
    description: "As you open it in a browser.",
    def: "",
  },
  "homeassistant.token": {
    title: "Access token",
    description: "In your profile: Security, then Long-lived access tokens.",
  },
  "homeassistant.poll_secs": {
    title: "Poll interval",
    description: "At least 5 seconds.",
    def: 15,
  },

  "homeassistant.entities": {
    title: "Entities",
    description: "The sensors and switches that become widgets.",
    def: [],
  },

  "spotify.enabled": {
    title: "Spotify",
    description: "Now playing from Spotify on the music screen.",
    def: false,
  },
  "spotify.client_id": {
    title: "Client ID",
    description: "On the page of your Spotify app, under Settings.",
    def: "",
  },

  "github.enabled": {
    title: "GitHub",
    description: "Fetch your contribution graph and CI runs.",
    def: false,
  },
  "github.token": {
    title: "Token",
    description: "With read access to contributions, events and Actions.",
  },
  "github.poll_secs": {
    title: "Poll interval",
    description: "At least 60 seconds.",
    def: 60,
  },
  "github.ci_repos": {
    title: "CI repositories",
    description: "For the Builds widget. Leave it empty for all that built something in the last 7 days.",
    def: [],
  },

  "ai_models.enabled": {
    title: "AI Models",
    description: "Fetch top language model rankings from the Artificial Analysis free API.",
    def: false,
  },
  "ai_models.api_key": {
    title: "API key",
    description: "Free, for 100 requests a day.",
  },
  "ai_models.poll_secs": {
    title: "Poll interval",
    description: "At least 1800 seconds, which is half an hour.",
    def: 21600,
  },
  "ai_models.page_secs": {
    title: "Page dwell",
    description: "The widget has five pages that take turns.",
    def: 12,
  },

  "display.brightness": {
    title: "Brightness",
    description: "0.1 to 1.0; night mode dims further.",
    def: 1,
  },
  "display.fps": {
    title: "Frame rate",
    description: "Frames per second, 1 to 60.",
    def: 60,
  },
  "display.spi_chunk": {
    title: "SPI block size",
    description: "How much is sent at once. 64 KB is the fastest, and what the installer sets.",
    def: 4096,
  },
  "display.one_at_a_time": {
    title: "One at a time",
    description: "Only one screen changes to its next widget at a time, in random order.",
    def: true,
  },
  "transitions.style": {
    title: "Style",
    description: "How one widget gives way to the next. Shows use it too, unless they have their own.",
    def: "fade-black",
  },
  "transitions.direction": {
    title: "Direction",
    description: "Which way the style moves.",
    def: "",
  },
  "transitions.secs": {
    title: "Duration",
    description: "How long a transition takes, 0.15 to 2 seconds.",
    def: 0.4,
  },
  "transitions.random": {
    title: "Random style each time",
    description: "Every transition picks a style and direction at random (never a cut); the duration stays.",
    def: false,
  },
  "transitions.shows": {
    title: "Shows use",
    description:
      "The transition into a show and back out. Directional styles sweep across the panels from left to right.",
    def: null,
  },
  "night.enabled": {
    title: "Night mode",
    description: "Fade the panels to a dim moon at night.",
    def: true,
  },
  "night.start": {
    title: "Starts at",
    description: "When night begins.",
    def: "23:00",
  },
  "night.end": {
    title: "Ends at",
    description: "When night ends.",
    def: "07:00",
  },
  "new_year.enabled": {
    title: "New Year countdown",
    description: "A countdown on New Year's Eve, and a show on every screen at midnight.",
    def: true,
  },
  "new_year.screen": {
    title: "Countdown screen",
    description: "The screen that stays on the countdown. Left out, the rightmost.",
    def: null,
  },
  "new_year.hours": {
    title: "Countdown starts",
    description: "Hours before midnight, 1 to 99.",
    def: 24,
  },
  "thresholds.hot_cpu": {
    title: "Hot CPU",
    description: "CPU percent that marks a node hot.",
    def: 90,
  },
  "thresholds.hot_mem": {
    title: "Hot memory",
    description: "Memory percent that marks a node hot.",
    def: 90,
  },
  "thresholds.hot_temp": {
    title: "Hot temperature",
    description: "Temperature that marks a node hot.",
    def: 70,
  },

  "shows.enabled": {
    title: "Shows",
    description: "Pixel-art shows across all screens as one wide scene, never at night.",
    def: true,
  },
  "shows.every_mins": {
    title: "Every",
    description: "Minutes between the end of one show and the start of the next, at least 2.",
    def: 15,
  },
  "shows.list": {
    title: "In the rotation",
    description: "The shows that the schedule picks from.",
  },
  "shows.gap_mm": {
    title: "Bezel gap",
    description: "Gap between two panels in mm, so a scene lines up across them.",
    def: 25,
  },
  "shows.order": {
    title: "Panel order",
    description: "Which screen sits where, from the left. Drag to match your rack.",
    def: null,
  },

  gifs: {
    title: "Saved GIFs",
    description: "GIFs that can play on the rack and be a widget.",
    def: [],
  },
  "gif_search.giphy_key": {
    title: "GIPHY API key",
    description: "Free: create an app there and choose API.",
  },
  "gif_search.rating": {
    title: "Content rating",
    description: "The most grown-up GIFs that a search may find.",
    def: "g",
  },

  "power.mode": {
    title: "Mode",
    description: "What RackScreen does when the power fails.",
    def: "dry",
  },
  "power.triggers.runtime_left.enabled": {
    title: "Runtime left",
    description: "Starts when the UPS says the battery lasts less than this.",
    def: true,
  },
  "power.triggers.runtime_left.secs": {
    title: "Runtime left",
    description: "More than low battery, so the apps have time to stop.",
    def: 480,
  },
  "power.triggers.on_battery.enabled": {
    title: "Time on battery",
    description: "Starts when the power has been out for this long.",
    def: true,
  },
  "power.triggers.on_battery.secs": {
    title: "Time on battery",
    description: "Counted from the moment the power fails.",
    def: 600,
  },
  "power.triggers.charge.enabled": {
    title: "Battery charge",
    description: "Starts when the battery is below this charge.",
    def: false,
  },
  "power.triggers.charge.pct": {
    title: "Battery charge",
    description: "In percent of a full battery.",
    def: 50,
  },
  "power.failsafe.charge_pct": {
    title: "Charge",
    description: "Low battery starts below this charge.",
    def: 10,
  },
  "power.failsafe.runtime_secs": {
    title: "Runtime left",
    description: "Low battery starts when the UPS says less than this is left.",
    def: 300,
  },
  "power.ups_offdelay_secs": {
    title: "UPS switches off after",
    description: "How long the UPS waits before it switches its output off, so this Pi can power off.",
    def: 20,
  },
  "power.takeover_delay_secs": {
    title: "Screens show the outage after",
    description: "A power cut that is shorter than this shows nothing and starts nothing.",
    def: 5,
  },
  "power.app_stop_timeout_secs": {
    title: "Longest wait for the apps",
    description: "The shutdown goes on after this, also when an app is still running.",
    def: 180,
  },
  "power.volume_detach_timeout_secs": {
    title: "Longest wait for the volumes",
    description: "How long the storage gets to let go of its volumes.",
    def: 120,
  },
  "power.final_wait_secs": {
    title: "Longest wait for the machines",
    description: "This Pi powers off last. It stops waiting sooner when the battery is almost empty.",
    def: 180,
  },
  "power.restore.auto": {
    title: "Bring the apps back by themselves",
    description: "When the power is back and every machine is ready.",
    def: true,
  },
  "power.restore.timeout_secs": {
    title: "Longest wait for a machine",
    description: "The apps come back after this, also when a machine is still missing.",
    def: 900,
  },
  "power.keep_namespaces": {
    title: "Namespaces that keep running",
    description: "Nothing in them is ever stopped.",
    def: ["kube-system", "longhorn-system", "tailscale", "kured", "external-secrets", "pihole"],
  },
  "power.order.first": {
    title: "Stop first",
    description: "Apps that store their data on the NAS go first by themselves.",
    def: [],
  },
  "power.order.last": {
    title: "Stop last",
    description: "For what other apps need until the end, such as a database.",
    def: [],
  },
  "power.exclude": {
    title: "Never stop",
    description: "Single apps to leave alone.",
    def: [],
  },
  "power.extra_hosts": {
    title: "Other machines on the UPS",
    description: "Machines that are not part of the cluster, such as a NAS.",
    def: [],
  },
  "power.nut.host": {
    title: "NUT server",
    description: "The address of the NUT server that reads the UPS. This Pi is 127.0.0.1.",
    def: "127.0.0.1",
  },
  "power.nut.port": {
    title: "NUT port",
    description: "3493, unless you changed it.",
    def: 3493,
  },
  "power.nut.ups": {
    title: "UPS name",
    description: "What NUT calls the UPS.",
    def: "apc",
  },
  "power.lan_address": {
    title: "Address of this Pi on your network",
    description: "Where the machines of the cluster find NUT. The steps to connect them use it.",
    def: "",
  },
  "power.tailnet_address": {
    title: "Address of this Pi on Tailscale",
    description: "Where a machine outside your network finds NUT, such as the NAS.",
    def: "",
  },

  "web.password": {
    title: "Password",
    description: "Ask for a password before anyone can open this page. Empty: no login.",
  },
  "web.port": {
    title: "Port",
    description: "Port the web page listens on. Changing it restarts the service.",
    def: 8740,
  },
  "web.bind": {
    title: "Listen address",
    description: "0.0.0.0 for every network, 127.0.0.1 for this Pi only.",
    def: "0.0.0.0",
  },

  "screens.*.roles": {
    title: "Widgets",
    description: "What a screen shows, in order.",
  },
  "screens.*.cycle_secs": {
    title: "Seconds per widget",
    description: "For widgets without a time of their own, 3 to 300 seconds.",
    def: 15,
  },
  "screens.*.rotate": {
    title: "Rotation",
    description: "Turns the picture in steps of 90 degrees, to match how the screen hangs.",
  },
  "screens.*.hflip": {
    title: "Mirror",
    description: "Mirrors the picture from left to right.",
  },
  "screens.*.spi": {
    title: "SPI bus",
    description: "The bus the screen is wired to.",
  },
  "screens.*.cs": {
    title: "Chip select",
    description: "The chip select line of the screen on its bus.",
  },
  "screens.*.dc": {
    title: "DC pin",
    description: "The GPIO number of the data/command pin.",
  },
  "screens.*.rst": {
    title: "Reset pin",
    description: "The GPIO number of the reset pin.",
  },
  "screens.*.hz": {
    title: "SPI clock",
    description: "How fast the screen is sent its picture. Lower it when pixels flicker.",
  },
} satisfies Record<string, SettingMeta>

export type SettingPath = keyof typeof list
export const SETTINGS: Record<SettingPath, SettingMeta> = list

/** The key in `SETTINGS` of a config path: `screens.0.hz` is `screens.*.hz`. */
export function settingOf(path: string): SettingPath | null {
  const key = path.replace(/\.\d+(?=\.|$)/g, ".*")
  return key in list ? (key as SettingPath) : null
}

type Arr = "radarr" | "sonarr" | "lidarr"
function arr<K extends Arr>(key: K, name: string, port: number) {
  return {
    [`media.${key}.service`]: {
      title: "Service",
      description: "Service name, or auto.",
      def: "auto",
    },
    [`media.${key}.port`]: {
      title: "Port",
      description: `${name} web port, usually ${port}.`,
      def: port,
    },
    [`media.${key}.api_key`]: {
      title: "API key",
      description: `In ${name}: Settings, then General.`,
    },
  } as Record<`media.${K}.${"service" | "port" | "api_key"}`, SettingMeta>
}
