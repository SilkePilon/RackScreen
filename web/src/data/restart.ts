import { useSyncExternalStore } from "react"

import { destination } from "./address"
import { api, ApiError } from "./api"
import { keys, queryClient } from "./query-client"
import type { Config, Info, SaveResponse } from "./types"

// A change of the password, port or address restarts the whole service. This
// waits for it to come back and loads the page again, at the new address if it moved.

export interface Restart {
  state:
    | "waiting"
    | "back"
    | "lost"
    /** The web page was switched off, so it does not come back. */
    | "off"
    /** It answers only on the Pi itself from now on. */
    | "pi"
    /** The address of this page does not lead to the new one. */
    | "leave"
  /** Where the page answers after the restart, when the address may have changed. */
  url: string | null
  /** The Pi forgets who was logged in. */
  login: boolean
}

let restart: Restart | null = null
const listeners = new Set<() => void>()
function set(next: Restart) {
  restart = next
  listeners.forEach((fn) => fn())
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const snapshot = () => restart

const EXPECTED = "rackscreen-restarted"
/** The service restarts, so the next page is the login. It can say why then. */
export const expectLogin = () => sessionStorage.setItem(EXPECTED, "1")
/** Whether the login is there because of a restart that was asked for in this tab. */
export const loginExpected = () => sessionStorage.getItem(EXPECTED) !== null
export const loggedIn = () => sessionStorage.removeItem(EXPECTED)

/** The restart that is going on, for the notice about it. */
export const useRestart = (): Restart | null => useSyncExternalStore(subscribe, snapshot)

/** Waits while the service restarts, so nothing is sent to a Pi that is away. */
export const serviceBack = () =>
  new Promise<void>((resolve) => {
    if (restart?.state !== "waiting") return resolve()
    const stop = subscribe(() => {
      if (restart?.state === "waiting") return
      stop()
      resolve()
    })
  })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** True once `url` answers at all; cross-origin answers are opaque but still count. */
async function reachable(url: string, sameOrigin: boolean): Promise<{ ok: boolean; started?: number }> {
  if (sameOrigin) {
    try {
      const i = await api.info()
      return { ok: true, started: i.started_unix }
    } catch (e) {
      // Any real answer (a 401 after a password change, say) means it is up.
      return { ok: e instanceof ApiError && !e.unreachable }
    }
  }
  try {
    await fetch(`${url}/api/info`, {
      mode: "no-cors",
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    })
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

/** The service counts as back once it was seen down, or its start time changed. */
async function waitFor(target: string, startedBefore: number | undefined): Promise<boolean> {
  const sameOrigin = target === location.origin
  const until = Date.now() + 90_000
  let sawDown = false
  while (Date.now() < until) {
    await sleep(1000)
    const r = await reachable(target, sameOrigin)
    if (!r.ok) sawDown = true
    else if (
      sawDown ||
      (r.started !== undefined && startedBefore !== undefined && r.started !== startedBefore)
    )
      return true
  }
  return false
}

/** `saved` waits for the changes that were made meanwhile. */
export async function followRestart(
  now: Pick<SaveResponse, "config" | "secrets">,
  before: Config,
  saved: () => Promise<void>
) {
  if (restart?.state === "waiting") return
  const { web } = now.config
  const login = now.secrets["web.password"] === true
  const moved = web.port !== before.web.port || web.bind !== before.web.bind || !web.enabled
  const info = queryClient.getQueryData<Info>(keys.info)
  const to = moved
    ? destination(web, location, info?.addresses)
    : { how: "go" as const, url: location.origin }
  if (to.how !== "go") return set({ state: to.how, url: to.url, login })
  const url = moved ? to.url : null
  set({ state: "waiting", url, login })
  if (!(await waitFor(to.url, info?.started_unix))) return set({ state: "lost", url, login })
  set({ state: "back", url, login })
  if (login) expectLogin()
  await saved()
  if (to.url === location.origin) location.reload()
  else location.href = `${to.url}${location.pathname}${location.search}${location.hash}`
}
