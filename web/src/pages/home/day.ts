// The arithmetic of the 24 hour charts.

import type { History } from "@/data/types"

export type Values = (number | null)[]
export type Run = { from: number; values: number[] }

/** The stretches with data. What is between them is a gap, and stays one. */
export function runsOf(values: Values): Run[] {
  const runs: Run[] = []
  values.forEach((v, i) => {
    if (v === null) return
    if (i > 0 && values[i - 1] !== null) runs[runs.length - 1].values.push(v)
    else runs.push({ from: i, values: [v] })
  })
  return runs
}

/** 0 and up to four round steps above it, the last one at or over `max`. */
export function ticksFor(max: number, limit = Infinity): number[] {
  const goal = Math.max(4, Math.min(max, limit))
  const size = 10 ** Math.floor(Math.log10(goal / 3))
  const step = [1, 2, 2.5, 5, 10, 20].map((n) => n * size).find((s) => Math.ceil(goal / s) <= 4)!
  return Array.from({ length: Math.ceil(goal / step) + 1 }, (_, i) => +(i * step).toPrecision(6))
}

export interface Shape {
  line: string
  area: string
}
/** Drawn in a box as wide as the steps between the points and 1 high; CSS stretches it. */
export function shapeOf(values: Values, top: number): Shape {
  const y = (v: number) => (1 - Math.min(1, v / top)).toFixed(4)
  let line = ""
  let area = ""
  for (const { from, values: run } of runsOf(values)) {
    const points = run.map((v, i) => `${from + i} ${y(v)}`)
    // a point on its own is a line of no length: its round ends make a dot
    line += `M${points.join("L")}${run.length === 1 ? "h0" : ""}`
    area += `M${from} 1L${points.join("L")}L${from + run.length - 1} 1Z`
  }
  return { line, area }
}

/** Unix seconds at which the step `i` of the day begins. */
export const timeAt = (h: Pick<History, "step_secs" | "end_unix">, count: number, i: number) =>
  h.end_unix - (count - i) * h.step_secs

const two = (n: number) => String(n).padStart(2, "0")
export const clockAt = (unix: number) => {
  const d = new Date(unix * 1000)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}
/** "14:35", or "Yesterday, 14:35". */
export function whenOf(unix: number, now: number): string {
  const day = (s: number) => new Date(s * 1000).toDateString()
  return day(unix) === day(now) ? clockAt(unix) : `Yesterday, ${clockAt(unix)}`
}

/** The steps at which a quarter of the day begins, by the clock on the wall, where a time under the line has room. */
export function hoursIn(h: Pick<History, "step_secs" | "end_unix">, count: number): number[] {
  const edge = count / 20
  return Array.from({ length: count }, (_, i) => i).filter((i) => {
    if (i < edge || i > count - edge) return false
    const d = new Date(timeAt(h, count, i) * 1000)
    return d.getHours() % 6 === 0 && d.getMinutes() * 60 < h.step_secs
  })
}

export type Unit = "%" | "°C" | "W"
/** Whole numbers with their unit; a rack that draws more than a kilowatt gets one decimal. */
export function say(value: number, unit: Unit): string {
  if (unit === "%") return `${Math.round(value)}%`
  if (unit === "W" && value >= 1000) return `${(value / 1000).toFixed(1)}\u00a0kW`
  return `${Math.round(value)}\u00a0${unit}`
}
/** "27 to 58%" */
export function rangeOf(values: Values, unit: Unit): string | null {
  const known = values.filter((v) => v !== null)
  if (known.length < 2) return null
  const [low, high] = [Math.min(...known), Math.max(...known)].map((v) => say(v, unit))
  if (low === high) return `Steady at ${low}`
  const unitOf = (s: string) => s.replace(/^-?[\d.]+/, "")
  return `${unitOf(low) === unitOf(high) ? low.replace(unitOf(low), "") : low} to ${high}`
}

/** The running step may have nothing yet; the ones just before it still say how things are. */
const FRESH = 3
export function latest(values: Values): number | null {
  for (let i = values.length - 1; i >= Math.max(0, values.length - FRESH); i--)
    if (values[i] !== null) return i
  return null
}
