// The JSON shapes of the RackScreen HTTP API. `Config` mirrors the serde form
// of crates/app/src/config.rs (snake_case) plus the `web` block. Secret fields
// arrive as `null`; in a change, `null` keeps the stored value, "" clears it
// and any other string replaces it. The API says `role`; the UI says widget.

export type Secret = string | null

export interface K8sCfg {
  kubeconfig: string
}
export interface PromCfg {
  namespace: string
  service: string
  port: number
  poll_secs: number
  ignore_alerts: string[]
}
export interface QbitCfg {
  enabled: boolean
  namespace: string
  service: string
  port: number
  user: string
  pass: Secret
  poll_secs: number
}
export interface NightCfg {
  enabled: boolean
  start: string
  end: string
}
export interface ThresholdsCfg {
  hot_cpu: number
  hot_mem: number
  hot_temp: number
}
export interface DisplayCfg {
  brightness: number
  fps: number
  spi_chunk: number
  one_at_a_time: boolean
}
export interface ElectricityCfg {
  enabled: boolean
  zone: string
  token: Secret
  poll_secs: number
}
export interface LocationCfg {
  lat: number | null
  lon: number | null
}
export interface WeatherCfg {
  enabled: boolean
  poll_secs: number
}
export interface RainCfg {
  enabled: boolean
  poll_secs: number
}
export interface IssCfg {
  enabled: boolean
  min_elevation: number
}
export interface GithubCfg {
  enabled: boolean
  token: Secret
  poll_secs: number
  ci_repos: string[]
}
export interface PowerCfg {
  mode: PowerMode
  nut: { host: string; port: number; ups: string }
  triggers: {
    runtime_left: { enabled: boolean; secs: number }
    on_battery: { enabled: boolean; secs: number }
    charge: { enabled: boolean; pct: number }
  }
  failsafe: { charge_pct: number; runtime_secs: number }
  ups_offdelay_secs: number
  takeover_delay_secs: number
  app_stop_timeout_secs: number
  volume_detach_timeout_secs: number
  final_wait_secs: number
  keep_namespaces: string[]
  order: { first: string[]; last: string[] }
  exclude: string[]
  restore: { auto: boolean; timeout_secs: number }
  /** Machines on the UPS that are not k3s nodes (the NAS). */
  extra_hosts: { name: string; ip: string }[]
  lan_address: string
  tailnet_address: string
}
export interface ArgocdCfg {
  enabled: boolean
  namespace: string
}
export interface ArrCfg {
  service: string
  port: number
  api_key: Secret
}
export interface MediaCfg {
  enabled: boolean
  namespace: string
  radarr: ArrCfg
  sonarr: ArrCfg
  lidarr: ArrCfg
}
export interface JellyfinCfg {
  enabled: boolean
  url: string
  api_key: Secret
  poll_secs: number
}
export type BambuMode = "lan" | "cloud"
export type BambuRegion = "global" | "china"
export interface BambuCfg {
  enabled: boolean
  mode: BambuMode
  region: BambuRegion
  host: string
  serial: string
  access_code: Secret
}
export interface HaEntityCfg {
  name: string
  entity: string
  label?: string
  attribute?: string
  unit?: string
  min?: number | null
  max?: number | null
}
export interface HomeAssistantCfg {
  enabled: boolean
  url: string
  token: Secret
  poll_secs: number
  /** Left out when empty. */
  entities?: HaEntityCfg[]
}
export interface SpotifyCfg {
  enabled: boolean
  client_id: string
}
export interface ShowsCfg {
  enabled: boolean
  every_mins: number
  gap_mm: number
  /** Left out while it is every show. */
  list?: string[]
  /** Config index of each screen from the left; left out = config order. */
  order?: number[] | null
}
/** The countdown on the last day of the year. */
export interface NewYearCfg {
  enabled: boolean
  /** Hours before midnight at which it goes on its screen. */
  hours: number
  /** Config index of that screen; left out = the rightmost. */
  screen?: number | null
}
export interface ShowTransitionCfg {
  style: string
  direction: string
  secs: number
}
export interface TransitionsCfg {
  /** A style id from data/transitions.ts. */
  style: string
  /** The style's direction; "" is the style's default. */
  direction: string
  secs: number
  random: boolean
  /** The shows' own transition; left out or null = the same as the screens'. */
  shows?: ShowTransitionCfg | null
}
export interface GifCfg {
  name: string
  url: string
}
export type GifRating = "g" | "pg" | "pg-13" | "r"
export interface GifSearchCfg {
  giphy_key: Secret
  tenor_key: Secret
  rating: GifRating
}
/** A role name, or a role with its own seconds on screen (3 to 300). */
export type RoleEntry = string | { role: string; secs?: number | null }
export interface ScreenCfg {
  roles: RoleEntry[]
  /** Seconds on screen for each entry without its own. */
  cycle_secs: number
  spi: number
  cs: number
  dc: number
  rst: number
  rotate: number
  hflip: boolean
  hz: number
}
export interface AiModelsCfg {
  enabled: boolean
  api_key: Secret
  poll_secs: number
  page_secs: number
}

export interface WebCfg {
  enabled: boolean
  bind: string
  port: number
  password: Secret
}

export interface Config {
  k8s: K8sCfg
  prometheus: PromCfg
  qbittorrent: QbitCfg
  night: NightCfg
  thresholds: ThresholdsCfg
  display: DisplayCfg
  electricity: ElectricityCfg
  location: LocationCfg
  weather: WeatherCfg
  rain: RainCfg
  iss: IssCfg
  /** Left out while it is the default (15 fps); 10, 15 or 30. */
  sen?: { fps: number }
  /** Left out while it is the default. */
  portwatch?: { poll_secs: number }
  /** Always sent by GET /api/config, even when the file leaves it out. */
  power: PowerCfg
  ai_models: AiModelsCfg
  github: GithubCfg
  argocd: ArgocdCfg
  media: MediaCfg
  jellyfin: JellyfinCfg
  spotify: SpotifyCfg
  bambu: BambuCfg
  homeassistant: HomeAssistantCfg
  shows: ShowsCfg
  new_year: NewYearCfg
  transitions: TransitionsCfg
  /** Left out when empty. */
  gifs?: GifCfg[]
  gif_search: GifSearchCfg
  screens: ScreenCfg[]
  web: WebCfg
}

/** Dotted paths of every secret field. */
export const SECRET_PATHS = [
  "qbittorrent.pass",
  "electricity.token",
  "github.token",
  "ai_models.api_key",
  "media.radarr.api_key",
  "media.sonarr.api_key",
  "media.lidarr.api_key",
  "jellyfin.api_key",
  "bambu.access_code",
  "homeassistant.token",
  "web.password",
  "gif_search.giphy_key",
  "gif_search.tenor_key",
] as const
export type SecretPath = (typeof SECRET_PATHS)[number]

export type SecretsMap = Partial<Record<SecretPath, boolean>>

export interface ConfigResponse {
  config: Config
  /** Which secrets are set. */
  secrets: SecretsMap
  /** A hash of the config file; `Status.config_rev` follows it. */
  rev: string
}
/** What a change restarts: `live` nothing, `monitor` the panels, `process` the service. */
export type ApplyKind = "none" | "live" | "monitor" | "process"
export interface SaveResponse extends ConfigResponse {
  restart: "monitor" | "process" | "none"
  apply: ApplyKind
}
/** The answer to `POST /api/config/validate`: what saving it would do, or what is wrong. */
export type Validation =
  | { ok: true; restart: SaveResponse["restart"]; apply: ApplyKind; power: PowerCfg }
  | { ok: false; error: string }
/** The body of `PATCH /api/config`: dotted paths, all of them or none. */
export interface PatchBody {
  set: Record<string, unknown>
  /** What must be stored for the change to happen; else the answer is 409. */
  expect?: Record<string, unknown>
}

export type GifProvider = "giphy" | "tenor"
export interface GifHit {
  id: string
  title: string
  /** The link to store under gifs:. */
  url: string
  preview: string
  width: number
  height: number
  /** Frames of the full GIF when the provider says (GIPHY), else null. */
  frames: number | null
}
export interface GifPage {
  results: GifHit[]
  /** Pass back as offset for the next page; null at the end. */
  next: string | null
}
export type GifProviders = Record<GifProvider, boolean>

export interface AuthState {
  required: boolean
  authenticated: boolean
}

export interface Info {
  version: string
  hostname: string
  sim: boolean
  started_unix: number
  config_path: string
  config_writable: boolean
  fix_hint: string | null
  addresses: string[]
  screens: number
}

export type NightMode = "auto" | "on" | "off"
export type Showing = "role" | "show" | "night" | "pattern" | "identify"
export type LinkState = "ok" | "warn" | "down" | "off"
export type Tone = "ok" | "warn" | "bad" | "muted"

export interface ScreenStatus {
  index: number
  /** The widget of the loop, also while a hold or a show covers it. */
  role: string
  title: string
  roles: string[]
  /** The current role's seconds on screen. */
  cycle_secs: number
  cycle_progress: number
  showing: Showing
  /** Place of the current widget in `roles`; null while one that was taken out is still up. */
  entry: number | null
  /** How long it has been up. Stands still under a hold or a show. */
  elapsed_secs: number
  dwell_secs: number
  /** Its time is over; the screen waits for its turn to change. */
  waiting: boolean
  /** The place that comes next; null when there is nothing to change to. */
  next: number | null
  /** A widget shown over the loop. */
  hold: { role: string; left_secs: number } | null
  /** A widget that stays on over the loop without an end in sight: the New Year countdown. */
  pinned?: string | null
}
export type PlayKind = "show" | "gif" | "widget"
/** What the whole rack plays: a show, or one widget on every screen. */
export interface PlayStatus {
  /** A show's id, or the role that every screen holds. */
  id: string
  title: string
  kind: PlayKind
  left_secs: number
}
export interface GifStatus {
  name: string
  /** On a screen; only those are decoded. */
  used: boolean
  state: GifLoadState
  frames: number | null
  bytes: number | null
  error: string | null
}
export interface LinkStatus {
  name: string
  state: LinkState
  detail: string
}
export interface FrameStats {
  index: number
  render_ms: number
  render_p95_ms: number
  push_ms: number
  fps: number
}
export interface Tile {
  key: string
  label: string
  value: string
  unit: string
  tone: Tone
}
export type MonitorState = "starting" | "running" | "stopped" | "error"

export interface Status {
  monitor: { state: MonitorState; error: string | null; since_unix: number }
  night: { mode: NightMode; active: boolean }
  /** How far the clock of the Pi is ahead of UTC. */
  utc_offset_secs: number
  screens: ScreenStatus[]
  play: PlayStatus | null
  /** Seconds until the next scheduled show, when one will come. */
  next_show_secs: number | null
  links: LinkStatus[]
  stats: FrameStats[]
  tiles: Tile[]
  gifs: GifStatus[]
  config_rev: string
  /** How old this was when it left the Pi. */
  age_ms: number | null
  host: {
    cpu_temp_c: number | null
    load1: number | null
    mem_used_mb: number | null
    mem_total_mb: number | null
  }
}

export interface RoleInfo {
  name: string
  title: string
  group: string
  description: string
  /** The setting that is missing, such as "Location". */
  needs: string | null
  /** The id of its source. */
  source: SourceId
  /** Its own colour on the panel, `#rrggbb`. */
  color: string
  /** It can show right now. */
  available: boolean
  /** Why it cannot. */
  reason: string | null
}

export type SourceId =
  | "kubernetes"
  | "ups"
  | "electricity"
  | "weather"
  | "sen"
  | "downloads"
  | "jellyfin"
  | "spotify"
  | "bambu"
  | "homeassistant"
  | "github"
  | "ai-models"
  | "portwatch"
  | "gif-search"
/** `waiting`: set up, no answer yet. `attention`: it fails, or a setting is missing. */
export type SourceState = "connected" | "waiting" | "attention" | "off"
export interface SourceStatus {
  id: SourceId
  name: string
  state: SourceState
  detail: string
  /** Seconds since the last good answer. */
  age_secs: number | null
  problem: string | null
  fix: string | null
  /** The setting that fixes it. */
  field: string | null
  /** Its widgets, by their role name. */
  widgets: string[]
}

/** The last day in 288 steps, oldest first; null where there was no data. */
export interface History {
  step_secs: number
  end_unix: number
  cpu: (number | null)[]
  mem: (number | null)[]
  temp: (number | null)[]
  power: (number | null)[]
}

export interface ShowInfo {
  id: string
  title: string
  /** Its length, without the transitions around it. */
  secs: number
}

export type LogLevel = "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR"
export interface LogLine {
  seq: number
  unix_ms: number
  level: LogLevel
  target: string
  msg: string
}
export interface LogsPage {
  lines: LogLine[]
  next: number
}

export interface HaValue {
  state: string
  /** Its name in Home Assistant. */
  name: string
  unit: string | null
}

export interface BambuState {
  mode: BambuMode
  logged_in: boolean
  account: string | null
  region: BambuRegion | null
  /** Unix seconds. */
  expires_at: number | null
  status: string
  /** A login waiting for its emailed (`code`) or authenticator (`tfa`) code. */
  pending: "code" | "tfa" | null
}

export interface BambuPrinter {
  serial: string
  name: string
  model: string
  online: boolean
}

export interface SpotifyState {
  enabled: boolean
  client_id_set: boolean
  logged_in: boolean
  status: string
}

export interface UpdateState {
  current: string
  latest: string | null
  newer: boolean
  can_self_update: boolean
  job: { state: "idle" | "running" | "done" | "failed"; log: string[] }
}

export interface SystemInfo {
  model: string | null
  os: string | null
  kernel: string | null
  arch: string
  hostname: string
  uptime_secs: number | null
  cpu: {
    cores: number | null
    usage_pct: number | null
    temp_c: number | null
    freq_mhz: number | null
    load: [number, number, number] | null
  }
  memory: {
    total_mb: number
    available_mb: number
    used_mb: number
    swap_total_mb: number
    swap_used_mb: number
  } | null
  disk: { path: string; total_gb: number; used_gb: number } | null
  process: { rss_mb: number | null; cpu_pct: number | null; threads: number | null; uptime_secs: number }
  throttled: { now: boolean; since_boot: boolean; flags: string[]; raw: number } | null
  network: { iface: string; ipv4: string }[]
}

export type GifLoadState = "off" | "loading" | "ready" | "error"
export interface GifMemoryRow {
  name: string
  used: boolean
  state: GifLoadState
  frames: number | null
  mb: number | null
  error: string | null
}
export interface GifMemory {
  memory: { total_mb: number | null; available_mb: number | null; process_rss_mb: number | null }
  frame_bytes: number
  max_frames: number
  max_gif_mb: number
  reserve_mb: number
  gifs: GifMemoryRow[]
  decoded_mb: number
  pending_mb: number
  budget_mb: number | null
  left_mb: number | null
  fits_more: number | null
}

/** The states the page knows; a newer Tailscale may report others. */
export type TailscaleBackendState =
  "NoState" | "NeedsLogin" | "NeedsMachineAuth" | "Starting" | "Running" | "Stopped" | (string & {})

export interface TailscaleDevice {
  hostname: string
  /** MagicDNS name without the trailing dot; "" when there is none. */
  dns_name: string
  ips: string[]
  os: string
  online: boolean
  last_seen: string | null
  exit_node: boolean
}

export interface TailscaleState {
  installed: boolean
  version: string | null
  /** The service user is Tailscale's operator (can run up/down/set without root). */
  operator_ok: boolean
  /** sudo allows the one-click `rackscreen tailscale-setup`. */
  can_setup: boolean
  /** `web.password` is set; every Tailscale action is refused (403) without it. */
  password_set: boolean
  backend_state: TailscaleBackendState | null
  auth_url: string | null
  self: TailscaleDevice | null
  tailnet: string | null
  user: { login: string; display_name: string } | null
  peers: TailscaleDevice[]
  ssh: boolean
  serve: { on: boolean; url: string | null }
  health: string[]
  /** The Pi's hostname (the default device name). */
  hostname: string
  error: string | null
}

export interface TailscaleSetupJob {
  state: "idle" | "running" | "done" | "failed"
  log: string[]
}

export interface TailscaleLoginResult {
  auth_url: string | null
  running: boolean
}

export interface TailscaleServeResult {
  on: boolean
  url: string | null
  /** HTTPS is off on the tailnet: where to turn it on. */
  enable_url?: string
  error?: string
}

export type PowerMode = "off" | "dry" | "armed"
export type PowerTrigger = "runtime_left" | "on_battery" | "charge" | "manual"
export type PowerStage =
  "on_battery" | "stopping_apps" | "waiting_volumes" | "fsd" | "power_back" | "restoring" | "restore_failed"
export type PowerRunKind = "real" | "dry" | "app_stop_test"

export interface UpsReading {
  on_battery: boolean
  low_battery: boolean
  fsd: boolean
  charging: boolean
  charge_pct: number | null
  runtime_secs: number | null
  load_pct: number
  input_v: number
  /** W; 0 when the UPS does not say. */
  nominal_w: number
  offdelay_secs: number
}

export interface PowerProgress {
  apps_stopped: number
  apps_total: number
  volumes_left: number
  hosts_up: number
  hosts_expected: number
}

export interface PowerView {
  stage: PowerStage
  takeover: boolean
  dry: boolean
  ups: UpsReading
  next: [PowerTrigger, number] | null
  trigger: PowerTrigger | null
  progress: PowerProgress
  full_runtime_secs: number | null
}

export type PowerState =
  | { state: "idle" }
  | { state: "on_battery"; since: number }
  | { state: "stopping_apps" | "waiting_volumes"; kind: PowerRunKind; trigger: PowerTrigger; started: number }
  | { state: "fsd"; kind: PowerRunKind; trigger: PowerTrigger; at: number }
  | { state: "restoring"; started: number }
  | { state: "restore_failed"; error: string }

export interface PowerRecs {
  shutdown_needs_secs: number
  runtime_left_secs: number
  on_battery_secs: number
  charge_pct: number
  failsafe_runtime_secs: number
  full_runtime_secs: number | null
}

export type PowerWarning =
  | { kind: "not_enough_runtime"; needs_secs: number; have_secs: number }
  | { kind: "charging"; pct: number }
  | { kind: "hosts_missing"; names: string[] }
  | { kind: "failsafe_short"; failsafe_secs: number; needs_secs: number }
  | { kind: "final_wait_long"; wait_secs: number; failsafe_secs: number }

export interface PowerHost {
  name: string
  ip: string
  connected: boolean
  /** A k3s node; else an extra host (the NAS). */
  node: boolean
}

export interface PowerStatus {
  running: boolean
  mode: PowerMode
  nut_ok: boolean
  nut_error: string | null
  ups: UpsReading | null
  state: PowerState
  /** The last FSD failed; it is sent again while on battery. */
  fsd_error: string | null
  view: PowerView | null
  hosts: PowerHost[]
  recs: PowerRecs | null
  warnings: PowerWarning[]
  measured: {
    app_stop_secs: number | null
    hosts_off_secs: number | null
    discharge: { load_w: number; pct_per_min: number }[]
  }
  /** First / then / last, as ns/Kind/name. */
  plan: [string[], string[], string[]] | null
  restore_pending: boolean
  setup: {
    /** nut-setup ran to the end: NUT restarted with its settings. */
    nut_setup: boolean
    /** What the last good nut-setup applied. */
    nut_applied: {
      unix: number
      ups: string
      failsafe_charge_pct: number
      failsafe_runtime_secs: number
      offdelay_secs: number
      shutdowncmd: string
    } | null
    /** "what: applied → config" for settings changed since; run nut-setup again. */
    nut_drift: string[]
    /** upsmon's SHUTDOWNCMD runs power-final. */
    shutdowncmd: boolean
    token: boolean
    /** "verb group/resource" and whether it is allowed; null before the first check. */
    service_account: [string, boolean][] | null
    k8s_error: string | null
  }
  version: number
}

export interface PowerLogEntry {
  unix: number
  kind: string
  text: string
  secs?: number
  discharge?: { load_w: number; pct_per_min: number }
}

export interface PowerSetup {
  nut_setup: boolean
  /** A web password is set; without one the NUT password and snippets are left out. */
  password_set: boolean
  ups: string
  lan_address: string
  tailnet_address: string
  user: string
  password: string | null
  upsmon_conf: string | null
  fedora: string | null
  debian: string | null
  truenas: {
    identifier: string
    mode: string
    remote_host: string
    port: number
    user: string
    password: string
    shutdown_mode: string
  } | null
  manifest: string
}

export type PowerAction = "dry-run" | "app-stop-test" | "shutdown-now" | "cancel" | "restore"
