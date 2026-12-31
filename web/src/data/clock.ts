// Where every screen is in its loop, at any moment. The Pi reports once a
// second; between two reports this runs on by itself.

import { useSyncExternalStore } from "react"
import { motionValue, type MotionValue } from "motion/react"

import { entryRole, entrySecs } from "./roles"
import type { RoleInfo, ScreenCfg, ScreenStatus, Status } from "./types"

/** One widget in a screen's loop. */
export interface Entry {
  role: string
  secs: number
  /** It cannot show right now, so the rack passes it. */
  skip?: boolean
}

export interface Place {
  /** The place in the loop; null while a widget that was taken out is still up. */
  entry: number | null
  /** Seconds the widget has been up, at most `dwell`. */
  elapsed: number
  dwell: number
  /** Its time is over; the screen waits for its turn to change. */
  waiting: boolean
  /** Seconds to go; Infinity when the screen has nothing to change to. */
  left: number
}

export interface Block {
  entry: number
  /** Seconds from now; the current widget started before it, so below 0. */
  from: number
  to: number
}

/** Seconds that a held widget still covers the loop. */
const covered = (s: ScreenStatus, sinceMs: number) => Math.max(0, (s.hold?.left_secs ?? 0) - sinceMs / 1000)

/**
 * Seconds the loop has run since the report. It stands still under a hold and a
 * show. Below 0 while the clock still glides up to a report.
 */
function ran(s: ScreenStatus, sinceMs: number) {
  if (s.showing === "show" || s.pinned) return 0
  return s.hold ? Math.max(0, sinceMs / 1000 - s.hold.left_secs) : sinceMs / 1000
}

export function place(s: ScreenStatus, sinceMs: number): Place {
  const { entry, dwell_secs: dwell } = s
  const elapsed = Math.min(dwell, Math.max(0, s.elapsed_secs + ran(s, sinceMs)))
  if (s.next === null) return { entry, elapsed, dwell, waiting: false, left: Infinity }
  return { entry, elapsed, dwell, waiting: s.waiting || elapsed >= dwell, left: dwell - elapsed }
}

/** The entry after `from`, without the ones that cannot show. */
function after(from: number, entries: Entry[]): number | null {
  for (let i = 1; i <= entries.length; i++) {
    const next = (from + i) % entries.length
    if (!entries[next].skip) return next
  }
  return null
}

/**
 * What a screen shows from now on, `ahead` seconds far. A hold pushes the loop
 * back by the time it has left; how long a show lasts is only known for the
 * whole rack (`Status.play`), so the caller adds that.
 */
export function upcoming(s: ScreenStatus, entries: Entry[], sinceMs: number, ahead: number): Block[] {
  const p = place(s, sinceMs)
  const shift = covered(s, sinceMs)
  const blocks: Block[] = []
  let to = shift + p.left
  if (p.entry !== null)
    blocks.push({ entry: p.entry, from: shift - p.elapsed, to: to === Infinity ? ahead : to })
  let entry = s.next !== null && s.next < entries.length ? s.next : after(p.entry ?? -1, entries)
  while (entry !== null && to < ahead) {
    const from = to
    to = from + Math.max(1, entries[entry].secs)
    blocks.push({ entry, from, to })
    entry = after(entry, entries)
  }
  return blocks
}

/** The loop of a screen, with the time of each widget and whether it can show. */
export function entriesOf(screen: ScreenCfg, roles: RoleInfo[] = []): Entry[] {
  return screen.roles.map((e) => {
    const role = entryRole(e)
    const secs = entrySecs(e, screen.cycle_secs)
    const skip = roles.find((r) => r.name === role)?.available === false
    return skip ? { role, secs, skip } : { role, secs }
  })
}

/**
 * The report in terms of `entries`. After an edit the Pi speaks of the old loop
 * for a moment: the current and the next widget are looked up in the new one,
 * nearest to where they were, the way the rack does it.
 */
export function align(s: ScreenStatus, entries: Entry[]): ScreenStatus {
  const find = (i: number | null) => {
    if (i === null || entries[i]?.role === s.roles[i]) return i
    let best: number | null = null
    entries.forEach((e, j) => {
      if (e.role === s.roles[i] && (best === null || Math.abs(j - i) < Math.abs(best - i))) best = j
    })
    return best
  }
  const moved = s.roles.length !== entries.length || s.roles.some((r, i) => r !== entries[i].role)
  const entry = moved ? find(s.entry) : s.entry
  const dwell_secs = entry === null ? s.dwell_secs : entries[entry].secs
  const coming = moved ? after(entry ?? -1, entries) : s.next
  return {
    ...s,
    entry,
    dwell_secs,
    waiting: s.waiting && s.elapsed_secs >= dwell_secs,
    next: coming === entry ? null : coming,
  }
}

// ---------------------------------------------------------------------------
// One steady clock per screen. A report that is a little off is noise from the
// network; one that is further off is followed, but gliding, not jumping.

/** Seconds that a report may be off before the clock goes to it. */
export const SLACK_SECS = 0.3
const GLIDE_MS = 500

export interface Track {
  status: ScreenStatus
  /** `performance.now()` for which the report was true. */
  at: number
  /** How many seconds this clock runs ahead of the report. */
  ahead: number
  /** Since when it glides to the report; null while it keeps its lead. */
  glides: number | null
}

/** The milliseconds since the report, by this clock: the `sinceMs` of `place`. */
export function since(track: Track, now: number): number {
  const t = track.glides === null ? 0 : Math.min(1, Math.max(0, (now - track.glides) / GLIDE_MS))
  const lead = track.ahead * (1 - t) ** 3
  return now - track.at + lead * 1000
}

export function follow(prev: Track | undefined, status: ScreenStatus, at: number, now: number): Track {
  const fresh = { status, at, ahead: 0, glides: null }
  if (!prev) return fresh
  const was = prev.status
  const covers = (s: ScreenStatus) => s.showing === "show" || s.hold !== null || !!s.pinned
  if (was.entry !== status.entry || was.role !== status.role || covers(was) || covers(status)) return fresh
  const ahead = place(was, since(prev, now)).elapsed - place(status, now - at).elapsed
  return { ...fresh, ahead, glides: Math.abs(ahead) > SLACK_SECS ? now : null }
}

const tracks = new Map<number, Track>()

/** Every status that arrives goes through here, with `performance.now()`. */
export function report(status: Status, now: number) {
  const at = now - (status.age_ms ?? 0)
  for (const s of status.screens) tracks.set(s.index, follow(tracks.get(s.index), s, at, now))
}

/** The `sinceMs` of a screen at `now` seconds, the value of `useNow` or `useTick`. */
export function sinceOf(screen: number, now: number): number {
  const track = tracks.get(screen)
  return track ? since(track, now * 1000) : 0
}

// ---------------------------------------------------------------------------

const seconds = () => performance.now() / 1000
const now = motionValue(seconds())
let markers = 0
let frame = 0

function step() {
  now.set(seconds())
  frame = requestAnimationFrame(step)
}
function runFrames() {
  if (markers++ === 0) step()
  return () => {
    if (--markers === 0) cancelAnimationFrame(frame)
  }
}
const never = () => 0

const TICK_MS = 200
let ticks = seconds()
let timer: ReturnType<typeof setInterval> | undefined
const texts = new Set<() => void>()

function tick() {
  ticks = seconds()
  texts.forEach((fn) => fn())
}
function runTicks(fn: () => void) {
  const user = () => fn()
  texts.add(user)
  if (texts.size === 1) {
    ticks = seconds()
    timer = setInterval(tick, TICK_MS)
  }
  return () => {
    texts.delete(user)
    if (texts.size === 0) clearInterval(timer)
  }
}
const lastTick = () => ticks

/** Seconds on the page's clock, every frame, without rendering: for markers. */
export function useNow(): MotionValue<number> {
  useSyncExternalStore(runFrames, never)
  return now
}

/** A value that follows the page's clock; what uses it renders when the value changes. */
export const useTicked = <T extends number | string | boolean | null>(read: (now: number) => T): T =>
  useSyncExternalStore(runTicks, () => read(ticks))

/** Seconds on the page's clock, five times a second: for text. */
export const useTick = (): number => useSyncExternalStore(runTicks, lastTick)
