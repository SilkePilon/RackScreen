// The outage plan as a line in time: when the shutdown starts and why, how long
// each step takes, and whether the battery carries it. The rules are those of
// crates/core/src/power (`Triggers::next`, `recommend`, `full_runtime`) and of
// power-final; this only draws them, the Pi decides.

import type { PowerCfg, PowerRunKind, PowerStatus, PowerTrigger } from "@/data/types"

/** The Pi's own power-off. No one has measured it. */
export const PI_OFF_SECS = 30
/** NUT waits this long for the machines to sign off, and a moment more, before the Pi's last step. */
const SIGNAL_SECS = 20
/** What the last step on the Pi keeps on top of its own power-off and the off-delay. */
const MARGIN_SECS = 20
const GUESS_STOP_SECS = 120
const GUESS_MACHINES_SECS = 90

export type TriggerId = Exclude<PowerTrigger, "manual">
export const TRIGGERS: TriggerId[] = ["runtime_left", "on_battery", "charge"]

/** Where the length of a step comes from: what it says about it differs. */
export type Basis =
  /** It happened just now. */
  | "took"
  /** By an earlier test or shutdown. */
  | "measured"
  /** Nobody knows, but it does not get longer than this. */
  | "limit"
  /** Reckoned. */
  | "estimate"
  /** A setting. */
  | "set"

export type StepId = "wait" | "apps" | "volumes" | "stop" | "machines" | "end" | "return"
export interface Step {
  id: StepId
  from: number
  to: number
  /** Null when it is not known how long it takes: the drawing has a length then, the text has none. */
  basis: Basis | null
}

export type Phase = "calm" | "battery" | "apps" | "volumes" | "signal" | "back" | "restoring" | "failed"
/** How far an outage or a run is, on the line of the plan. Null: not known. */
export interface Course {
  phase: Phase
  /** The kind of run, when one is going. */
  kind: PowerRunKind | null
  /** Whether the UPS runs on its battery. */
  out: boolean
  /** Seconds since the line began. */
  now: number | null
  /** When the shutdown started. */
  started: number | null
  /** When the signal to power off went out. */
  signalled: number | null
  by: PowerTrigger | null
}

export interface Plan {
  /** The time before the shutdown is not known, so the line only counts from its start. */
  relative: boolean
  /** When the battery is empty by the UPS's own estimate; null when it does not say, or on mains. */
  empty: number | null
  /** From when low battery powers the machines off without RackScreen; null when that is not known. */
  failsafe: number | null
  /** The triggers that are on. `at` is null when the UPS does not say enough to place it. */
  triggers: { id: TriggerId; at: number | null }[]
  start: { by: PowerTrigger | "failsafe"; at: number | null } | null
  steps: Step[]
  /** The UPS switches its output off. */
  off: number | null
  /** What a shutdown takes from its start, as far as known, and what the battery has left by then. */
  needs: number
  have: number | null
  /** Null when it cannot be told. */
  fits: boolean | null
  /** RackScreen does nothing: only low battery powers the machines off. */
  alone: boolean
  /** The failsafe comes while the apps are still stopping, if that takes its longest. */
  overtaken: boolean
  /** The battery does not carry the longest wait for the machines. */
  squeezed: boolean
  /** Where the drawing ends. */
  span: number
}

const RUNS: Phase[] = ["apps", "volumes", "signal"]
export const isRun = (phase: Phase) => RUNS.includes(phase)

/** When a trigger fires by what the UPS says at `gone` seconds on battery. */
function triggerAt(
  id: TriggerId,
  cfg: PowerCfg,
  status: PowerStatus | null,
  gone: number,
  known: boolean
): number | null {
  const ups = status?.ups
  const { triggers, takeover_delay_secs: delay } = cfg
  const at = (() => {
    switch (id) {
      case "on_battery":
        return known ? triggers.on_battery.secs : null
      case "runtime_left":
        return ups?.runtime_secs == null
          ? null
          : gone + Math.max(0, ups.runtime_secs - triggers.runtime_left.secs)
      case "charge": {
        const full = status?.recs?.full_runtime_secs
        if (ups?.charge_pct == null || full == null) return null
        return gone + (Math.max(0, ups.charge_pct - triggers.charge.pct) / 100) * full
      }
    }
  })()
  // a flicker shorter than this never starts anything
  return at === null ? null : Math.max(at, delay, gone)
}

/** From when NUT calls the battery low, by what nut-setup applied. */
function failsafeAt(status: PowerStatus | null, gone: number): number | null {
  const ups = status?.ups
  const set = status?.setup.nut_applied
  if (!ups || !set) return null
  if (ups.low_battery && ups.on_battery) return gone
  const { runtime_secs: runtime, charge_pct: charge } = ups
  if (runtime === null) return null
  const byRuntime = runtime - set.failsafe_runtime_secs
  const byCharge = charge ? runtime * (1 - set.failsafe_charge_pct / charge) : Infinity
  return gone + Math.max(0, Math.min(byRuntime, byCharge))
}

export function planOf(cfg: PowerCfg, status: PowerStatus | null, course?: Course): Plan {
  const live = course && course.phase !== "calm" ? course : null
  const run = live && isRun(live.phase) ? live : null
  /** Only what is on battery has an end that comes by itself. */
  const drains = !live || live.out || !run
  const gone = live?.out || run ? (live?.now ?? 0) : 0
  const known = !live?.out || live.now !== null
  const { ups, measured } = status ?? {}
  const offdelay = ups?.offdelay_secs ?? cfg.ups_offdelay_secs

  const empty = !drains || ups?.runtime_secs == null ? null : gone + ups.runtime_secs
  const failsafe = drains ? failsafeAt(status, gone) : null
  const triggers = drains
    ? TRIGGERS.filter((id) => cfg.triggers[id].enabled).map((id) => ({
        id,
        at: triggerAt(id, cfg, status, gone, known),
      }))
    : []

  const alone = !run && cfg.mode === "off"
  const first = triggers.reduce<(typeof triggers)[number] | null>(
    (best, t) => (t.at !== null && (best?.at == null || t.at < best.at) ? t : best),
    null
  )
  let start: Plan["start"] = null
  if (run) start = { by: run.by ?? "manual", at: run.started ?? run.now ?? 0 }
  else if (!alone && first && first.at !== null && (failsafe === null || first.at <= failsafe))
    start = { by: first.id, at: first.at }
  else if (failsafe !== null) start = { by: "failsafe", at: failsafe }
  else if (!alone && triggers.length) start = { by: triggers[0].id, at: null }

  const stops = measured?.app_stop_secs ?? null
  const dark = measured?.hosts_off_secs ?? null
  const rest = PI_OFF_SECS + offdelay
  const machinesNeed = (dark ?? GUESS_MACHINES_SECS) + SIGNAL_SECS + rest
  const needs =
    start?.by === "failsafe"
      ? machinesNeed
      : (status?.recs?.shutdown_needs_secs ?? (stops ?? GUESS_STOP_SECS) + machinesNeed)

  const facts = { empty, failsafe, triggers, start, needs, alone }
  if (start === null) {
    const last = Math.max(empty ?? 0, gone, ...triggers.map((t) => t.at ?? 0), 60)
    const none = { steps: [], off: null, have: null, fits: null, overtaken: false, squeezed: false }
    return { ...facts, ...none, relative: false, span: last * 1.03 }
  }

  const steps: Step[] = []
  const relative = start.at === null
  const [apps, volumes] = [cfg.app_stop_timeout_secs, cfg.volume_detach_timeout_secs]
  const longest = apps + volumes + (dark ?? cfg.final_wait_secs) + SIGNAL_SECS + rest
  // an unknown time gets a third of the drawing, and says that it is unknown
  const from = start.at ?? longest / 2
  if (from > 0)
    steps.push({
      id: "wait",
      from: 0,
      to: from,
      basis: relative ? null : run ? "took" : start.by === "on_battery" ? "set" : "estimate",
    })

  let signal = from
  let overtaken = false
  if (start.by !== "failsafe") {
    const planned = from + (stops ?? apps + volumes)
    const over = run?.phase === "signal"
    overtaken = !relative && !over && failsafe !== null && planned > failsafe
    signal = over ? (run.signalled ?? from) : overtaken ? Math.max(failsafe!, from) : planned
    // what runs now is not over yet, however long it was to take
    if (run && !over) signal = Math.max(signal, run.now ?? 0)
    if (over || stops !== null || signal !== planned)
      steps.push({
        id: "stop",
        from,
        to: signal,
        basis: over
          ? run.signalled === null
            ? null
            : "took"
          : stops !== null && !overtaken
            ? "measured"
            : "limit",
      })
    else
      steps.push(
        { id: "apps", from, to: from + apps, basis: "limit" },
        { id: "volumes", from: from + apps, to: signal, basis: "limit" }
      )
  }

  if (run?.kind === "app_stop_test") {
    // as long as the stop in the drawing; nobody measures it
    steps.push({ id: "return", from: signal, to: signal + (signal - from), basis: null })
    const none = { off: null, have: null, fits: null, overtaken: false, squeezed: false, relative: false }
    return { ...facts, ...none, steps, span: (2 * signal - from) * 1.03 }
  }

  // the last step stops waiting when the battery is down to what the Pi itself needs
  const reserve = empty === null || relative ? Infinity : empty - rest - MARGIN_SECS
  const waited = signal + SIGNAL_SECS + (dark ?? cfg.final_wait_secs)
  const squeezed = waited > reserve
  let gather = Math.max(Math.min(waited, reserve), signal + SIGNAL_SECS)
  // after a dry run nothing powers off, so nothing takes longer either
  if (run?.phase === "signal" && run.kind !== "dry") gather = Math.max(gather, run.now ?? 0)
  const off = gather + rest
  steps.push(
    { id: "machines", from: signal, to: gather, basis: dark === null || squeezed ? "limit" : "measured" },
    { id: "end", from: gather, to: off, basis: "estimate" }
  )

  const have = empty === null || relative ? null : Math.max(0, empty - from)
  const fits = have === null || run?.phase === "signal" ? null : have >= needs && off <= empty!

  const last = Math.max(off, gone, ...triggers.map((t) => t.at ?? 0).filter((at) => at < off * 4))
  const span = (empty !== null && !relative && empty < last * 1.6 ? Math.max(empty, last) : last) * 1.03
  return {
    ...facts,
    relative,
    empty: relative ? null : empty,
    failsafe: relative ? null : failsafe,
    steps,
    off,
    have,
    fits,
    overtaken,
    squeezed,
    span,
  }
}

/** The step that runs at a phase. */
export function stepAt(plan: Plan, phase: Phase): Step | null {
  const ids: Partial<Record<Phase, StepId[]>> = {
    battery: ["wait"],
    apps: ["apps", "stop"],
    volumes: ["volumes", "stop"],
    signal: ["machines"],
  }
  return plan.steps.find((s) => ids[phase]?.includes(s.id)) ?? null
}

// ------------------------------------------------------------ the triggers

export const LIMITS: Record<TriggerId, { min: number; max: number; step: number }> = {
  runtime_left: { min: 60, max: 3600, step: 30 },
  on_battery: { min: 30, max: 7200, step: 30 },
  charge: { min: 5, max: 95, step: 1 },
}
export const limitOf = (cfg: PowerCfg, id: TriggerId): number =>
  id === "charge" ? cfg.triggers.charge.pct : cfg.triggers[id].secs

export const withLimit = (cfg: PowerCfg, id: TriggerId, value: number): PowerCfg => ({
  ...cfg,
  triggers: { ...cfg.triggers, [id]: { ...cfg.triggers[id], [id === "charge" ? "pct" : "secs"]: value } },
})

/** Kept to what the Pi takes: the trigger on runtime is never below the failsafe. */
export function clampLimit(cfg: PowerCfg, id: TriggerId, value: number): number {
  const { min, max } = LIMITS[id]
  const low = id === "runtime_left" ? Math.max(min, cfg.failsafe.runtime_secs) : min
  return Math.min(max, Math.max(low, value))
}

/** The setting that makes a trigger fire at a moment of the line, in whole steps. */
export function limitAt(
  cfg: PowerCfg,
  status: PowerStatus | null,
  id: TriggerId,
  at: number,
  gone = 0
): number {
  const ups = status?.ups
  const { step } = LIMITS[id]
  const raw = (() => {
    switch (id) {
      case "on_battery":
        return at
      case "runtime_left":
        return (ups?.runtime_secs ?? 0) - (at - gone)
      case "charge":
        return (ups?.charge_pct ?? 0) - ((at - gone) / (status?.recs?.full_runtime_secs ?? 1)) * 100
    }
  })()
  return clampLimit(cfg, id, Math.round(raw / step) * step)
}

/** Whether a trigger holds at this moment, so that it starts the shutdown at once. */
export function holds(cfg: PowerCfg, status: PowerStatus, gone: number | null): TriggerId | null {
  const { ups } = status
  if (!ups?.on_battery) return null
  const { runtime_left, on_battery, charge } = cfg.triggers
  if (runtime_left.enabled && ups.runtime_secs !== null && ups.runtime_secs < runtime_left.secs)
    return "runtime_left"
  if (on_battery.enabled && gone !== null && gone >= on_battery.secs) return "on_battery"
  if (charge.enabled && ups.charge_pct !== null && ups.charge_pct < charge.pct) return "charge"
  return null
}

// --------------------------------------------------------------- the axis

const STEPS = [15, 30, 60, 120, 300, 600, 900, 1800, 3600]
/** Marks with round times, not more than fit. */
export function ticksOf(span: number, width: number): number[] {
  const most = Math.max(2, Math.floor(width / 84))
  const step = STEPS.find((s) => span / s <= most) ?? 7200
  return Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step)
}

export interface Label {
  id: string
  at: number
  width: number
}
/** Puts labels above their place in as few rows as they need, inside the edges. */
export function rowsOf(labels: Label[], width: number, gap = 8): Record<string, { x: number; row: number }> {
  const ends: number[] = []
  const placed: Record<string, { x: number; row: number }> = {}
  for (const { id, at, width: own } of [...labels].sort((a, b) => a.at - b.at)) {
    const x = Math.max(0, Math.min(at - own / 2, width - own))
    let row = ends.findIndex((end) => x >= end + gap)
    if (row < 0) row = ends.push(0) - 1
    ends[row] = x + own
    placed[id] = { x, row }
  }
  return placed
}
