// A fake RackScreen API for `npm run dev:mock`. It patches fetch for /api/*, and
// swaps the live-frame socket and the log stream for local ones.
//
// `?mock=` starts it in a state, several with commas:
//   offline    the Pi does not answer
//   stopped    the service runs, the panels do not, until they are started
//   readonly   the config file cannot be written
//   empty      just installed: only the cluster and the UPS, no history, no GIFs
//   attention  the printer, on Screen 2, does not answer
//   trouble    four sources fail, each in another way
//   login      a password is needed ("rackscreen")
// and for the UPS and the shutdown (power.ts), which is set to dry run:
//   battery    the power is out, the UPS runs on battery
//   armed      set up, tested and armed; with battery: an outage that is real
//   off        the shutdown is off
//   shutdown   armed, and the apps are being stopped now
//   signal     armed, and the machines are powering off now
//   nosignal   the same, but the signal did not reach NUT
//   back       the power came back before that, the apps are being put back
//   failed     the apps did not come back
//   tight      a shutdown that takes longer than the battery lasts
//   noups      NUT does not answer
//   nosetup    nothing of the shutdown is set up
//   nopassword no web password
// and for the Pi and its version:
//   update       there is a newer release
//   updatefails  there is, and it cannot be installed
//   updatesame   there is, and the service comes back with the old version
//   norelease    GitHub does not answer, so the newest release is not known
//   noself       RackScreen may not update itself
//   undervolt    the power supply is too weak
//   nosystem     the Pi says nothing about itself
//   wrongpins    the panels cannot start, the way they are wired
// and for the shows and the GIFs:
//   gifs     five saved GIFs, some on a screen; one of them does not load
//   full     more GIFs on the screens than the Pi has memory for
//   nokey    no key for GIPHY, so no search (also as ?nogifkeys)
// A search for "nothing" finds nothing, and one for "limit" is refused by GIPHY.
// Others: ?ts= (tailscale.ts).
// A restart of the service logs everyone out, and the page loads again after
// it; what was set until then is kept for that one time.
// From the console: __mock.offline(true), __mock.login(true), __mock.state,
// __mock.power.mains(false), __mock.power.skip(60).

import { parse, stringify } from "yaml"

import { pictureOf, places } from "../catalog"
import { setLiveFactory, setLogStreamFactory, type LiveSocket, type LogSource } from "../live"
import { isIp } from "../address"
import { classifyLink, setGifPicture } from "../gif"
import { getAt, same, setAt } from "../path"
import { entryRole, entrySecs } from "../roles"
import { STYLES, type TransitionDirection } from "../transitions"
import {
  SECRET_PATHS,
  type ApplyKind,
  type Config,
  type GifHit,
  type GifPage,
  type GifProvider,
  type History,
  type LogLine,
  type NightMode,
  type PatchBody,
  type SecretPath,
  type Status,
  type SystemInfo,
  type UpdateState,
} from "../types"
import { defaultConfig, freshConfig, makeLog, rolesFor, ROLES, SHOWS } from "./config"
import { drawFrame } from "./frames"
import { MockPower } from "./power"
import { Rack } from "./rack"
import "./show-art"
import { sourcesFor, STATES } from "./sources"
import { mockHas } from "./switches"
import { tailscaleIp, tailscaleRoute } from "./tailscale"

const empty = mockHas("empty")
let stopped = mockHas("stopped")
const readonly = mockHas("readonly")
const attention = mockHas("attention")
const SPOTIFY_LOGIN_MS = 10 * 60_000
const FIX_HINT = "Run `sudo rackscreen install` once to let the web UI save the config"

function startConfig(): Config {
  const c = empty ? freshConfig() : defaultConfig()
  if (attention) {
    c.bambu = { ...c.bambu, enabled: true, host: "192.168.1.50", serial: "01P00A391800123" }
    c.screens[1].roles = [...c.screens[1].roles, "printer"]
  }
  if (mockHas("wrongpins")) c.screens[2].dc = c.screens[0].dc
  const real = (["armed", "shutdown", "signal", "nosignal", "back", "failed", "tight"] as const).some((s) =>
    mockHas(s)
  )
  if (real || mockHas("off") || mockHas("nosetup")) c.power.mode = real ? "armed" : "off"
  if (mockHas("tight")) {
    c.power.triggers.runtime_left.secs = 360
    c.power.triggers.on_battery.enabled = false
  }
  if (mockHas("gifs") || mockHas("full")) {
    c.gifs!.push(
      { name: "cat-jam", url: "https://giphy.com/gifs/cat-jam-1a2b3c4d5e6f7g8h" },
      { name: "dance", url: "https://media.giphy.com/media/9i8u7y6t5r4e3w2q/giphy.gif" },
      { name: "the-longest-name-of-all", url: "https://example.com/gifs/loop.gif" }
    )
    c.screens[1].roles = [...c.screens[1].roles, "gif:party", "gif:nod"]
    c.screens[3].roles = [...c.screens[3].roles, { role: "gif:cat-jam", secs: 10 }, "gif:party"]
  }
  if (mockHas("full")) c.screens[2].roles = [...c.screens[2].roles, "gif:dance"]
  if (mockHas("trouble")) {
    c.homeassistant.entities!.push({ name: "old-lamp", entity: "light.old_lamp", label: "Old lamp" })
    c.screens[3].roles = [...c.screens[3].roles, "ha:old-lamp"]
  }
  return c
}

const newer = (["update", "updatefails", "updatesame", "noself"] as const).some((s) => mockHas(s))

const state = {
  config: startConfig(),
  secretValues: (empty
    ? {}
    : {
        "electricity.token": mockHas("trouble") ? "wrong" : "mock",
        "github.token": "mock",
        "homeassistant.token": "mock",
        "bambu.access_code": attention ? "mock" : "",
        "web.password": mockHas("nopassword") ? "" : "rackscreen",
        ...(mockHas("nokey") ? {} : { "gif_search.giphy_key": "mock", "gif_search.tenor_key": "mock" }),
      }) as Partial<Record<SecretPath, string>>,
  offline: mockHas("offline"),
  authenticated: !mockHas("login"),
  restartingUntil: 0,
  spotifyLoggedIn: !empty && !mockHas("trouble"),
  /** When the login link was made; it lasts 10 minutes. */
  spotifyLogin: -Infinity,
  bambuAccount: null as string | null,
  bambuPending: null as { account: string; kind: "code" | "tfa"; tries: number } | null,
  started: Math.floor(Date.now() / 1000) - (empty ? 120 : 3 * 86400 + 4 * 3600),
  monitorSince: Math.floor(Date.now() / 1000) - 3 * 86400,
  update: {
    current: "0.25.0",
    latest: mockHas("norelease") ? null : newer ? "v0.26.0" : "v0.25.0",
    newer,
    can_self_update: !mockHas("noself"),
    job: { state: "idle", log: [] },
  } as UpdateState,
  logs: [] as LogLine[],
}

const KEPT = "rackscreen-mock"
/** The page loads again after a restart of the service, and has to find what it left. */
function keep() {
  const { config, secretValues, started, update, authenticated } = state
  sessionStorage.setItem(KEPT, JSON.stringify({ config, secretValues, started, update, authenticated }))
}
{
  const kept = sessionStorage.getItem(KEPT)
  sessionStorage.removeItem(KEPT)
  if (kept) Object.assign(state, JSON.parse(kept))
}

// Seed some logs.
{
  const now = Date.now()
  for (let i = 240; i > 0; i--) state.logs.push(makeLog(now - i * 1500))
}

const secretSet = (p: string) => !!state.secretValues[p as SecretPath]
const loggedIn = () => state.authenticated || !secretSet("web.password")
const seconds = () => performance.now() / 1000
const roles = () => rolesFor(state.config, secretSet)

const rackNow = new Rack(state.config, seconds(), (role) => role === "sen")
const power = new MockPower(
  () => state.config.power,
  () => secretSet("web.password")
)
const isOffline = () => state.offline || power.isDark()
/** The rack at this moment. It stands still while the panels are stopped. */
function rack(): Rack {
  if (!stopped) rackNow.advance(seconds())
  return rackNow
}

function maskedConfig(): Config {
  let c = structuredClone(state.config)
  for (const p of SECRET_PATHS) c = setAt(c, p, null)
  return c
}
function secretsMap() {
  return Object.fromEntries(SECRET_PATHS.map((p) => [p, secretSet(p)]))
}
function fullConfig(): Config {
  let c = structuredClone(state.config)
  for (const p of SECRET_PATHS) c = setAt(c, p, state.secretValues[p] ?? "")
  return c
}
const configRev = () => hash(JSON.stringify(fullConfig())).toString(16).padStart(8, "0")
const configAnswer = () => ({ config: maskedConfig(), secrets: secretsMap(), rev: configRev() })

/** Like the driver, which opens the panels one by one: a pin that is in use cannot be opened again. */
function pinError(): string | null {
  const used = new Set<number>()
  for (const [i, s] of state.config.screens.entries()) {
    if (s.spi > 1) return `screen ${i + 1}: unsupported spi bus ${s.spi}`
    if (s.cs > 2) return `screen ${i + 1}: unsupported chip select ${s.cs}`
    for (const pin of [s.dc, s.rst]) {
      if (used.has(pin)) return `screen ${i + 1}: GPIO ${pin}: Pin ${pin} is already in use`
      used.add(pin)
    }
  }
  return null
}

function status(): Status {
  const now = Date.now()
  const r = rack()
  const wob = (k: number) => (Math.sin(now / 4000 + k) + 1) / 2
  const ups = power.ups()
  const starting = now < state.restartingUntil
  return {
    monitor: {
      state: pinError() ? "error" : stopped ? "stopped" : starting ? "starting" : "running",
      error: pinError(),
      since_unix: state.monitorSince,
    },
    age_ms: 0,
    config_rev: configRev(),
    night: { mode: r.night, active: r.night === "on" },
    utc_offset_secs: -60 * new Date().getTimezoneOffset(),
    screens: r.screens,
    play: r.playing,
    next_show_secs: r.nextShowSecs,
    gifs: mockGifRows().map(({ mb, ...g }) => ({ ...g, bytes: mb === null ? null : Math.round(mb * MIB) })),
    links: [
      { name: "Kubernetes", state: "ok", detail: "7 nodes, 38 pods" },
      { name: "Prometheus", state: "ok", detail: "38 ms per query" },
      ...(mockHas("trouble")
        ? [{ name: "Argo CD", state: "down" as const, detail: "no applications found" }]
        : []),
    ],
    stats: state.config.screens.map((_, i) => ({
      index: i,
      render_ms: +(2.4 + wob(i) * 1.2).toFixed(1),
      render_p95_ms: +(4.6 + wob(i + 1) * 1.4).toFixed(1),
      push_ms: +(20.2 + wob(i + 2) * 1.6).toFixed(1),
      fps: 60,
    })),
    tiles: empty
      ? []
      : [
          { key: "nodes", label: "Nodes ready", value: "7/7", unit: "", tone: "ok" },
          { key: "pods", label: "Pods running", value: "38", unit: "", tone: "ok" },
          { key: "alerts", label: "Alerts firing", value: "0", unit: "", tone: "ok" },
          {
            key: "cpu",
            label: "Cluster CPU",
            value: String(Math.round(38 + wob(0) * 8)),
            unit: "%",
            tone: "ok",
          },
          { key: "mem", label: "Cluster memory", value: "61", unit: "%", tone: "ok" },
          {
            key: "temp",
            label: "Hottest node",
            value: String(Math.round(56 + wob(2) * 4)),
            unit: "°C",
            tone: "ok",
          },
          {
            key: "ups",
            label: "UPS",
            value: String(Math.round(ups.charge_pct!)),
            unit: "%",
            tone: ups.on_battery ? "warn" : "ok",
          },
          { key: "weather", label: "Weather", value: "17", unit: "°C", tone: "muted" },
        ],
    host: {
      cpu_temp_c: +(52 + wob(3) * 3).toFixed(1),
      load1: +(0.3 + wob(4) * 0.4).toFixed(2),
      mem_used_mb: 312,
      mem_total_mb: 906,
    },
  }
}

const HOURS = {
  cpu: [31, 29, 28, 27, 27, 28, 30, 36, 44, 47, 45, 43, 46, 49, 52, 48, 45, 51, 58, 55, 49, 46, 44, 42],
  mem: [58, 58, 57, 57, 57, 58, 58, 59, 60, 61, 61, 61, 62, 62, 63, 62, 62, 63, 64, 64, 63, 62, 61, 61],
  temp: [51, 50, 50, 49, 49, 50, 51, 53, 55, 56, 56, 56, 57, 58, 60, 59, 57, 59, 62, 61, 59, 58, 58, 58],
  power: [54, 52, 52, 52, 52, 52, 54, 59, 64, 67, 65, 64, 66, 68, 70, 67, 65, 68, 73, 71, 67, 65, 64, 63],
}
function history(): History {
  const day = (hours: number[], k: number) =>
    Array.from({ length: 288 }, (_, i) => {
      // it was off for an hour
      if (empty || (i > 100 && i < 113)) return null
      const [a, b] = [hours[Math.floor(i / 12)], hours[Math.min(23, Math.floor(i / 12) + 1)]]
      return +(
        a +
        ((b - a) * (i % 12)) / 12 +
        Math.sin(i * 0.31 + k) * 0.7 +
        Math.sin(i * 1.13 + 2 * k) * 0.35
      ).toFixed(1)
    })
  return {
    step_secs: 300,
    end_unix: Math.ceil(Date.now() / 300_000) * 300,
    cpu: day(HOURS.cpu, 0),
    mem: day(HOURS.mem, 1),
    temp: day(HOURS.temp, 2),
    power: day(HOURS.power, 3),
  }
}

function validate(c: Config): string | null {
  if (!c.screens?.length) return "config needs at least one [[screens]] entry"
  const gifs = c.gifs ?? []
  for (const [i, g] of gifs.entries()) {
    if (!/^[a-z0-9-]+$/.test(g.name))
      return `gifs: '${g.name}' is not a valid name (lowercase letters, digits and -)`
    if (gifs.slice(0, i).some((o) => o.name === g.name)) return `gifs: '${g.name}' is listed twice`
    const u = g.url.trim()
    if (!/^https:\/\//.test(u) || !/(giphy\.com|tenor\.com|\.gif($|\?))/.test(u))
      return `gifs: '${g.name}': not a GIPHY, Tenor or .gif link (got ${u})`
  }
  const known = new Set(ROLES.map((r) => r[0]))
  for (const [i, s] of c.screens.entries()) {
    if (!s.roles.length) return `screen ${i + 1}: screen has no roles`
    const names = s.roles.map(entryRole)
    for (const r of names) {
      if (r.startsWith("gif:")) {
        if (!gifs.some((g) => `gif:${g.name}` === r))
          return `unknown GIF '${r}': add '${r.slice(4)}' under gifs:`
      } else if (r.startsWith("ha:")) {
        if (!(c.homeassistant.entities ?? []).some((e) => `ha:${e.name}` === r))
          return `unknown entity '${r}'`
      } else if (!known.has(r)) return `unknown screen role '${r}'`
    }
    if (![0, 90, 180, 270].includes(s.rotate))
      return `screen '${names[0]}': rotate must be 0, 90, 180 or 270 (got ${s.rotate})`
    if (s.cycle_secs < 3 || s.cycle_secs > 300)
      return `screen '${names[0]}': cycle_secs must be between 3 and 300 (got ${s.cycle_secs})`
    for (const e of s.roles) {
      const secs = entrySecs(e, s.cycle_secs)
      if (secs < 3 || secs > 300)
        return `screen ${i + 1}: ${entryRole(e)} secs must be between 3 and 300 (got ${secs})`
    }
  }
  if (!["g", "pg", "pg-13", "r"].includes(c.gif_search?.rating ?? "g"))
    return `gif_search.rating must be g, pg, pg-13 or r (got ${c.gif_search.rating})`
  if (c.electricity.enabled && !c.electricity.zone.trim())
    return "electricity.zone must be set when electricity is enabled"
  if ((c.location.lat === null) !== (c.location.lon === null))
    return "location needs both lat and lon, or neither"
  if ((c.weather.enabled || c.rain.enabled || c.iss.enabled) && c.location.lat === null)
    return "weather, rain and iss need location.lat and location.lon"
  for (const [n, s] of [
    ["weather", c.weather.poll_secs],
    ["rain", c.rain.poll_secs],
    ["github", c.github.poll_secs],
  ] as const)
    if (s < 60) return `${n}.poll_secs must be at least 60 (got ${s})`
  if (c.shows.every_mins < 2) return `shows.every_mins must be at least 2 (got ${c.shows.every_mins})`
  const tr = c.transitions ?? { style: "fade-black", direction: "", secs: 0.4, random: false }
  for (const [what, t] of [
    ["transitions", tr],
    ...(tr.shows ? [["transitions.shows", tr.shows] as const] : []),
  ] as const) {
    const info = STYLES.find((s) => s.id === t.style)
    if (!info)
      return `${what}.style: unknown transition '${t.style}' (known: ${STYLES.map((s) => s.id).join(", ")})`
    if (
      info.directions.length &&
      t.direction &&
      !info.directions.includes(t.direction as TransitionDirection)
    )
      return `${what}.direction: transition '${t.style}' takes direction ${info.directions.join(", ")} (got ${t.direction})`
    if (!(t.secs >= 0.15 && t.secs <= 2)) return `${what}.secs must be between 0.15 and 2 (got ${t.secs})`
  }
  if (c.shows.gap_mm < 0 || c.shows.gap_mm > 200)
    return `shows.gap_mm must be between 0 and 200 (got ${c.shows.gap_mm})`
  const url = c.jellyfin.url.trim()
  if (url && !/^https?:\/\//.test(url)) return `jellyfin.url must start with http:// or https:// (got ${url})`
  const ha = c.homeassistant.url.trim()
  if (ha && !/^https?:\/\//.test(ha))
    return `homeassistant.url must start with http:// or https:// (got ${ha})`
  if (!/^[A-Za-z0-9]*$/.test(c.spotify.client_id.trim()))
    return `spotify.client_id must be letters and digits only (got ${c.spotify.client_id})`
  if (!isIp(c.web.bind.trim())) return `web.bind must be an IP address (got ${c.web.bind})`
  if (!Number.isInteger(c.web.port) || c.web.port < 0 || c.web.port > 65535)
    return `config: web.port: invalid value: integer \`${c.web.port}\`, expected u16`
  if (c.web.port === 0) return "web.port must be 1..65535"
  return null
}

const ADDRESSES = ["0.0.0.0", "::", "127.0.0.1", "::1", "192.168.1.172", "192.168.1.173"]
const PI_ADDRESSES = () => [...ADDRESSES, ...(tailscaleIp() ? [tailscaleIp()!] : [])]
/** Like `check_bind`: only another port is tried; an address alone is taken on trust. */
function checkBind(old: Config, next: Config): string | null {
  const { bind, port } = next.web
  if (port === old.web.port) return null
  if (port === 3493) return `port ${port} is in use`
  const why = !PI_ADDRESSES().includes(bind.trim())
    ? "Cannot assign requested address (os error 99)"
    : port < 1024
      ? "Permission denied (os error 13)"
      : null
  return why && `cannot listen on ${bind}:${port}: ${why}`
}

/** What the displays were opened with; any other change applies at once. */
const hardware = (c: Config) =>
  JSON.stringify([
    c.screens.map((s) => [s.spi, s.cs, s.dc, s.rst, s.rotate, s.hflip, s.hz]),
    c.display.fps,
    c.display.spi_chunk,
  ])

const withoutPassword = (c: Config) => JSON.stringify({ ...c.web, password: null })

const passwordOf = (incoming: Config, clearSecrets: boolean) => {
  const next = getAt(incoming, "web.password")
  return typeof next === "string" ? next : clearSecrets ? "" : (state.secretValues["web.password"] ?? "")
}

/** What keeps a config from being saved: status and words, as `check` in config_api.rs. */
function refusal(incoming: Config, clearSecrets: boolean): [number, string] | null {
  const err = validate(incoming)
  if (err) return [400, err]
  const { mode } = state.config.power
  const open = passwordOf(incoming, clearSecrets) === ""
  if (incoming.power.mode === "armed" && open && (mode !== "armed" || secretSet("web.password")))
    return [403, "set a web password before arming the shutdown"]
  const bind = checkBind(state.config, incoming)
  return bind === null ? null : [400, bind]
}

/** What it takes for `next` to show. */
function applyOf(next: Config, clearSecrets: boolean): ApplyKind {
  const old = state.config
  const secrets = SECRET_PATHS.some((p) => {
    const v = getAt(next, p)
    return (
      (typeof v === "string" ? v : clearSecrets ? "" : null) !== null && v !== (state.secretValues[p] ?? "")
    )
  })
  const password = passwordOf(next, clearSecrets) !== (state.secretValues["web.password"] ?? "")
  if (withoutPassword(old) !== withoutPassword(next) || password) return "process"
  if (hardware(old) !== hardware(next)) return "monitor"
  let bare = structuredClone(next)
  for (const p of SECRET_PATHS) bare = setAt(bare, p, null)
  return same(bare, maskedConfig()) && !secrets ? "none" : "live"
}
const restartOf = (apply: ApplyKind) => (apply === "live" ? "none" : apply)

/** The service stops and starts: it forgets who was logged in, and what was only set for now. */
function restartService(ms = 4000, meanwhile?: () => void) {
  const lockedOut = !PI_ADDRESSES().includes(state.config.web.bind.trim())
  state.started = Math.floor(Date.now() / 1000) + Math.round(ms / 1000)
  setTimeout(() => {
    state.offline = true
    state.authenticated = false
    rack().night = "auto"
    meanwhile?.()
    keep()
  }, 300)
  if (!lockedOut) setTimeout(() => (state.offline = false), ms)
}

/** Check, store and apply. A secret of `null` is kept, or cleared when it came from YAML. */
function save(incoming: Config, clearSecrets: boolean) {
  const no = refusal(incoming, clearSecrets)
  if (no) return json(no[0], { error: no[1] })
  if (readonly)
    return json(500, { error: `write /etc/rackscreen/config.yaml: Permission denied; ${FIX_HINT}` })
  const apply = applyOf(incoming, clearSecrets)
  for (const p of SECRET_PATHS) {
    const v = getAt(incoming, p)
    if (typeof v === "string") state.secretValues[p] = v
    else if (clearSecrets) state.secretValues[p] = ""
  }
  let c = structuredClone(incoming)
  for (const p of SECRET_PATHS) c = setAt(c, p, null)
  state.config = c

  rack().apply(c)
  if (apply === "process") restartService()
  else if (apply === "monitor") {
    state.restartingUntil = Date.now() + 1500
    state.monitorSince = Math.floor(Date.now() / 1000) + 1
  }
  if (apply !== "none") pushLog("INFO", `config saved (${apply})`)
  return json(200, { ...configAnswer(), restart: restartOf(apply), apply })
}

/** `PATCH /api/config`: the paths of `set`, all or none, when `expect` holds. */
function patch({ set, expect = {} }: PatchBody) {
  const now = maskedConfig()
  const changed = Object.keys(expect).find((p) => !same(getAt(now, p), expect[p]))
  if (changed !== undefined)
    return json(409, { ...configAnswer(), error: `${changed} was changed somewhere else` })
  let c = structuredClone(state.config)
  for (const path of Object.keys(set).sort()) {
    const block = path.includes(".") ? getAt(c, path.slice(0, path.lastIndexOf("."))) : c
    if (block === null || typeof block !== "object") return json(400, { error: `unknown setting: ${path}` })
    const secret = SECRET_PATHS.some((s) => s === path || s.startsWith(`${path}.`))
    const text = typeof getAt(c, path) === "string" || /\.(label|attribute|unit)$/.test(path)
    if (set[path] === null && text && !secret)
      return json(400, { error: "config: invalid type: null, expected a string" })
    c = setAt(c, path, set[path])
  }
  return save(c, false)
}

// Fake GIF search: animated SVG previews as data URLs, nothing from the network.
const WORDS = [
  "happy",
  "dance",
  "party",
  "cat",
  "wow",
  "yes",
  "spin",
  "wave",
  "jump",
  "cheers",
  "hype",
  "chill",
]
function hash(s: string) {
  let h = 2166136261
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return h >>> 0
}
function fakePreview(seed: number, w: number, h: number) {
  const hue = seed % 360
  const hue2 = (hue + 60) % 360
  const r = Math.min(w, h) / 4
  const dur = 1.2 + (seed % 7) / 5
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 32%)"/><stop offset="1" stop-color="hsl(${hue2} 70% 18%)"/></linearGradient></defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<circle cx="${w / 2}" cy="${h / 2}" r="${r}" fill="hsl(${hue2} 90% 70%)" opacity=".9">
<animate attributeName="cy" values="${h / 2 - r / 2};${h / 2 + r / 2};${h / 2 - r / 2}" dur="${dur}s" repeatCount="indefinite"/>
<animate attributeName="r" values="${r};${r * 0.7};${r}" dur="${dur}s" repeatCount="indefinite"/></circle>
<rect x="${w / 2 - r * 1.6}" y="${h - r / 2 - 6}" width="${r * 3.2}" height="4" rx="2" fill="#000" opacity=".25"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
/** The pictures of the saved GIFs, which come from the internet with a real Pi. */
setGifPicture((url) => {
  const link = classifyLink(url)
  if (!link.ok || link.preview === null) return null
  return url.includes("broken") ? "/no-such.gif" : fakePreview(hash(link.preview), 200, 200)
})

function fakeGifs(provider: GifProvider, q: string, offset: number): GifPage {
  const total = 60
  const results: GifHit[] = []
  for (let i = offset; i < Math.min(offset + 25, total); i++) {
    const seed = hash(`${provider}:${q}:${i}`)
    const word = q || WORDS[seed % WORDS.length]
    const [w, h] = [
      [200, 113],
      [200, 200],
      [200, 150],
      [200, 267],
      [200, 112],
    ][seed % 5]
    const id = seed.toString(36) + i.toString(36)
    const slug =
      word
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "gif"
    results.push({
      id,
      title: `${word[0].toUpperCase()}${word.slice(1)} ${["GIF", "Reaction", "Loop", "Mood"][seed % 4]}`,
      url:
        provider === "giphy"
          ? `https://giphy.com/gifs/${id}`
          : `https://media.tenor.com/${id}AAAAC/${slug}.gif`,
      preview: fakePreview(seed, w, h),
      width: w,
      height: h,
      frames: provider === "giphy" ? 12 + (seed % 230) : null,
    })
  }
  return { results, next: offset + 25 < total ? String(offset + 25) : null }
}

// ---------------------------------------------------------------- system

const MIB = 1024 * 1024
const FRAME_BYTES = 240 * 240 * 2
const MAX_FRAMES = 150
/** When each GIF a screen shows started loading (it is ready ~4 s later). */
const gifSince = new Map<string, number>()
const sysStart = Date.now()

function usedGifNames() {
  return new Set(
    state.config.screens.flatMap((s) =>
      s.roles
        .map(entryRole)
        .filter((r) => r.startsWith("gif:"))
        .map((r) => r.slice(4))
    )
  )
}

function mockGifRows() {
  const now = Date.now()
  const used = usedGifNames()
  return (state.config.gifs ?? []).map((g) => {
    if (!used.has(g.name)) {
      gifSince.delete(g.name)
      return { name: g.name, used: false, state: "off" as const, frames: null, mb: null, error: null }
    }
    if (!gifSince.has(g.name)) gifSince.set(g.name, now)
    if (g.url.includes("tenor.com/view/nod")) {
      return {
        name: g.name,
        used: true,
        state: "error" as const,
        frames: null,
        mb: null,
        error: "HTTP 404 from media.tenor.com",
      }
    }
    if (now - gifSince.get(g.name)! < 4000) {
      return { name: g.name, used: true, state: "loading" as const, frames: null, mb: null, error: null }
    }
    const raw = 20 + (hash(g.url) % 200)
    const frames = raw <= MAX_FRAMES ? raw : Math.ceil(raw / Math.ceil(raw / MAX_FRAMES))
    return {
      name: g.name,
      used: true,
      state: "ready" as const,
      frames,
      mb: +((frames * FRAME_BYTES) / MIB).toFixed(1),
      error: null,
    }
  })
}

function mockMemory() {
  const t = (Date.now() - sysStart) / 1000
  const gifs = mockGifRows()
  const decoded = gifs.reduce((a, g) => a + (g.mb ?? 0), 0)
  const total = 906
  const rss = 46 + Math.sin(t / 30) * 2 + decoded
  const others = 248 + Math.sin(t / 47) * 6
  const available = Math.round(mockHas("full") ? 160 - decoded : total - others - rss)
  return { gifs, decoded, total, rss: +rss.toFixed(1), available }
}

function gifMemory() {
  const m = mockMemory()
  const maxMb = (MAX_FRAMES * FRAME_BYTES) / MIB
  const pending = m.gifs.filter((g) => g.state === "loading").length * maxMb
  const budget = Math.max(0, m.available + m.decoded - 150)
  const left = Math.max(0, budget - m.decoded - pending)
  return {
    memory: { total_mb: m.total, available_mb: m.available, process_rss_mb: m.rss },
    frame_bytes: FRAME_BYTES,
    max_frames: MAX_FRAMES,
    max_gif_mb: +maxMb.toFixed(1),
    reserve_mb: 150,
    gifs: m.gifs,
    decoded_mb: +m.decoded.toFixed(1),
    pending_mb: +pending.toFixed(1),
    budget_mb: +budget.toFixed(1),
    left_mb: +left.toFixed(1),
    fits_more: Math.floor(left / maxMb),
  }
}

function network() {
  const ip = tailscaleIp()
  return [
    ...(ip ? [{ iface: "tailscale0", ipv4: ip }] : []),
    { iface: "eth0", ipv4: "192.168.1.172" },
    { iface: "wlan0", ipv4: "192.168.1.173" },
  ].sort((a, b) => a.ipv4.localeCompare(b.ipv4))
}

/** On a Pi where nothing can be read, or on another machine. */
const NOTHING: SystemInfo = {
  model: null,
  os: null,
  kernel: null,
  arch: "aarch64",
  hostname: "rack",
  uptime_secs: null,
  cpu: { cores: null, usage_pct: null, temp_c: null, freq_mhz: null, load: null },
  memory: null,
  disk: null,
  process: { rss_mb: null, cpu_pct: null, threads: null, uptime_secs: 420 },
  throttled: null,
  network: [],
}

function system(): SystemInfo {
  if (mockHas("nosystem")) return NOTHING
  const t = (Date.now() - sysStart) / 1000
  const m = mockMemory()
  const wave = (p: number, k = 0) => (Math.sin(t / p + k) + 1) / 2
  const usage = 22 + wave(9) * 18 + Math.random() * 6
  const proc = 14 + wave(9, 0.4) * 9 + Math.random() * 3
  return {
    model: "Raspberry Pi 3 Model B Plus Rev 1.3",
    os: "Raspbian GNU/Linux 12 (bookworm)",
    kernel: "6.6.51+rpt-rpi-v7",
    arch: "arm",
    hostname: "raspberrypi",
    uptime_secs: Math.floor(12 * 86400 + 5 * 3600 + t),
    cpu: {
      cores: 4,
      usage_pct: +usage.toFixed(1),
      temp_c: +(51 + wave(23) * 6).toFixed(1),
      freq_mhz: usage > 30 ? 1400 : 600,
      load: [
        +(0.9 + wave(11) * 0.8).toFixed(2),
        +(1.1 + wave(40) * 0.3).toFixed(2),
        +(1.05 + wave(90) * 0.1).toFixed(2),
      ],
    },
    memory: {
      total_mb: m.total,
      available_mb: m.available,
      used_mb: m.total - m.available,
      swap_total_mb: 99,
      swap_used_mb: 12,
    },
    disk: { path: "/", total_gb: 29.1, used_gb: 6.4 },
    process: {
      rss_mb: m.rss,
      cpu_pct: +proc.toFixed(1),
      threads: 11,
      uptime_secs: Math.floor(Date.now() / 1000) - state.started,
    },
    throttled: mockHas("undervolt")
      ? {
          now: true,
          since_boot: true,
          flags: ["under_voltage", "throttled", "under_voltage_since_boot", "throttled_since_boot"],
          raw: 0x50005,
        }
      : { now: false, since_boot: false, flags: [], raw: 0 },
    network: network(),
  }
}

function pushLog(level: LogLine["level"], msg: string) {
  const l = { ...makeLog(), level, msg, target: "rackscreen_web::api" }
  state.logs.push(l)
  logSubscribers.forEach((fn) => fn(l))
}

function bambuState() {
  const a = state.bambuAccount
  return {
    mode: state.config.bambu.mode,
    logged_in: !!a,
    account: a,
    region: a ? "global" : null,
    expires_at: a ? Math.floor(Date.now() / 1000) + 89 * 86400 : null,
    status: a ? `Logged in as ${a}` : "Not logged in",
    pending: state.bambuPending?.kind ?? null,
  }
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

/** What `rackscreen update` prints. The service restarts under it, and settles the job when it is back. */
function runUpdate() {
  const { current, latest } = state.update
  const lines = [
    ".. Check the latest release",
    ...(state.update.newer
      ? [
          `ok   v${current} → ${latest}`,
          ".. Check platform",
          "ok   aarch64",
          ".. Check the release signature",
          "ok   signed",
          ".. Download rackscreen-aarch64",
          "   0 %",
          "   30 %",
          "   60 %",
          "   100 %",
          "ok   18.4 MB",
          ".. Verify the signature",
          ...(mockHas("updatefails")
            ? ["FAIL the download does not match its signature", "update failed"]
            : [
                "ok   sha256 matches",
                ".. Install to /usr/local/bin/rackscreen",
                "ok   installed",
                ".. Restart the service",
              ]),
        ]
      : [`skip already up to date (v${current})`]),
  ]
  const { job } = state.update
  job.state = "running"
  job.log = ["$ sudo -n /usr/local/bin/rackscreen update"]
  const every = 280
  lines.forEach((line, i) => setTimeout(() => job.log.push(line), every * (i + 1)))
  setTimeout(
    () => {
      if (mockHas("updatefails")) job.state = "failed"
      else if (!state.update.newer) job.state = "done"
      else {
        const same = mockHas("updatesame")
        const now = same ? current : latest!.replace(/^v/, "")
        restartService(3500, () => {
          job.log.push(
            same
              ? `the service restarted and still runs ${now}; the update did not finish`
              : `now running ${now}`
          )
          job.state = same ? "failed" : "done"
          state.update = { ...state.update, current: now, newer: same, job }
        })
      }
    },
    every * (lines.length + 1)
  )
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function handle(method: string, path: string, body: unknown, headers: Headers): Promise<Response> {
  const url = new URL(path, location.origin)
  const p = url.pathname.replace(/^\/api/, "")
  const b = (body ?? {}) as Record<string, unknown>
  if (method !== "GET" && headers.get("X-RackScreen") !== "1")
    return json(403, { error: "missing X-RackScreen header" })

  if (p === "/auth" && method === "GET")
    return json(200, {
      required: secretSet("web.password"),
      authenticated: loggedIn(),
    })
  if (p === "/auth/login") {
    if (b.password !== state.secretValues["web.password"]) return json(401, { error: "wrong password" })
    state.authenticated = true
    if (sessionStorage.getItem(KEPT)) keep()
    return json(200, { ok: true })
  }
  if (p === "/auth/logout") {
    state.authenticated = false
    return json(200, { ok: true })
  }
  if (!loggedIn()) return json(401, { error: "login required" })

  const tsr = tailscaleRoute(method, p, b, { password: secretSet("web.password"), web: state.config.web })
  if (tsr) return json(...tsr)
  const pwr = power.route(method, p, b)
  if (pwr) return json(...pwr)

  if (stopped && method === "POST" && p.startsWith("/control/") && p !== "/control/restart")
    return json(503, { error: "the monitor is not running" })

  const now = Date.now()
  switch (`${method} ${p}`) {
    case "GET /info":
      return json(200, {
        version: state.update.current,
        hostname: "raspberrypi",
        sim: false,
        started_unix: state.started,
        config_path: "/etc/rackscreen/config.yaml",
        config_writable: !readonly,
        fix_hint: readonly ? FIX_HINT : null,
        addresses: network().map(({ ipv4 }) => `http://${ipv4}:${state.config.web.port}`),
        screens: state.config.screens.length,
      })
    case "GET /status":
      return json(200, status())
    case "GET /system":
      return json(200, system())
    case "GET /gifs/memory":
      return json(200, gifMemory())
    case "GET /roles":
      return json(200, roles())
    case "GET /sources":
      return json(200, {
        sources: sourcesFor({
          config: state.config,
          roles: roles(),
          secret: (path) => state.secretValues[path] ?? "",
          spotify: state.spotifyLoggedIn,
          bambu: !!state.bambuAccount,
        }),
      })
    case "GET /history":
      return json(200, history())
    case "GET /shows":
      return json(200, SHOWS)
    case "GET /config":
      return json(200, configAnswer())
    case "PATCH /config":
      return patch(b as unknown as PatchBody)
    case "PUT /config":
      return save(b.config as Config, false)
    case "POST /config/validate": {
      let cfg = b.config as Config
      if (typeof b.yaml === "string") {
        try {
          cfg = { ...defaultConfig(), ...(parse(b.yaml) as Config) }
        } catch (e) {
          return json(200, { ok: false, error: `parse yaml: ${(e as Error).message}` })
        }
      }
      const yaml = typeof b.yaml === "string"
      const no = refusal(cfg, yaml)
      if (no) return json(200, { ok: false, error: no[1] })
      const apply = applyOf(cfg, yaml)
      return json(200, { ok: true, restart: restartOf(apply), apply, power: cfg.power })
    }
    case "GET /config/yaml":
      return json(200, {
        yaml: "# RackScreen configuration (written by rackscreen)\n" + stringify(fullConfig()),
      })
    case "PUT /config/yaml": {
      let parsed: Config
      try {
        parsed = { ...defaultConfig(), ...(parse(String(b.yaml)) as Config) }
      } catch (e) {
        return json(400, { error: `parse yaml: ${(e as Error).message}` })
      }
      return save(parsed, true)
    }
    case "POST /control/identify":
      rack().identify = seconds() + Number(b.secs ?? 5)
      return json(200, { ok: true })
    case "POST /control/pattern":
      rack().pattern = b.on ? seconds() + 600 : 0
      return json(200, { ok: true })
    case "POST /control/play": {
      const id = b.show === "random" ? rack().pick() : String(b.show)
      if (id !== "new-year" && !SHOWS.some((s) => s.id === id))
        return json(400, { error: `unknown show '${id}'` })
      rack().play(id)
      pushLog("INFO", `shows: playing ${id}`)
      return json(200, { ok: true })
    }
    case "POST /control/show": {
      const screen = b.screen as number | undefined
      const secs = Number(b.secs ?? 30)
      if (!roles().some((r) => r.name === b.role)) return json(400, { error: `unknown role '${b.role}'` })
      if (screen !== undefined && !state.config.screens[screen])
        return json(400, { error: "There is no such screen." })
      if (secs < 3 || secs > 300) return json(400, { error: "secs must be 3 to 300" })
      if (power.ups().on_battery)
        return json(409, { error: "The panels show the power outage until it is over." })
      const why = rack().covered
      if (why) return json(409, { error: why })
      rack().hold(String(b.role), screen, secs)
      return json(200, { ok: true })
    }
    case "POST /control/stop":
      rack().stop()
      return json(200, { ok: true })
    case "POST /control/transition-test": {
      const why = rack().covered
      if (why) return json(409, { error: why })
      rack().skip(b.screen as number | undefined)
      return json(200, { ok: true })
    }
    case "POST /control/night":
      rack().night = b.mode as NightMode
      return json(200, { ok: true, applied: true })
    case "POST /control/restart":
      stopped = false
      state.restartingUntil = now + 1500
      state.monitorSince = Math.floor(now / 1000) + 1
      pushLog("INFO", "monitor: restart requested from the web UI")
      return json(200, { ok: true })
    case "GET /logs": {
      const after = Number(url.searchParams.get("after") ?? 0)
      const limit = Math.min(2000, Math.max(1, Number(url.searchParams.get("limit") ?? 500)))
      // Like the service: the OLDEST `limit` lines after `after`; next = last seq sent.
      const lines = state.logs.filter((l) => l.seq > after).slice(0, limit)
      return json(200, { lines, next: lines.at(-1)?.seq ?? after })
    }
    case "GET /bambu":
      return json(200, bambuState())
    case "POST /bambu/login": {
      const account = String(b.account ?? "").trim()
      if (!account || !b.password) return json(400, { error: "enter the email and the password" })
      if (b.password === "wrong")
        return json(400, { error: "the login was refused: Incorrect account or password." })
      if (b.password === "blocked")
        return json(400, {
          error: "Bambu Lab blocked the login from here (it sometimes does); try again in a few minutes",
        })
      state.bambuPending = { account, kind: account.includes("2fa") ? "tfa" : "code", tries: 0 }
      return json(200, { needs: state.bambuPending.kind })
    }
    case "POST /bambu/code": {
      const pending = state.bambuPending
      const code = String(b.code ?? "").trim()
      if (!pending) return json(400, { error: "log in with the password first (it expires after 10 min)" })
      if (code === "000000") return json(400, { error: "that code expired; a new one is on its way" })
      if (code !== "123456") {
        if (++pending.tries < 5) return json(400, { error: "that code is not right" })
        state.bambuPending = null
        return json(400, { error: "too many wrong codes; log in with the password again" })
      }
      state.bambuAccount = pending.account
      state.bambuPending = null
      return json(200, bambuState())
    }
    case "POST /bambu/resend":
      if (state.bambuPending?.kind === "tfa")
        return json(400, { error: "this account uses an authenticator app; take the code from there" })
      return json(200, { ok: true })
    case "GET /bambu/printers":
      if (!state.bambuAccount) return json(400, { error: "log in to Bambu Lab first" })
      return json(200, {
        // "two@" is an account with two printers, "none@" one without
        printers: [
          { serial: "01P00A391800123", name: "Workshop P1S", model: "P1S", online: true },
          { serial: "03919C461900456", name: "A1 mini", model: "A1 mini", online: false },
        ].slice(0, { two: 2, none: 0 }[state.bambuAccount.split("@")[0]] ?? 1),
      })
    case "POST /bambu/logout":
      state.bambuAccount = null
      state.bambuPending = null
      return json(200, bambuState())
    case "GET /homeassistant/entity": {
      const id = url.searchParams.get("entity") ?? ""
      if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id))
        return json(400, {
          error: "That is not an entity ID. It looks like sensor.living_room_temperature.",
        })
      if (!state.config.homeassistant.url || !secretSet("homeassistant.token"))
        return json(400, { error: "Fill in the address and the access token first." })
      if (state.secretValues["homeassistant.token"] === "wrong")
        return json(502, { error: "Home Assistant refuses the access token." })
      const [name, value, unit] = STATES[id] ?? []
      if (name === undefined) return json(404, { error: `Home Assistant has no entity ${id}.` })
      const attribute = url.searchParams.get("attribute")
      return json(200, {
        name,
        state: attribute ? (attribute === "battery" ? "87" : "unknown") : value,
        unit: url.searchParams.get("unit") || (attribute ? null : unit),
      })
    }
    case "GET /spotify":
      return json(200, {
        enabled: state.config.spotify.enabled,
        client_id_set: !!state.config.spotify.client_id,
        logged_in: state.spotifyLoggedIn,
        status: state.spotifyLoggedIn ? "Logged in as Silke" : "Not logged in",
      })
    case "POST /spotify/login":
      if (!state.config.spotify.client_id) return json(400, { error: "set spotify.client_id first" })
      if (now - state.spotifyLogin > SPOTIFY_LOGIN_MS) state.spotifyLogin = now
      return json(200, {
        expires_in: Math.floor((SPOTIFY_LOGIN_MS - (now - state.spotifyLogin)) / 1000),
        url: `https://accounts.spotify.com/authorize?client_id=${state.config.spotify.client_id}&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A8888%2Fcallback&code_challenge_method=S256&code_challenge=mockchallenge&state=mockstate&scope=user-read-currently-playing%20user-read-playback-state`,
      })
    case "POST /spotify/callback": {
      const pasted = String(b.pasted ?? "").trim()
      const query = new URLSearchParams(pasted.split("?")[1] ?? "")
      const refuse = (error: string) => json(400, { error })
      if (now - state.spotifyLogin > SPOTIFY_LOGIN_MS)
        return refuse("start the login first (it expires after 10 min)")
      if (!pasted.startsWith("http://127.0.0.1:8888/callback"))
        return refuse("that is not the address from the browser")
      if (query.get("error")) return refuse(`Spotify said: ${query.get("error")}`)
      if (query.get("state") !== "mockstate")
        return refuse("the address belongs to another login attempt; log in again")
      if (!query.get("code")) return refuse("the address has no code")
      state.spotifyLogin = -Infinity
      state.spotifyLoggedIn = true
      return json(200, { ok: true, status: "Logged in as Silke" })
    }
    case "POST /spotify/logout":
      state.spotifyLoggedIn = false
      return json(200, { ok: true })
    case "GET /gifs/providers":
      return json(200, { giphy: secretSet("gif_search.giphy_key"), tenor: secretSet("gif_search.tenor_key") })
    case "GET /gifs/search":
    case "GET /gifs/trending": {
      const provider = url.searchParams.get("provider") as GifProvider
      if (provider !== "giphy" && provider !== "tenor")
        return json(400, { error: "provider must be giphy or tenor" })
      if (!secretSet(`gif_search.${provider}_key`))
        return json(400, {
          error: `No ${provider === "giphy" ? "GIPHY" : "Tenor"} API key: add one under Sources`,
        })
      const q = (url.searchParams.get("q") ?? "").trim()
      // a long search is slow, so its answer can come after that of the next one
      if (q === "slow") await sleep(1500)
      if (q === "limit") return json(502, { error: "GIPHY rate limit reached; try again in a minute" })
      if (q === "nothing") return json(200, { results: [], next: null })
      if (p === "/gifs/search" && (q.length < 1 || q.length > 100))
        return json(400, { error: "q must be 1 to 100 characters" })
      return json(
        200,
        fakeGifs(provider, p === "/gifs/search" ? q : "", Number(url.searchParams.get("offset") ?? 0))
      )
    }
    case "GET /gifs/trending-terms":
      return json(200, {
        terms: [
          "happy",
          "good morning",
          "dance",
          "cat",
          "thank you",
          "excited",
          "love",
          "party",
          "wow",
          "monday",
        ],
      })
    case "GET /update":
      return json(200, state.update)
    case "POST /update":
      if (state.update.job.state === "running") return json(400, { error: "an update is already running" })
      runUpdate()
      return json(200, { ok: true })
  }
  return json(404, { error: `no route ${method} ${p}` })
}

// --- fetch -----------------------------------------------------------------
const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const path = url.startsWith("http") ? new URL(url).pathname + new URL(url).search : url
  if (!path.startsWith("/api")) return realFetch(input, init)
  await sleep(path.startsWith("/api/status") ? 40 : 120 + Math.random() * 260)
  if (isOffline()) throw new TypeError("Failed to fetch")
  const method = (init?.method ?? "GET").toUpperCase()
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
  return handle(method, path, body, new Headers(init?.headers))
}

// --- live frames -------------------------------------------------------------
class MockLive implements LiveSocket {
  binaryType = "arraybuffer"
  onopen: ((ev: Event) => void) | null = null
  onclose: ((ev: CloseEvent) => void) | null = null
  onmessage: ((ev: MessageEvent) => void) | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  private canvas = new OffscreenCanvas(240, 240)
  private ctx = this.canvas.getContext("2d")!
  private busy = false

  constructor() {
    setTimeout(() => {
      if (isOffline()) {
        this.onclose?.(new CloseEvent("close"))
        return
      }
      this.onopen?.(new Event("open"))
      this.timer = setInterval(() => void this.tick(), 1000 / 8)
    }, 300)
  }
  send() {}
  close() {
    clearInterval(this.timer)
  }
  private async tick() {
    if (this.busy || (stopped && !isOffline())) return
    if (isOffline()) {
      this.close()
      this.onclose?.(new CloseEvent("close"))
      return
    }
    this.busy = true
    for (const [i, s] of rack().screens.entries()) {
      drawFrame(this.ctx, {
        screen: i,
        picture: pictureOf(s.hold?.role ?? s.role),
        t: seconds(),
        showing: s.showing,
        show: rack().playing?.id ?? "",
      })
      const blob = await this.canvas.convertToBlob({ type: "image/png" })
      const png = new Uint8Array(await blob.arrayBuffer())
      const msg = new Uint8Array(png.length + 1)
      msg[0] = i
      msg.set(png, 1)
      this.onmessage?.(new MessageEvent("message", { data: msg.buffer }))
    }
    this.busy = false
  }
}
setLiveFactory(() => new MockLive())

// --- log stream --------------------------------------------------------------
const logSubscribers = new Set<(l: LogLine) => void>()
setInterval(() => {
  const l = makeLog()
  state.logs.push(l)
  if (state.logs.length > 2000) state.logs.splice(0, state.logs.length - 2000)
  logSubscribers.forEach((fn) => fn(l))
}, 900)

class MockLogSource implements LogSource {
  onerror: ((ev: Event) => void) | null = null
  onopen: ((ev: Event) => void) | null = null
  private fns: ((ev: MessageEvent) => void)[] = []
  private sub = (l: LogLine) => {
    if (isOffline()) return
    this.fns.forEach((fn) => fn(new MessageEvent("log", { data: JSON.stringify(l) })))
  }
  constructor() {
    logSubscribers.add(this.sub)
    setTimeout(() => this.onopen?.(new Event("open")), 50)
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === "log") this.fns.push(fn)
  }
  close() {
    logSubscribers.delete(this.sub)
  }
}
setLogStreamFactory(() => new MockLogSource())

Object.assign(window, {
  __mock: {
    state,
    places: Object.values(places).map(({ page, anchor }) => ({ page, anchor })),
    offline: (v: boolean) => (state.offline = v),
    power: { mains: (on: boolean) => power.power(on), skip: (secs: number) => power.skip(secs) },
    login: (v: boolean) => (state.authenticated = !v),
  },
})
console.info("RackScreen mock API active")
