import type { Config, LogLevel, RoleInfo, ShowInfo, SourceId } from "../types"

export const SHOWS: ShowInfo[] = [
  { id: "freight", title: "Dusk freight", secs: 12 },
  { id: "deep-sea", title: "Deep sea lantern", secs: 12 },
  { id: "paper-plane", title: "Air mail", secs: 11 },
  { id: "storm", title: "Thunderstorm", secs: 11.5 },
  { id: "day", title: "Day in a minute", secs: 12 },
  { id: "space", title: "Space hitchhiker", secs: 12 },
  { id: "birds", title: "Birds at sunset", secs: 11.5 },
  { id: "fireworks", title: "Harbour fireworks", secs: 12 },
  { id: "alpine", title: "Mountains: alpine dawn", secs: 12 },
  { id: "caravan", title: "Desert: caravan", secs: 12 },
  { id: "desert-night", title: "Desert: night tumbleweed", secs: 12 },
  { id: "boulder", title: "Temple run", secs: 10 },
  { id: "time-car", title: "Time machine", secs: 10 },
  { id: "kaiju", title: "Monster in the harbour", secs: 11 },
  { id: "heist", title: "The heist", secs: 10 },
  { id: "shark", title: "Beach day", secs: 10 },
  { id: "dino-chase", title: "Dinosaur chase", secs: 10 },
  { id: "dragon", title: "Dragon over the castle", secs: 10 },
  { id: "pirates", title: "Broadside", secs: 11 },
  { id: "aurora", title: "Northern lights", secs: 10 },
  { id: "launch", title: "Lift-off", secs: 12 },
  { id: "hyperspace", title: "Jump to hyperspace", secs: 10 },
  { id: "ufo", title: "Close encounter", secs: 12 },
  { id: "moon-landing", title: "Lunar landing", secs: 12 },
  { id: "mech", title: "Giant robot at dusk", secs: 11 },
  { id: "black-hole", title: "Event horizon", secs: 10 },
  { id: "lighthouse", title: "Lighthouse keeper", secs: 12 },
  { id: "balloons", title: "Balloon festival", secs: 12 },
  { id: "rooftop-cat", title: "Rooftop cat", secs: 12 },
  { id: "sledding", title: "Snow day", secs: 12 },
  { id: "meadow", title: "Bee's day", secs: 12 },
]

type Def = [name: string, title: string, group: string, source: SourceId, color: string]
export const ROLES: Def[] = [
  ["cpu", "CPU", "Cluster", "kubernetes", "#6ea8fe"],
  ["mem", "Memory", "Cluster", "kubernetes", "#a48bfa"],
  ["pods", "Pods", "Cluster", "kubernetes", "#5cc8c3"],
  ["health", "Cluster", "Cluster", "kubernetes", "#5bd18b"],
  ["thermal", "Thermal", "Cluster", "kubernetes", "#f2b84b"],
  ["storage", "Storage", "Cluster", "kubernetes", "#a48bfa"],
  ["power-mix", "Power mix", "Energy", "electricity", "#f2b84b"],
  ["renewable", "Renewable", "Energy", "electricity", "#5bd18b"],
  ["gh-activity", "Contributions", "GitHub", "github", "#5bd18b"],
  ["weather", "Weather", "Sky", "weather", "#6ea8fe"],
  ["wind", "Wind", "Sky", "weather", "#5cc8c3"],
  ["aqi", "Air quality", "Sky", "weather", "#5bd18b"],
  ["rain", "Rain", "Sky", "weather", "#6ea8fe"],
  ["sun", "Sun", "Sky", "weather", "#f2b84b"],
  ["moon", "Moon", "Sky", "weather", "#d6d6e0"],
  ["iss", "ISS pass in", "Sky", "weather", "#ededef"],
  ["ups", "UPS", "Cluster", "ups", "#5bd18b"],
  ["net", "Network", "Cluster", "kubernetes", "#6ea8fe"],
  ["deploys", "Deploys today", "Cluster", "kubernetes", "#f2a65a"],
  ["media", "Media", "Media", "downloads", "#5cc8c3"],
  ["traffic", "Web traffic", "Cluster", "kubernetes", "#6ea8fe"],
  ["restarts", "Restarts · 24h", "Cluster", "kubernetes", "#f2b84b"],
  ["uptime", "Uptime", "Cluster", "kubernetes", "#5bd18b"],
  ["fans", "Fans", "Cluster", "kubernetes", "#5cc8c3"],
  ["mains", "Mains", "Cluster", "ups", "#f2b84b"],
  ["load", "Load", "Cluster", "kubernetes", "#6ea8fe"],
  ["ci", "CI", "GitHub", "github", "#5bd18b"],
  ["jellyfin", "Now playing", "Media", "jellyfin", "#a48bfa"],
  ["music", "Music", "Media", "spotify", "#5bd18b"],
  ["printer", "3d printer", "Home", "bambu", "#5bd18b"],
  ["sen", "Sen live", "Sky", "sen", "#6ea8fe"],
  ["portwatch", "Portwatch", "Gaming", "portwatch", "#f06a9b"],
  ["watts", "Watts", "Cluster", "ups", "#5cc8c3"],
  ["ai-models", "AI models", "AI", "ai-models", "#f2a65a"],
]

export const SEN_REASON = "Sen shows the day side of the Earth only."

/** Like `role_list` in crates/web/src/roles.rs. */
export function rolesFor(cfg: Config, isSet: (secret: string) => boolean): RoleInfo[] {
  const located = cfg.location.lat !== null && cfg.location.lon !== null
  const needs = (name: string, source: SourceId): string | null => {
    switch (source) {
      case "electricity":
        return cfg.electricity.enabled && isSet("electricity.token") ? null : "Electricity Maps token"
      case "weather":
        if (!located) return "Location"
        if (name === "rain") return cfg.rain.enabled ? null : "Rain on"
        if (name === "iss") return cfg.iss.enabled ? null : "ISS on"
        return cfg.weather.enabled || name === "sun" || name === "moon" ? null : "Weather on"
      case "sen":
        return !located ? "Location" : cfg.iss.enabled ? null : "ISS on"
      case "github":
        return cfg.github.enabled && isSet("github.token") ? null : "GitHub token"
      case "ai-models":
        return cfg.ai_models.enabled && isSet("ai_models.api_key") ? null : "Artificial Analysis key"
      case "jellyfin":
        return cfg.jellyfin.enabled && cfg.jellyfin.url ? null : "Jellyfin URL"
      case "bambu":
        return cfg.bambu.enabled && cfg.bambu.serial ? null : "Bambu printer"
      case "homeassistant":
        return cfg.homeassistant.enabled && isSet("homeassistant.token") ? null : "Home Assistant token"
      case "spotify":
        return cfg.spotify.enabled || cfg.jellyfin.enabled ? null : "Spotify or Jellyfin"
      default:
        return name === "deploys" && !cfg.argocd.enabled ? "Argo CD on" : null
    }
  }
  const builtin = ROLES.map(([name, title, group, source, color]) => ({
    name,
    title,
    group,
    description: `${title}.`,
    needs: needs(name, source),
    source,
    color,
    available: name !== "sen",
    reason: name === "sen" ? SEN_REASON : null,
  }))
  const list = { available: true, reason: null }
  const gifs = (cfg.gifs ?? []).map((g) => ({
    ...list,
    name: `gif:${g.name}`,
    title: g.name,
    group: "GIFs",
    description: "A GIF over the whole panel, from the gifs list.",
    needs: null,
    source: "gif-search" as const,
    color: "#f2a65a",
  }))
  const entities = (cfg.homeassistant.entities ?? []).map((e) => ({
    ...list,
    name: `ha:${e.name}`,
    title: e.label || e.name,
    group: "Home",
    description: "A Home Assistant entity.",
    needs: needs(e.name, "homeassistant"),
    source: "homeassistant" as const,
    color: "#f2a65a",
  }))
  return [...builtin, ...entities, ...gifs]
}

const wiring = (i: number) => ({
  cycle_secs: 15,
  spi: i < 2 ? 0 : 1,
  cs: i % 2,
  dc: [6, 13, 23, 4][i],
  rst: [5, 26, 22, 27][i],
  rotate: 270,
  hflip: i > 0,
  hz: 50_000_000,
})

/** A Pi that was just installed: no source is set up. */
export function freshConfig(): Config {
  const c = defaultConfig()
  return {
    ...c,
    electricity: { ...c.electricity, enabled: false },
    location: { lat: null, lon: null },
    weather: { ...c.weather, enabled: false },
    rain: { ...c.rain, enabled: false },
    iss: { ...c.iss, enabled: false },
    github: { ...c.github, enabled: false, ci_repos: [] },
    homeassistant: { ...c.homeassistant, enabled: false, url: "", entities: undefined },
    spotify: { enabled: false, client_id: "" },
    gifs: undefined,
    screens: ["cpu", "mem", "pods", "health"].map((role, i) => ({ roles: [role], ...wiring(i) })),
  }
}

export function defaultConfig(): Config {
  return {
    k8s: { kubeconfig: "~/k8s-monitor.yaml" },
    prometheus: {
      namespace: "monitoring",
      service: "auto",
      port: 9090,
      poll_secs: 5,
      ignore_alerts: ["Watchdog", "InfoInhibitor"],
    },
    qbittorrent: {
      enabled: true,
      namespace: "arr-stack",
      service: "qbittorrent",
      port: 8080,
      user: "",
      pass: null,
      poll_secs: 3,
    },
    night: { enabled: true, start: "23:00", end: "07:00" },
    thresholds: { hot_cpu: 90, hot_mem: 90, hot_temp: 70 },
    display: { brightness: 0.85, fps: 60, spi_chunk: 4096, one_at_a_time: true },
    electricity: { enabled: true, zone: "NL", token: null, poll_secs: 300 },
    location: { lat: 52.0907, lon: 5.1214 },
    weather: { enabled: true, poll_secs: 600 },
    rain: { enabled: true, poll_secs: 300 },
    iss: { enabled: true, min_elevation: 10 },
    power: {
      mode: "dry",
      nut: { host: "127.0.0.1", port: 3493, ups: "apc" },
      triggers: {
        runtime_left: { enabled: true, secs: 480 },
        on_battery: { enabled: true, secs: 600 },
        charge: { enabled: false, pct: 50 },
      },
      failsafe: { charge_pct: 10, runtime_secs: 300 },
      ups_offdelay_secs: 20,
      takeover_delay_secs: 5,
      app_stop_timeout_secs: 180,
      volume_detach_timeout_secs: 120,
      final_wait_secs: 180,
      keep_namespaces: ["kube-system", "longhorn-system", "tailscale", "kured", "external-secrets", "pihole"],
      order: { first: [], last: [] },
      exclude: [],
      restore: { auto: true, timeout_secs: 900 },
      extra_hosts: [{ name: "truenas-scale", ip: "100.113.227.66" }],
      lan_address: "192.168.0.21",
      tailnet_address: "100.101.102.103",
    },
    github: { enabled: true, token: null, poll_secs: 60, ci_repos: ["SilkePilon/RackScreen"] },
    ai_models: { enabled: false, api_key: null, poll_secs: 21600, page_secs: 12 },
    argocd: { enabled: true, namespace: "argocd" },
    media: {
      enabled: false,
      namespace: "arr-stack",
      radarr: { service: "auto", port: 7878, api_key: null },
      sonarr: { service: "auto", port: 8989, api_key: null },
      lidarr: { service: "auto", port: 8686, api_key: null },
    },
    jellyfin: { enabled: false, url: "", api_key: null, poll_secs: 5 },
    bambu: { enabled: false, mode: "lan", region: "global", host: "", serial: "", access_code: null },
    homeassistant: {
      enabled: true,
      url: "http://homeassistant.local:8123",
      token: null,
      poll_secs: 15,
      entities: [{ name: "living-temp", entity: "sensor.living_room_temperature", label: "Living room" }],
    },
    spotify: { enabled: true, client_id: "4f1c9a2b7e0d4c3f8a6b5d2e1f0a9c8b" },
    shows: { enabled: true, every_mins: 15, gap_mm: 25 },
    new_year: { enabled: true, hours: 24 },
    transitions: { style: "fade-black", direction: "", secs: 0.4, random: false },
    gifs: [
      { name: "party", url: "https://giphy.com/gifs/party-parrot-l3q2zVr6cu95nF6O4" },
      { name: "nod", url: "https://tenor.com/view/nod-yes-gif-12345678" },
    ],
    gif_search: { giphy_key: null, tenor_key: null, rating: "g" },
    screens: [
      { roles: ["cpu", { role: "power-mix", secs: 30 }, "watts"], ...wiring(0) },
      {
        roles: [{ role: "weather", secs: 20 }, { role: "rain", secs: 10 }, "renewable", "sun"],
        ...wiring(1),
      },
      { roles: [{ role: "music", secs: 30 }, "pods"], ...wiring(2) },
      { roles: ["health", { role: "iss", secs: 45 }, "sen", "gh-activity"], ...wiring(3) },
    ],
    web: { enabled: true, bind: "0.0.0.0", port: 8740, password: null },
  }
}

const TARGET: Record<string, string> = {
  prometheus: "rackscreen_sources::prometheus",
  k8s: "rackscreen_sources::k8s",
  render: "rackscreen_app::render",
  weather: "rackscreen_sources::weather",
  spotify: "rackscreen_sources::spotify",
  electricity: "rackscreen_sources::electricity",
  monitor: "rackscreen_app::monitor",
  web: "rackscreen_web::server",
  qbittorrent: "rackscreen_sources::qbittorrent",
  shows: "rackscreen_app::shows",
  spi: "rackscreen_app::spi",
}
const MESSAGES: [LogLevel, string][] = [
  ["INFO", "prometheus: 14 series in 38 ms"],
  ["INFO", "k8s: watch pods resync, 112 pods on 7 nodes"],
  ["DEBUG", "render: screen 2 frame 3.1 ms, push 20.8 ms"],
  ["INFO", "weather: Utrecht 11.4 °C, partly cloudy"],
  ["WARN", "spotify: 429 Too Many Requests, retry after 12 s"],
  ["INFO", "electricity: NL 61% renewable, 214 gCO2eq/kWh"],
  ["DEBUG", "monitor: widget change on screen 1 to power-mix"],
  ["INFO", "web: GET /api/status 200 in 0.4 ms"],
  ["WARN", "prometheus: alert KubeMemoryOvercommit firing"],
  ["ERROR", "qbittorrent: connect 10.43.12.7:8080: connection refused"],
  ["INFO", "shows: next show in 14 min"],
  ["DEBUG", "spi: chunk 4096 B, 28 transfers per frame"],
]
let seq = 1
export function makeLog(at = Date.now()) {
  const [level, msg] = MESSAGES[Math.floor(Math.random() * MESSAGES.length)]
  const target = TARGET[msg.split(":")[0]] ?? "rackscreen_app"
  return { seq: seq++, unix_ms: at, level, target, msg }
}
