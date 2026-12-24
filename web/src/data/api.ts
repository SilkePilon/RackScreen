import type {
  AuthState,
  ConfigResponse,
  GifMemory,
  GifPage,
  GifProvider,
  GifProviders,
  HaValue,
  History,
  Info,
  LogsPage,
  NightMode,
  PatchBody,
  PowerAction,
  PowerLogEntry,
  PowerSetup,
  PowerStatus,
  RoleInfo,
  SaveResponse,
  ShowInfo,
  SourceStatus,
  SpotifyState,
  BambuState,
  BambuPrinter,
  BambuRegion,
  Status,
  SystemInfo,
  TailscaleLoginResult,
  TailscaleServeResult,
  TailscaleSetupJob,
  TailscaleState,
  UpdateState,
} from "./types"

/** An answer from the API that is not 2xx; `status` 0 means unreachable. */
export class ApiError extends Error {
  status: number
  /** The whole answer; a 409 on the config carries the config as it is now. */
  data: unknown
  constructor(status: number, message: string, data: unknown = null) {
    super(message)
    this.status = status
    this.data = data
    this.name = "ApiError"
  }
  get unreachable() {
    return this.status === 0 || this.status === 502 || this.status === 503 || this.status === 504
  }
}

type Listener = () => void
const unauthorizedListeners = new Set<Listener>()
/** Called whenever any request answers 401 (the session expired). */
export function onUnauthorized(fn: Listener) {
  unauthorizedListeners.add(fn)
  return () => {
    unauthorizedListeners.delete(fn)
  }
}

/** A Pi that lost its power does not refuse a request, it just never answers. */
const STATUS_MS = 4000
/** One request that hangs must not hold up the changes after it. */
const CONFIG_MS = 30_000
/** Longer than the Pi itself waits for its power controller. */
const ACTION_MS = 15_000

function patience(method: string, path: string): number | null {
  if (path === "/status" || (method === "GET" && path.startsWith("/power"))) return STATUS_MS
  if (path.startsWith("/config")) return CONFIG_MS
  return path === "/power/action" ? ACTION_MS : null
}

/** How far the clock of the Pi is ahead of the one here. */
let ahead = 0
/** Seconds since 1970 by the clock of the Pi, for what it wrote down with a time. */
export const piNow = () => (Date.now() + ahead) / 1000
/** The same for a moment on the clock of the page, in seconds. */
export const piAt = (secs: number) => piNow() - (performance.now() / 1000 - secs)

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const limit = patience(method, path)
  const headers: Record<string, string> = { Accept: "application/json" }
  if (method !== "GET") headers["X-RackScreen"] = "1"
  if (body !== undefined) headers["Content-Type"] = "application/json"
  let res: Response
  let text: string
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: limit === null ? undefined : AbortSignal.timeout(limit),
    })
    const date = Date.parse(res.headers.get("Date") ?? "")
    // it says whole seconds
    if (!Number.isNaN(date)) ahead = date + 500 - Date.now()
    text = await res.text()
  } catch {
    throw new ApiError(0, "RackScreen does not answer. Check that the Pi is on and in the same network.")
  }
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/login") {
      unauthorizedListeners.forEach((fn) => fn())
    }
    const msg =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `${res.status} ${res.statusText || "error"}`
    throw new ApiError(res.status, msg, data)
  }
  return data as T
}

const get = <T>(path: string) => request<T>("GET", path)
const post = <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {})
const put = <T>(path: string, body: unknown) => request<T>("PUT", path, body)
const patch = <T>(path: string, body: unknown) => request<T>("PATCH", path, body)

export const api = {
  auth: () => get<AuthState>("/auth"),
  login: (password: string) => post<{ ok: true }>("/auth/login", { password }),
  logout: () => post<{ ok: true }>("/auth/logout"),

  info: () => get<Info>("/info"),
  status: () => get<Status>("/status"),
  roles: () => get<RoleInfo[]>("/roles"),
  shows: () => get<ShowInfo[]>("/shows"),
  sources: () => get<{ sources: SourceStatus[] }>("/sources").then((r) => r.sources),
  history: () => get<History>("/history"),
  system: () => get<SystemInfo>("/system"),
  gifMemory: () => get<GifMemory>("/gifs/memory"),

  config: () => get<ConfigResponse>("/config"),
  /** Only for data/changes.ts, which keeps the order and the cache right. */
  patchConfig: (body: PatchBody) => patch<SaveResponse>("/config", body),
  validateYaml: (yaml: string) => post<{ ok: boolean; error?: string }>("/config/validate", { yaml }),
  yaml: () => get<{ yaml: string }>("/config/yaml"),
  saveYaml: (yaml: string) => put<SaveResponse>("/config/yaml", { yaml }),

  identify: (secs = 5) => post<unknown>("/control/identify", { secs }),
  pattern: (on: boolean) => post<unknown>("/control/pattern", { on }),
  /** Hold a widget over the loop of one screen (0-based), or of all of them. */
  show: (role: string, screen: number | undefined, secs: number) =>
    post<unknown>("/control/show", { role, secs, ...(screen === undefined ? {} : { screen }) }),
  /** End every hold and the running show. */
  stop: () => post<unknown>("/control/stop"),
  play: (show: string) => post<unknown>("/control/play", { show }),
  transitionTest: (screen?: number) =>
    post<unknown>("/control/transition-test", screen === undefined ? {} : { screen }),
  night: (mode: NightMode) => post<unknown>("/control/night", { mode }),
  restart: () => post<unknown>("/control/restart"),

  logs: (after?: number, limit = 500) =>
    get<LogsPage>(`/logs?${after !== undefined ? `after=${after}&` : ""}limit=${limit}`),

  bambu: () => get<BambuState>("/bambu"),
  bambuLogin: (account: string, password: string, region: BambuRegion) =>
    post<BambuState | { needs: "code" | "tfa" }>("/bambu/login", { account, password, region }),
  bambuCode: (code: string) => post<BambuState>("/bambu/code", { code }),
  bambuResend: () => post<unknown>("/bambu/resend"),
  bambuPrinters: () => get<{ printers: BambuPrinter[] }>("/bambu/printers"),
  bambuLogout: () => post<BambuState>("/bambu/logout"),

  /** What an entity says now, asked with the saved address and token. */
  haEntity: (entity: string, attribute = "", unit = "") =>
    get<HaValue>(`/homeassistant/entity?${new URLSearchParams({ entity, attribute, unit })}`),

  spotify: () => get<SpotifyState>("/spotify"),
  spotifyLogin: () => post<{ url: string; expires_in: number }>("/spotify/login"),
  spotifyCallback: (pasted: string) => post<{ ok: boolean; status: string }>("/spotify/callback", { pasted }),
  spotifyLogout: () => post<unknown>("/spotify/logout"),

  gifProviders: () => get<GifProviders>("/gifs/providers"),
  gifSearch: (provider: GifProvider, q: string, offset?: string | null) =>
    get<GifPage>(`/gifs/search?${new URLSearchParams({ provider, q, ...(offset ? { offset } : {}) })}`),
  gifTrending: (provider: GifProvider, offset?: string | null) =>
    get<GifPage>(`/gifs/trending?${new URLSearchParams({ provider, ...(offset ? { offset } : {}) })}`),
  gifTrendingTerms: (provider: GifProvider) =>
    get<{ terms: string[] }>(`/gifs/trending-terms?provider=${provider}`),

  update: (force = false) => get<UpdateState>(force ? "/update?force=1" : "/update"),
  startUpdate: () => post<unknown>("/update"),

  tailscale: () => get<TailscaleState>("/tailscale"),
  tailscaleSetupJob: () => get<TailscaleSetupJob>("/tailscale/setup"),
  tailscaleSetup: () => post<unknown>("/tailscale/setup"),
  tailscaleLogin: (body: { hostname?: string; auth_key?: string; ssh?: boolean }) =>
    post<TailscaleLoginResult>("/tailscale/login", body),
  tailscaleUp: () => post<unknown>("/tailscale/up"),
  tailscaleDown: () => post<unknown>("/tailscale/down"),
  tailscaleLogout: () => post<unknown>("/tailscale/logout"),
  tailscaleSsh: (on: boolean) => post<unknown>("/tailscale/ssh", { on }),
  tailscaleServe: (on: boolean) => post<TailscaleServeResult>("/tailscale/serve", { on }),

  power: () => get<PowerStatus>("/power"),
  powerHistory: (limit = 300) => get<{ entries: PowerLogEntry[] }>(`/power/history?limit=${limit}`),
  powerSetup: () => get<PowerSetup>("/power/setup"),
  powerAction: (action: PowerAction, confirm = "") =>
    post<{ ok: true }>("/power/action", { action, confirm }),
  powerToken: (token: string) => post<{ ok: true }>("/power/token", { token }),
  nutSetup: () => post<{ ok: boolean; log: string[] }>("/power/nut-setup"),
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}
