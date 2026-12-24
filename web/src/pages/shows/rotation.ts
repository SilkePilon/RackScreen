// Which shows play by themselves, when the next one comes, and what keeps a
// show from starting.

import type { Checked } from "@/components/Field/Field"
import type { RackState } from "@/data/rack"
import type { ShowsCfg, Status } from "@/data/types"
import { duration, numberIn } from "@/data/words"

/** The shows of the rotation, in the order of the list of all. Without a list it is every show; an empty one is none. */
export function rotationOf(all: string[], list: string[] | undefined): string[] {
  return list ? all.filter((id) => list.includes(id)) : all
}

/** The rotation with this show in or out; null when it would leave none. */
export function toggled(all: string[], list: string[] | undefined, id: string): string[] | null {
  const now = new Set(rotationOf(all, list))
  if (!now.delete(id)) now.add(id)
  return now.size ? all.filter((x) => now.has(x)) : null
}

export interface Rack {
  state: RackState
  /** The Pi does not answer. */
  lost: boolean
  screens: number
}

/** Why no show can start now, or null. A show that plays is not a reason here. */
export function whyNot({ state, lost, screens }: Rack): string | null {
  if (screens < 2) return "A show needs at least two screens."
  if (lost) return "RackScreen does not answer, so nothing can start."
  switch (state) {
    case "stopped":
      return "The panels are stopped. Start them to play a show."
    case "starting":
      return "The panels are starting. A show can play in a moment."
    case "asleep":
      return "The panels are asleep. Shows play again when they wake up."
    case "outage":
      return "The screens show the power outage until it is over."
    case "test":
      return "The test pattern is on. Turn it off to play a show."
    default:
      return null
  }
}

/** When the next show comes by itself. */
export function nextShow(
  { enabled, every_mins, list }: Pick<ShowsCfg, "enabled" | "every_mins" | "list">,
  rack: Rack,
  next: Status["next_show_secs"] | undefined
): string {
  if (!enabled) return "Off. A show only plays when you start one."
  if (rack.screens < 2) return "A show needs at least two screens."
  if (list?.length === 0) return "No show is in the rotation, so none comes."
  if (rack.lost) return "RackScreen does not answer."
  switch (rack.state) {
    case "loading":
      return "\u00a0"
    case "stopped":
      return "Not while the panels are stopped."
    case "starting":
      return "The panels are starting."
    case "asleep":
      return `Not at night. The first one comes ${every_mins} min after the screens wake up.`
    case "outage":
      return "Not during a power outage."
    case "show":
      return "One plays now."
    default:
      if (next === null || next === undefined) return "\u00a0"
      return next < 1 ? "The next one is about to start." : `The next one comes in ${duration(next)}.`
  }
}

export function readMinutes(text: string): Checked {
  const n = numberIn(text)
  return n !== null && Number.isInteger(n) && n >= 2 && n <= 1440
    ? { value: n }
    : { error: "Fill in whole minutes, from 2 to 1440." }
}

export function readGap(text: string): Checked {
  const n = numberIn(text)
  return n !== null && n >= 0 && n <= 200 ? { value: n } : { error: "Fill in millimetres, from 0 to 200." }
}

/** The screens (0-based) from left to right. An order that does not name each of them once is not used. */
export function orderOf(screens: number, order: number[] | null | undefined): number[] {
  const plain = Array.from({ length: screens }, (_, i) => i)
  return order?.length === screens && plain.every((i) => order.includes(i)) ? order : plain
}

/** For the config: null when they hang in the order of their numbers. */
export const storedOrder = (order: number[]): number[] | null =>
  order.every((s, i) => s === i) ? null : order

/** The order with one screen a place further, or the same at an end. */
export function shifted(order: number[], screen: number, by: -1 | 1): number[] {
  const from = order.indexOf(screen)
  const to = from + by
  if (from < 0 || to < 0 || to >= order.length) return order
  const next = [...order]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}
