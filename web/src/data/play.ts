// Show something on the rack now: a widget over the loop, a pixel show, a GIF.

import { api } from "./api"
import { pictureOf, widgets } from "./catalog"
import { failure, notice, useConfig } from "./changes"
import { sinceOf, useTicked } from "./clock"
import { keys, queryClient } from "./query-client"
import { useRoles, useShows, useStatus } from "./queries"
import { showArt } from "./show-art"
import type { NightMode, PlayKind, PlayStatus, RoleInfo, ShowInfo, Status } from "./types"

const GIF_SECS = 10
/** The rack reports once a second; asking a little after a request shows its effect sooner. */
const SOON_MS = 400

const roleTitle = (role: string) => {
  const info = queryClient.getQueryData<RoleInfo[]>(keys.roles)?.find((r) => r.name === role)
  return info ? widgets([info])[0].name : role.replace(/^(gif|ha):/, "")
}
const showTitle = (id: string) =>
  queryClient.getQueryData<ShowInfo[]>(keys.shows)?.find((s) => s.id === id)?.title ??
  (id === "new-year" ? "The last minute of the year" : id)

/** The promise rejects when it fails; nobody has to listen, the tray says so too. */
function ask(request: () => Promise<unknown>, done?: string): Promise<void> {
  const answer = request().then(
    () => {
      if (done) notice(done)
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: keys.status }), SOON_MS)
    },
    (e: unknown) => {
      failure(e instanceof Error ? e.message : String(e), () => void ask(request, done))
      throw e
    }
  )
  answer.catch(() => {})
  return answer
}

/** Hold a widget over the loop of one screen (0-based), or of all without `screen`. */
export function showWidget(role: string, screen?: number, secs = 30): Promise<void> {
  const where = screen === undefined ? "every screen" : `Screen ${screen + 1}`
  return ask(() => api.show(role, screen, secs), `${roleTitle(role)} is on ${where} for ${secs} s`)
}
export const playShow = (id: string): Promise<void> => ask(() => api.play(id), `${showTitle(id)} starts`)
/** One of the rotation, whichever the rack picks. */
export const playRandom = (): Promise<void> => ask(() => api.play("random"), "A random show starts")
/** A saved GIF on every screen. */
export const playGif = (name: string): Promise<void> =>
  ask(() => api.show(`gif:${name}`, undefined, GIF_SECS))
/** End the running show and every held widget. */
export const stop = (): Promise<void> => ask(api.stop)

/** Every screen goes to its next widget now, so the transition can be seen. */
export const tryTransition = (): Promise<void> => ask(() => api.transitionTest())

const NIGHT = {
  auto: "The screens follow the schedule again",
  on: "The screens go to sleep",
  off: "The screens stay awake",
} satisfies Record<NightMode, string>
/** Asleep or awake now, whatever the schedule says. It is not in the config, so there is no undo. */
export const setNight = (mode: NightMode): Promise<void> => ask(() => api.night(mode), NIGHT[mode])

/** The number of each screen on it, for 5 s. */
export const showNumbers = (): Promise<void> => ask(() => api.identify(), "Each screen shows its number")
/** An arrow and a color bar on every screen, until it is stopped or 10 minutes are over. */
export const testPattern = (on: boolean): Promise<void> => ask(() => api.pattern(on))

/** Get stopped panels going again. */
export const startPanels = (): Promise<void> => ask(api.restart, "The panels are starting")
/** The same for panels that run: they are dark for a moment, and every source connects again. */
export const restartPanels = (): Promise<void> => ask(api.restart, "The panels restart")

/** Why nothing can be put on the rack now, or null. The Pi refuses it too, some of it without a word. */
export function inTheWay(status: Status | undefined, outage = false): string | null {
  if (!status) return null
  const { state } = status.monitor
  if (state === "stopped" || state === "error") return "The panels are stopped."
  if (state === "starting") return "The panels are starting."
  if (outage) return "The screens show the power outage until it is over."
  if (status.night.active) return "The panels are asleep."
  switch (status.screens[0]?.showing) {
    case "show":
      return "A show is playing."
    case "pattern":
    case "identify":
      return "The test pattern is on."
    default:
      return null
  }
}

/** What is on now, with the seconds it had left at the report. */
export function playing(status: Status): (PlayStatus & { screen: number | null }) | null {
  if (status.play) return { ...status.play, screen: null }
  const held = status.screens
    .filter((s) => s.hold !== null)
    .sort((a, b) => b.hold!.left_secs - a.hold!.left_secs)[0]
  if (!held?.hold) return null
  const { role, left_secs } = held.hold
  return {
    id: role,
    title: role,
    kind: role.startsWith("gif:") ? "gif" : "widget",
    left_secs,
    screen: held.index,
  }
}

export interface Playing {
  kind: PlayKind
  id: string
  title: string
  /** Whole seconds left. */
  left: number
  /** A show's is its moving wide strip; a widget's is round. */
  picture: string
}

/** The show or held widget that runs now, counting down; null when there is none. */
export function usePlaying(): Playing | null {
  const { data: status } = useStatus()
  const { data: roles } = useRoles()
  const { data: shows } = useShows()
  const { gifs } = useConfig()
  const on = status ? playing(status) : null
  const left = useTicked((now) =>
    on ? Math.max(0, Math.ceil(on.left_secs - sinceOf(on.screen ?? 0, now) / 1000)) : 0
  )
  if (!on || left === 0) return null
  if (on.kind === "show") {
    const title = shows?.find((s) => s.id === on.id)?.title ?? on.title
    return { kind: on.kind, id: on.id, title, left, picture: showArt(on.id) }
  }
  const role = roles?.find((r) => r.name === on.id)
  const name = role ? widgets([role])[0].name : on.id.replace(/^(gif|ha):/, "")
  const title = on.screen === null ? name : `${name} on Screen ${on.screen + 1}`
  return { kind: on.kind, id: on.id, title, left, picture: pictureOf(on.id, gifs) }
}
