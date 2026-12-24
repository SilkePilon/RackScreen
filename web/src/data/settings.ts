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
    description: "Path to the kubeconfig; blank uses in-cluster access.",
    def: "~/k8s-monitor.yaml",
  },
  "prometheus.namespace": {
    title: "Namespace",
    description: "Namespace the Prometheus service runs in.",
    def: "monitoring",
  },
  "prometheus.service": {
    title: "Service",
    description: "Name of the Prometheus service, or auto to pick the first one that exposes the port.",
    def: "auto",
  },
  "prometheus.port": {
    title: "Port",
    description: "Port of the Prometheus service inside the cluster.",
    def: 9090,
  },
  "prometheus.poll_secs": {
    title: "Poll interval",
    description: "Seconds between Prometheus queries, at least 1.",
    def: 5,
  },
  "prometheus.ignore_alerts": {
    title: "Ignored alerts",
    description: "Alert names that never count as firing.",
    def: ["Watchdog", "InfoInhibitor"],
  },
  "argocd.enabled": {
    title: "Argo CD",
    description: "Read its applications for the Deploys widget.",
    def: true,
  },
  "argocd.namespace": {
    title: "Namespace",
    description: "Namespace where Argo CD runs.",
    def: "argocd",
  },
  "qbittorrent.enabled": {
    title: "qBittorrent",
    description: "Show torrent traffic on the ring.",
    def: true,
  },
  "qbittorrent.namespace": {
    title: "Namespace",
    description: "Namespace of the qBittorrent service.",
    def: "arr-stack",
  },
  "qbittorrent.service": {
    title: "Service",
    description: "Name of the qBittorrent service.",
    def: "qbittorrent",
  },
  "qbittorrent.port": {
    title: "Port",
    description: "Web UI port of qBittorrent.",
    def: 8080,
  },
  "qbittorrent.user": {
    title: "User",
    description: "Web UI user name; empty relies on “bypass auth for localhost”.",
    def: "",
  },
  "qbittorrent.pass": {
    title: "Password",
    description: "Web UI password, stored in the config file.",
  },
  "qbittorrent.poll_secs": {
    title: "Poll interval",
    description: "Seconds between qBittorrent polls, at least 1.",
    def: 3,
  },

  "electricity.enabled": {
    title: "Electricity Maps",
    description: "For the Power mix and Renewable widgets.",
    def: false,
  },
  "electricity.zone": {
    title: "Zone",
    description: "Electricity Maps zone, for example NL.",
    def: "NL",
  },
  "electricity.token": {
    title: "API token",
    description: "Your free token from app.electricitymaps.com.",
  },
  "electricity.poll_secs": {
    title: "Poll interval",
    description: "Seconds between polls, at least 60.",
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
    description: "Weather, wind and air quality from Open-Meteo; no key.",
    def: false,
  },
  "weather.poll_secs": {
    title: "Poll interval",
    description: "Seconds between Open-Meteo polls, at least 60.",
    def: 600,
  },
  "rain.enabled": {
    title: "Rain",
    description: "Buienradar two-hour nowcast; Netherlands and Belgium.",
    def: false,
  },
  "rain.poll_secs": {
    title: "Poll interval",
    description: "Seconds between rain polls, at least 60.",
    def: 300,
  },
  "iss.enabled": {
    title: "ISS passes",
    description:
      "A globe that follows the ISS and a countdown to the next pass, computed from the Celestrak TLE.",
    def: false,
  },
  "iss.min_elevation": {
    title: "Minimum elevation",
    description: "Lowest pass elevation to count, 0 to 90°.",
    def: 10,
  },

  "sen.fps": {
    title: "Frame rate",
    description: "Pictures per second of the live video: 10, 15 or 30.",
    def: 15,
  },

  "media.enabled": {
    title: "Media queues",
    description: "Poll the arr queues for the media download card.",
    def: false,
  },
  "media.namespace": {
    title: "Namespace",
    description: "Namespace the arr services run in.",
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
    description: "http://host:8096; the server is outside the cluster.",
    def: "",
  },
  "jellyfin.api_key": {
    title: "API key",
    description: "In the Jellyfin dashboard, under API Keys.",
  },
  "jellyfin.poll_secs": {
    title: "Poll interval",
    description: "Seconds between session polls, at least 2.",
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
    description: "Where your Bambu Lab account lives: China for bambulab.cn accounts.",
    def: "global",
  },
  "bambu.host": {
    title: "Printer address",
    description: "The printer's IP address, from its network settings.",
    def: "",
  },
  "bambu.serial": {
    title: "Serial number",
    description: "On the printer's screen: Settings, then Device.",
    def: "",
  },
  "bambu.access_code": {
    title: "Access code",
    description: "The 8-character LAN access code, next to LAN only mode.",
  },
  "homeassistant.enabled": {
    title: "Home Assistant",
    description: "Every entity you add becomes a widget.",
    def: false,
  },
  "homeassistant.url": {
    title: "Server address",
    description: "http://homeassistant.local:8123, as you open it in a browser.",
    def: "",
  },
  "homeassistant.token": {
    title: "Access token",
    description: "In your Home Assistant profile: Security, then Long-lived access tokens.",
  },
  "homeassistant.poll_secs": {
    title: "Poll interval",
    description: "Seconds between polls of each entity, at least 5.",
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
    description: "Your own app at developer.spotify.com.",
    def: "",
  },

  "github.enabled": {
    title: "GitHub",
    description: "Fetch your contribution graph and CI runs.",
    def: false,
  },
  "github.token": {
    title: "Token",
    description: "Fine-grained token: read access to contributions, events and Actions.",
  },
  "github.poll_secs": {
    title: "Poll interval",
    description: "Seconds between GitHub polls, at least 60.",
    def: 60,
  },
  "github.ci_repos": {
    title: "CI repositories",
    description: "owner/repo for the Builds widget; empty: your repositories with runs in the last 7 days.",
    def: [],
  },

  "ai_models.enabled": {
    title: "AI Models",
    description: "Fetch top language model rankings from the Artificial Analysis free API.",
    def: false,
  },
  "ai_models.api_key": {
    title: "API key",
    description: "Free Artificial Analysis API key (100 requests/day limit).",
  },
  "ai_models.poll_secs": {
    title: "Poll interval",
    description: "Seconds between API refreshes, at least 1800 (default 21600 = 6 h).",
    def: 21600,
  },
  "ai_models.page_secs": {
    title: "Page dwell",
    description: "Seconds each of the 5 pages stays on screen before rotating.",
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
    title: "SPI chunk",
    description: "Bytes per SPI transfer; 65536 once spidev.bufsiz=65536 is in cmdline.txt.",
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
    description: "Free at developers.giphy.com: create an app and pick API.",
  },
  "gif_search.tenor_key": {
    title: "Tenor API key",
    description: "A Google Cloud API key with the Tenor API enabled.",
  },
  "gif_search.rating": {
    title: "Content rating",
    description: "The most a search result may be rated.",
    def: "g",
  },

  "power.mode": {
    title: "Mode",
    description:
      "Off does nothing; Dry runs every step without acting (the panels read DRY · …); Armed shuts down for real. Leaving Armed before FSD stops an automatic shutdown and puts the apps back.",
    def: "dry",
  },
  "power.triggers.runtime_left.enabled": {
    title: "Runtime left",
    description: "Shut down when the UPS estimates less runtime than this.",
    def: true,
  },
  "power.triggers.runtime_left.secs": {
    title: "Runtime left below",
    description: "Seconds of UPS runtime; 480 by default, leaving time to stop the apps before the failsafe.",
    def: 480,
  },
  "power.triggers.on_battery.enabled": {
    title: "Time on battery",
    description: "Shut down after the outage has lasted this long.",
    def: true,
  },
  "power.triggers.on_battery.secs": {
    title: "On battery for",
    description: "Seconds since mains failed.",
    def: 600,
  },
  "power.triggers.charge.enabled": {
    title: "Battery charge",
    description: "Shut down when the charge drops below this.",
    def: false,
  },
  "power.triggers.charge.pct": {
    title: "Charge below",
    description: "Percent.",
    def: 50,
  },
  "power.failsafe.charge_pct": {
    title: "Failsafe charge",
    description: "NUT's own low-battery level: every machine shuts down here even if RackScreen is down.",
    def: 10,
  },
  "power.failsafe.runtime_secs": {
    title: "Failsafe runtime",
    description:
      "NUT's own low-battery runtime in seconds; 300 by default, enough for the Pi to wait for the other machines.",
    def: 300,
  },
  "power.ups_offdelay_secs": {
    title: "UPS off-delay",
    description: "Seconds the UPS waits before cutting its output.",
    def: 20,
  },
  "power.takeover_delay_secs": {
    title: "Panel takeover after",
    description: "Seconds on battery before the panels show the outage view.",
    def: 5,
  },
  "power.app_stop_timeout_secs": {
    title: "App stop timeout",
    description: "Go on to the power-off after this many seconds.",
    def: 180,
  },
  "power.volume_detach_timeout_secs": {
    title: "Volume detach timeout",
    description: "Seconds to wait for Longhorn volumes to detach.",
    def: 120,
  },
  "power.final_wait_secs": {
    title: "Wait for machines",
    description:
      "The Pi waits up to this long for the other machines to go dark before it powers off; it stops early when the battery runs low.",
    def: 180,
  },
  "power.restore.auto": {
    title: "Restore automatically",
    description: "Put the apps back once every node is ready after power returns.",
    def: true,
  },
  "power.restore.timeout_secs": {
    title: "Restore wait",
    description: "Restore anyway after this many seconds if a machine is still missing.",
    def: 900,
  },
  "power.keep_namespaces": {
    title: "Keep running",
    description: "Namespaces that are never stopped.",
    def: ["kube-system", "longhorn-system", "tailscale", "kured", "external-secrets", "pihole"],
  },
  "power.order.first": {
    title: "Stop first",
    description: "ns/* or ns/Deployment/name. Apps on the NAS go first on their own.",
    def: [],
  },
  "power.order.last": {
    title: "Stop last",
    description: "ns/* or ns/Deployment/name.",
    def: [],
  },
  "power.exclude": {
    title: "Never stop",
    description: "Single workloads to leave alone.",
    def: [],
  },
  "power.extra_hosts": {
    title: "Other machines on the UPS",
    description: "Machines that are not part of the cluster, by name and IP address.",
    def: [],
  },
  "power.nut.host": {
    title: "NUT server",
    description: "The address of the NUT server that reads the UPS.",
    def: "127.0.0.1",
  },
  "power.nut.port": {
    title: "NUT port",
    description: "The port of the NUT server.",
    def: 3493,
  },
  "power.nut.ups": {
    title: "UPS name",
    description: "The name of the UPS in NUT.",
    def: "apc",
  },
  "power.lan_address": {
    title: "Pi address (LAN)",
    description: "What the k3s nodes use to reach this Pi's NUT server.",
    def: "",
  },
  "power.tailnet_address": {
    title: "Pi address (Tailscale)",
    description: "What TrueNAS uses to reach this Pi's NUT server.",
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
