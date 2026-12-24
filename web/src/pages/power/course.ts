// How far an outage or a run is. The status of the Pi counts from its own
// start, which means nothing here, so the times come from its history.

import type { PowerLogEntry, PowerRunKind, PowerStatus, PowerTrigger } from "@/data/types"
import type { Course, Phase } from "./plan"

const KINDS: Record<string, PowerRunKind> = { Real: "real", Dry: "dry", AppStopTest: "app_stop_test" }
const BY: Record<string, PowerTrigger> = {
  RuntimeLeft: "runtime_left",
  OnBattery: "on_battery",
  Charge: "charge",
  Manual: "manual",
}
const STARTED = /^shutdown started: (\w+) \((\w+)\)$/

/** What a line about the start of a run says, or null for another line. */
export function startedBy(text: string): { by: PowerTrigger; kind: PowerRunKind } | null {
  const [, by, kind] = STARTED.exec(text) ?? []
  return BY[by] && KINDS[kind] ? { by: BY[by], kind: KINDS[kind] } : null
}

/** A run that has one of these after its start is over. */
const ends = (e: PowerLogEntry) => e.kind === "restore" || /^(cancelled|restore) ?/.test(e.text)
const signals = (e: PowerLogEntry) => e.kind === "fsd" || e.text === "dry run: would send FSD now"

export const CALM: Course = {
  phase: "calm",
  kind: null,
  out: false,
  now: null,
  started: null,
  signalled: null,
  by: null,
}

function phaseOf(status: PowerStatus): Phase {
  const { state, ups, view } = status
  switch (state.state) {
    case "stopping_apps":
      return "apps"
    case "waiting_volumes":
      return "volumes"
    case "fsd":
      return "signal"
    case "restoring":
      return "restoring"
    case "restore_failed":
      return "failed"
    default:
      // with the shutdown off the Pi calls an outage idle
      return ups?.on_battery ? "battery" : view?.stage === "power_back" ? "back" : "calm"
  }
}

/** `log` is the history, newest first; `unix` is the clock of the Pi. */
export function courseOf(status: PowerStatus | null, log: PowerLogEntry[], unix: number): Course {
  if (!status) return CALM
  const phase = phaseOf(status)
  if (phase === "calm") return CALM
  const { state } = status
  const out = status.ups?.on_battery === true
  const since = (e: PowerLogEntry) => Math.max(0, unix - e.unix)

  // an outage that is still going on is the last one, and has no end yet
  const lastEnd = log.findIndex((e) => e.kind === "outage_end")
  const lastCut = log.findIndex((e) => e.kind === "outage_start")
  const cut = lastCut >= 0 && (lastEnd < 0 || lastCut < lastEnd) ? log[lastCut] : null

  if ("kind" in state) {
    const { kind, trigger: by } = state
    // the history can be a moment behind: a start that is over is not this one
    const at = log.findIndex((e) => {
      const line = startedBy(e.text)
      return line?.by === by && line.kind === kind
    })
    const after = at < 0 ? [] : log.slice(0, at)
    const over = after.some((e) => ends(e) || (kind === "dry" && by !== "manual" && e.kind === "outage_end"))
    const start = at >= 0 && !over ? log[at] : null
    const signal = after.findLast(signals)
    const stale = !start || (phase !== "signal" && signal !== undefined)
    if (stale) {
      const now = out && cut ? since(cut) : null
      return { phase, kind, out, now, started: null, signalled: null, by }
    }
    /** An outage that ended after the signal went out is still where the line began. */
    const from =
      by === "manual" && !out ? null : (cut ?? log.slice(at).find((e) => e.kind === "outage_start"))
    const zero = from && from.unix <= start.unix ? from.unix : start.unix
    return {
      phase,
      kind,
      out,
      now: Math.max(0, unix - zero),
      started: start.unix - zero,
      signalled: signal && phase === "signal" ? signal.unix - zero : null,
      by,
    }
  }
  if (!out) return { ...CALM, phase }
  const next = status.view?.next
  const now = cut ? since(cut) : null
  return { ...CALM, phase, out, now, by: next?.[0] ?? null }
}

/** `on_battery` counts down from its limit, so it tells how long the outage lasts. */
export function withCountdown(course: Course, status: PowerStatus | null, limit: number): Course {
  const next = status?.view?.next
  if (!course.out || course.now !== null || next?.[0] !== "on_battery" || next[1] === 0) return course
  return { ...course, now: limit - next[1] }
}

/** Something happened that the history has a line about. */
export const stamp = (status: PowerStatus | null): string =>
  status ? `${status.state.state} ${status.ups?.on_battery ?? ""} ${status.restore_pending}` : ""
