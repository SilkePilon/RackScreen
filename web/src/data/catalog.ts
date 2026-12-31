// What there is to show and to set, with names for people: widgets, sources,
// and the place of every setting.

import { useMemo } from "react"
import { BatteryCharging, CloudSun, Gamepad2, Orbit, Sparkles, Zap, type LucideIcon } from "lucide-react"
import {
  siBambulab,
  siGiphy,
  siGithub,
  siHomeassistant,
  siJellyfin,
  siKubernetes,
  siRadarr,
  siSpotify,
  type SimpleIcon,
} from "simple-icons"

import { useConfig } from "./changes"
import { gifPicture } from "./gif"
import { useRoles } from "./queries"
import { SETTINGS, settingOf, type SettingPath } from "./settings"
import type { GifCfg, RoleInfo, SourceId } from "./types"

export { settingOf, type SettingPath }

// ---------------------------------------------------------------- widgets

export const CATEGORIES = [
  "Cluster",
  "Hardware",
  "Energy",
  "Sky",
  "Media",
  "Home",
  "Developer",
  "Fun",
] as const
export type Category = (typeof CATEGORIES)[number]

export interface Widget {
  /** The role name in the config: `cpu`, `ha:living`, `gif:party`. */
  id: string
  name: string
  about: string
  category: Category
  source: SourceId
  /** For data marks only: a block, a chart line. */
  color: string
  /** It can show right now; else the rack passes it, for `reason`. */
  available: boolean
  reason: string | null
  /** The setting it still needs, such as "Location". */
  needs: string | null
  picture: string
}

const NAMES: Record<string, [name: string, category: Category, about: string]> = {
  cpu: ["CPU", "Cluster", "Cluster CPU use, with the last minute as a line"],
  mem: ["Memory", "Cluster", "Cluster memory use, in percent and in gigabytes"],
  pods: ["Pods", "Cluster", "Running pods, with pending and failed counts"],
  health: ["Cluster health", "Cluster", "Nodes ready, alerts firing and an overall verdict"],
  restarts: ["Restarts", "Cluster", "Container restarts in the last 24 hours"],
  uptime: ["Uptime", "Cluster", "How long the nodes have been up"],
  load: ["Load", "Cluster", "The highest load across the nodes"],
  deploys: ["Deploys", "Cluster", "Argo CD syncs today and apps out of sync"],
  thermal: ["Temperature", "Hardware", "The hottest node, and a bar for each one"],
  storage: ["Storage", "Hardware", "Used Longhorn storage, split by volume"],
  fans: ["Fans", "Hardware", "Fan speed in percent"],
  net: ["Network", "Hardware", "Network traffic in and out"],
  traffic: ["Web traffic", "Hardware", "Requests per second through the ingress"],
  ups: ["UPS", "Hardware", "Battery charge, runtime and load of the UPS"],
  mains: ["Mains", "Hardware", "Mains voltage over the last 24 hours"],
  watts: ["Watts", "Hardware", "Rack power draw, today as a 24-hour clock"],
  "power-mix": ["Power mix", "Energy", "Where your grid power comes from right now"],
  renewable: ["Renewable", "Energy", "The renewable share of the grid"],
  "new-year": ["New Year countdown", "Sky", "The time left until the new year"],
  weather: ["Weather", "Sky", "Temperature, conditions and the next 12 hours"],
  wind: ["Wind", "Sky", "Wind speed, gusts and direction"],
  aqi: ["Air quality", "Sky", "The European air quality index"],
  rain: ["Rain", "Sky", "Rain in the next two hours"],
  sun: ["Sun", "Sky", "Sunrise, sunset and daylight left"],
  moon: ["Moon", "Sky", "Moon phase, and days to the next full moon"],
  iss: ["ISS", "Sky", "A globe that follows the ISS, with the next pass"],
  sen: ["Sen live", "Sky", "Live video of Earth from the ISS, only in daylight"],
  media: ["Downloads", "Media", "Library counts and the current download"],
  jellyfin: ["Now watching", "Media", "What Jellyfin is playing"],
  music: ["Music", "Media", "What Spotify or Jellyfin is playing"],
  printer: ["3D printer", "Home", "Print progress, time left and temperatures"],
  "gh-activity": ["Contributions", "Developer", "Your GitHub contributions, today and this week"],
  ci: ["Builds", "Developer", "The latest GitHub Actions runs"],
  "ai-models": ["AI models", "Developer", "Top language models from Artificial Analysis"],
  portwatch: ["PortWatch", "Fun", "How close the GTA VI PC port is"],
}

/** The still picture of a widget by its role name. */
export function pictureOf(role: string, gifs: GifCfg[] = []): string {
  if (role.startsWith("gif:"))
    return gifPicture(gifs.find((g) => `gif:${g.name}` === role)?.url ?? "") ?? "/gif.svg"
  return `/roles/${role.startsWith("ha:") ? "ha" : role}.webp`
}

/** Their rings are white, which is no colour next to the others. */
const COLORS: Record<string, string> = { iss: "#6ea8fe", moon: "#a9a6dc" }

/** The API's roles as widgets. `gifs` gives the GIF widgets their own picture. */
export function widgets(roles: RoleInfo[], gifs: GifCfg[] = []): Widget[] {
  return roles.map((r) => {
    const rest = {
      id: r.name,
      source: r.source,
      color: COLORS[r.name] ?? r.color,
      available: r.available,
      reason: r.reason,
      needs: r.needs,
      picture: pictureOf(r.name, gifs),
    }
    const known = NAMES[r.name]
    if (known) return { ...rest, name: known[0], category: known[1], about: known[2] }
    if (r.name.startsWith("gif:"))
      return { ...rest, name: r.name.slice(4), category: "Fun", about: "A saved GIF over the whole screen" }
    if (r.name.startsWith("ha:"))
      return { ...rest, name: r.title, category: "Home", about: "From Home Assistant" }
    return { ...rest, name: r.title, category: "Fun", about: r.description }
  })
}

/** Every widget; empty until the Pi has answered. */
export function useWidgets(): Widget[] {
  const { data } = useRoles()
  const { gifs } = useConfig()
  return useMemo(() => widgets(data ?? [], gifs), [data, gifs])
}

/** A widget by its role name. Until the Pi has answered it has its name and picture, and no colour. */
export function useWidgetOf(): (role: string) => Widget {
  const all = useWidgets()
  const { gifs } = useConfig()
  return useMemo(() => {
    const known = new Map(all.map((w) => [w.id, w]))
    return (role) => known.get(role) ?? unknown(role, gifs)
  }, [all, gifs])
}

const unknown = (role: string, gifs?: GifCfg[]): Widget =>
  widgets(
    [
      {
        name: role,
        title: role.replace(/^(gif|ha):/, ""),
        group: "",
        description: "",
        needs: null,
        source: "kubernetes",
        color: "var(--text-muted)",
        available: true,
        reason: null,
      },
    ],
    gifs
  )[0]

// ---------------------------------------------------------------- sources

/** A brand mark in its own colour, or a plain icon for a source without one. */
export type Logo = { path: string; hex: string } | { icon: LucideIcon }

export interface FieldInfo {
  path: SettingPath
  label: string
  help: string
  kind: "text" | "secret" | "number" | "switch" | "choice" | "list" | "entities"
  /** One that most people never touch: under "More". */
  more?: boolean
  placeholder?: string
  unit?: string
  min?: number
  max?: number
  options?: { value: string | number; label: string }[]
}

export interface SourceInfo {
  id: SourceId
  name: string
  logo: Logo
  about: string
  /** Empty when there is nothing to set, or, for the UPS, when Power has it. */
  fields: FieldInfo[]
}

type Extra = Partial<Omit<FieldInfo, "path" | "kind">>
const field = (path: SettingPath, kind: FieldInfo["kind"], extra: Extra = {}): FieldInfo => ({
  path,
  kind,
  label: SETTINGS[path].title,
  help: SETTINGS[path].description,
  ...extra,
})
const more = (path: SettingPath, kind: FieldInfo["kind"], extra: Extra = {}) =>
  field(path, kind, { more: true, ...extra })
const port = (path: SettingPath, label: string) => more(path, "number", { label, min: 1, max: 65535 })
const poll = (path: SettingPath, min: number, label = "Update every") =>
  more(path, "number", { label, min, unit: "s" })
const brand = ({ path, hex }: SimpleIcon): Logo => ({ path, hex })

const arr = (key: "radarr" | "sonarr" | "lidarr", name: string) => [
  field(`media.${key}.api_key`, "secret", { label: `${name} API key` }),
  more(`media.${key}.service`, "text", { label: `${name} service`, placeholder: "auto" }),
  port(`media.${key}.port`, `${name} port`),
]

/** In the order of `GET /api/sources`. */
export const sources: SourceInfo[] = [
  {
    id: "kubernetes",
    name: "Kubernetes",
    logo: brand(siKubernetes),
    about: "Your cluster, with Prometheus and Argo CD",
    fields: [
      field("k8s.kubeconfig", "text", { placeholder: "~/k8s-monitor.yaml" }),
      field("argocd.enabled", "switch"),
      field("prometheus.ignore_alerts", "list"),
      more("prometheus.namespace", "text", { label: "Prometheus namespace" }),
      more("prometheus.service", "text", { label: "Prometheus service", placeholder: "auto" }),
      port("prometheus.port", "Prometheus port"),
      poll("prometheus.poll_secs", 1),
      more("argocd.namespace", "text", { label: "Argo CD namespace" }),
    ],
  },
  {
    id: "ups",
    name: "UPS",
    logo: { icon: BatteryCharging },
    about: "Battery and mains, through NUT",
    fields: [],
  },
  {
    id: "electricity",
    name: "Electricity Maps",
    logo: { icon: Zap },
    about: "Where the power of your grid comes from",
    fields: [
      field("electricity.token", "secret"),
      field("electricity.zone", "text", { placeholder: "NL" }),
      poll("electricity.poll_secs", 60),
    ],
  },
  {
    id: "weather",
    name: "Weather and sky",
    logo: { icon: CloudSun },
    about: "Forecast, rain, sun, moon and the ISS for your location",
    fields: [
      field("location.lat", "number", { min: -90, max: 90, unit: "°" }),
      field("location.lon", "number", { min: -180, max: 180, unit: "°" }),
      field("weather.enabled", "switch"),
      field("rain.enabled", "switch"),
      field("iss.enabled", "switch"),
      field("iss.min_elevation", "number", { label: "Lowest ISS pass", min: 0, max: 90, unit: "°" }),
      poll("weather.poll_secs", 60, "Update weather every"),
      poll("rain.poll_secs", 60, "Update rain every"),
    ],
  },
  {
    id: "sen",
    name: "Sen",
    logo: { icon: Orbit },
    about: "Live video of Earth from the ISS",
    fields: [
      field("sen.fps", "choice", {
        options: [10, 15, 30].map((value) => ({ value, label: `${value} per second` })),
      }),
    ],
  },
  {
    id: "downloads",
    name: "Downloads",
    logo: brand(siRadarr),
    about: "Radarr, Sonarr, Lidarr and qBittorrent",
    fields: [
      field("media.enabled", "switch", { label: "Radarr, Sonarr and Lidarr" }),
      ...arr("radarr", "Radarr"),
      ...arr("sonarr", "Sonarr"),
      ...arr("lidarr", "Lidarr"),
      more("media.namespace", "text", { label: "Radarr, Sonarr and Lidarr namespace" }),
      field("qbittorrent.enabled", "switch"),
      field("qbittorrent.user", "text", { label: "qBittorrent user" }),
      field("qbittorrent.pass", "secret", { label: "qBittorrent password" }),
      more("qbittorrent.namespace", "text", { label: "qBittorrent namespace" }),
      more("qbittorrent.service", "text", { label: "qBittorrent service" }),
      port("qbittorrent.port", "qBittorrent port"),
      poll("qbittorrent.poll_secs", 1, "Update qBittorrent every"),
    ],
  },
  {
    id: "jellyfin",
    name: "Jellyfin",
    logo: brand(siJellyfin),
    about: "What is playing on your media server",
    fields: [
      field("jellyfin.url", "text", { placeholder: "http://192.168.1.10:8096" }),
      field("jellyfin.api_key", "secret"),
      poll("jellyfin.poll_secs", 2),
    ],
  },
  {
    id: "spotify",
    name: "Spotify",
    logo: brand(siSpotify),
    about: "The music you are playing",
    fields: [field("spotify.client_id", "text")],
  },
  {
    id: "bambu",
    name: "Bambu Lab",
    logo: brand(siBambulab),
    about: "The progress of your 3D printer",
    fields: [
      field("bambu.mode", "choice", {
        options: [
          { value: "cloud", label: "Bambu Cloud" },
          { value: "lan", label: "Local network" },
        ],
      }),
      field("bambu.region", "choice", {
        options: [
          { value: "global", label: "Global" },
          { value: "china", label: "China" },
        ],
      }),
      field("bambu.host", "text", { placeholder: "192.168.1.50" }),
      field("bambu.serial", "text"),
      field("bambu.access_code", "secret"),
    ],
  },
  {
    id: "homeassistant",
    name: "Home Assistant",
    logo: brand(siHomeassistant),
    about: "Any sensor or switch as a widget",
    fields: [
      field("homeassistant.url", "text", { placeholder: "http://homeassistant.local:8123" }),
      field("homeassistant.token", "secret"),
      field("homeassistant.entities", "entities"),
      poll("homeassistant.poll_secs", 5),
    ],
  },
  {
    id: "github",
    name: "GitHub",
    logo: brand(siGithub),
    about: "Your contributions and builds",
    fields: [
      field("github.token", "secret"),
      field("github.ci_repos", "list", { label: "Watched repositories", placeholder: "owner/repo" }),
      poll("github.poll_secs", 60),
    ],
  },
  {
    id: "ai-models",
    name: "Artificial Analysis",
    logo: { icon: Sparkles },
    about: "Rankings of AI models",
    fields: [
      field("ai_models.api_key", "secret"),
      field("ai_models.page_secs", "number", { label: "Seconds per page", min: 4, unit: "s" }),
      poll("ai_models.poll_secs", 1800),
    ],
  },
  {
    id: "portwatch",
    name: "PortWatch",
    logo: { icon: Gamepad2 },
    about: "How close the GTA VI PC port is",
    fields: [],
  },
  {
    id: "gif-search",
    name: "GIF search",
    logo: brand(siGiphy),
    about: "Find GIFs on GIPHY",
    fields: [
      field("gif_search.giphy_key", "secret"),
      field("gif_search.rating", "choice", {
        options: ["g", "pg", "pg-13", "r"].map((value) => ({ value, label: value.toUpperCase() })),
      }),
    ],
  },
]

export const sourceInfo = (id: SourceId): SourceInfo => sources.find((s) => s.id === id)!

/** The switch that Connect turns on and Disconnect turns off, for sources with one. */
export const SWITCHES: Partial<Record<SourceId, SettingPath>> = {
  electricity: "electricity.enabled",
  jellyfin: "jellyfin.enabled",
  spotify: "spotify.enabled",
  bambu: "bambu.enabled",
  homeassistant: "homeassistant.enabled",
  github: "github.enabled",
  "ai-models": "ai_models.enabled",
}

// ---------------------------------------------------------------- settings

export interface SettingPlace {
  /** The route that has it. */
  page: string
  /** The `id` of its element on that page. */
  anchor: string
  /** Its name in search, clear without the page around it. */
  label: string
  keywords: string[]
}

const anchorOf = (path: string) => path.replace(/[.*_]+/g, "-")
type Places = Partial<Record<SettingPath, SettingPlace>>

const on = (
  page: string,
  settings: Partial<Record<SettingPath, [label: string, ...keywords: string[]]>>
): Places =>
  Object.fromEntries(
    Object.entries(settings).map(([path, [label, ...keywords]]) => [
      path,
      { page, anchor: anchorOf(path), label, keywords },
    ])
  )

/** Settings in a source row are found by the source's name too. */
const inSources: Places = Object.fromEntries(
  sources.flatMap((s) => {
    const page = `/sources/${s.id}`
    const place = (path: SettingPath, label: string): [SettingPath, SettingPlace] => [
      path,
      {
        page,
        anchor: anchorOf(path),
        label: label.includes(s.name)
          ? label
          : `${s.name}: ${label.charAt(0).toLowerCase()}${label.slice(1)}`,
        keywords: [s.name, SETTINGS[path].title, "source"],
      },
    ]
    const own = SWITCHES[s.id]
    return [...s.fields.map((f) => place(f.path, f.label)), ...(own ? [place(own, s.name)] : [])]
  })
)

/** Where every setting lives. Each page gives the element `anchor` as its id. */
export const places = {
  ...inSources,
  ...on("/screens", {
    "screens.*.roles": ["Widgets on a screen", "loop", "order", "add", "remove"],
    "screens.*.cycle_secs": ["Seconds per widget", "time", "duration", "dwell"],
  }),
  ...on("/shows", {
    "shows.enabled": ["Play shows on a schedule", "pixel art", "rotation"],
    "shows.every_mins": ["Minutes between shows", "schedule", "interval"],
    "shows.list": ["Shows in the rotation", "schedule"],
    "shows.order": ["Order of the screens in the rack", "arrangement", "left", "right"],
    "shows.gap_mm": ["Gap between the screens", "bezel", "millimetres", "arrangement"],
    gifs: ["Saved GIFs", "giphy", "tenor", "animation"],
  }),
  ...on("/settings", {
    "display.brightness": ["Brightness", "dim", "light"],
    "night.enabled": ["Night", "sleep", "schedule", "dark"],
    "night.start": ["Sleep time", "night", "starts"],
    "night.end": ["Wake time", "night", "ends", "morning"],
    "new_year.enabled": ["New Year countdown", "fireworks", "midnight", "december"],
    "new_year.screen": ["Screen for the New Year countdown", "midnight"],
    "new_year.hours": ["Start of the New Year countdown", "hours", "midnight"],
    "transitions.style": ["Transition style", "animation", "fade", "slide", "wipe", "iris", "zoom", "blinds"],
    "transitions.direction": ["Transition direction", "left", "right", "up", "down"],
    "transitions.secs": ["Transition length", "duration", "speed"],
    "transitions.random": ["Random transitions", "shuffle", "surprise"],
    "transitions.shows": ["Transition for shows", "pixel art"],
    "web.password": ["Web password", "login", "access", "security"],
  }),
  ...on("/power", {
    "power.mode": ["Shutdown mode", "armed", "dry run", "ups", "outage"],
    "power.triggers.runtime_left.enabled": ["Shut down on runtime left", "trigger", "battery"],
    "power.triggers.runtime_left.secs": ["Runtime left before shutdown", "trigger", "battery"],
    "power.triggers.on_battery.enabled": ["Shut down on time on battery", "trigger", "outage"],
    "power.triggers.on_battery.secs": ["Time on battery before shutdown", "trigger", "outage"],
    "power.triggers.charge.enabled": ["Shut down on battery charge", "trigger", "percent"],
    "power.triggers.charge.pct": ["Battery charge before shutdown", "trigger", "percent"],
    "power.failsafe.charge_pct": ["Failsafe charge", "low battery", "nut"],
    "power.failsafe.runtime_secs": ["Failsafe runtime", "low battery", "nut"],
    "power.ups_offdelay_secs": ["UPS off-delay", "output", "cut"],
    "power.takeover_delay_secs": ["Screens show the outage after", "takeover"],
    "power.app_stop_timeout_secs": ["Longest wait for apps to stop", "timeout", "shutdown"],
    "power.volume_detach_timeout_secs": ["Longest wait for volumes", "timeout", "longhorn"],
    "power.final_wait_secs": ["Longest wait for machines", "timeout", "power off"],
    "power.restore.auto": ["Restore apps after an outage", "automatic", "start"],
    "power.restore.timeout_secs": ["Longest wait before restore", "timeout"],
    "power.keep_namespaces": ["Namespaces that keep running", "never stop"],
    "power.order.first": ["Apps that stop first", "order"],
    "power.order.last": ["Apps that stop last", "order"],
    "power.exclude": ["Apps that never stop", "exclude"],
    "power.extra_hosts": ["Other machines on the UPS", "nas", "host"],
    "power.nut.host": ["NUT server", "ups", "address"],
    "power.nut.port": ["NUT port", "ups"],
    "power.nut.ups": ["UPS name", "nut"],
    "power.lan_address": ["Address of this Pi on the network", "nut", "lan"],
    "power.tailnet_address": ["Address of this Pi on Tailscale", "nut", "tailnet"],
  }),
  ...on("/settings/advanced/calibration", {
    "screens.*.rotate": ["Screen rotation", "turn", "calibrate", "upside down"],
    "screens.*.hflip": ["Mirror a screen", "flip", "calibrate"],
    "screens.*.spi": ["SPI bus of a screen", "pins", "wiring"],
    "screens.*.cs": ["Chip select of a screen", "pins", "wiring"],
    "screens.*.dc": ["DC pin of a screen", "pins", "wiring", "gpio"],
    "screens.*.rst": ["Reset pin of a screen", "pins", "wiring", "gpio"],
  }),
  ...on("/settings/advanced/rendering", {
    "display.fps": ["Frames per second", "frame rate", "fps"],
    "display.spi_chunk": ["SPI block size", "chunk", "bytes", "transfer"],
    "display.one_at_a_time": ["Change one screen at a time", "turns"],
    "screens.*.hz": ["SPI clock", "mhz", "speed"],
  }),
  ...on("/settings/advanced/thresholds", {
    "thresholds.hot_cpu": ["Hot CPU", "threshold", "warning"],
    "thresholds.hot_mem": ["Hot memory", "threshold", "warning"],
    "thresholds.hot_temp": ["Hot temperature", "threshold", "warning"],
  }),
  ...on("/settings/advanced/configuration", {
    "web.port": ["Web port", "address"],
    "web.bind": ["Web address", "listen", "bind", "network"],
  }),
} as Record<SettingPath, SettingPlace>

/** Where a config path is set, such as the `field` of a source; null when nowhere. */
export function placeOf(path: string): SettingPlace | null {
  const key = settingOf(path)
  return key && places[key]
}
