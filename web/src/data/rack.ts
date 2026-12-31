// The screens as a page shows them: the loop of the config, with the local
// edits, and the last report in terms of that loop.

import { useMemo } from "react"

import { useConfig } from "./changes"
import { align, entriesOf, place, sinceOf, type Entry, type Place } from "./clock"
import { usePower, useRoles, useStatus } from "./queries"
import type { PowerStatus, ScreenStatus, Status } from "./types"

export interface RackScreen {
  /** 0-based, as in the config and the API. */
  index: number
  /** "Screen 1" */
  name: string
  entries: Entry[]
  /** Null until the first report. */
  status: ScreenStatus | null
}

/**
 * What the rack as a whole does. Only `on` has loops that run: in the others
 * something else is on the panels, or nothing.
 */
export type RackState = "loading" | "on" | "show" | "stopped" | "starting" | "asleep" | "outage" | "test"

export function rackState(status: Status | undefined, power?: PowerStatus): RackState {
  if (!status) return "loading"
  const { state } = status.monitor
  if (state === "stopped" || state === "error") return "stopped"
  if (state === "starting") return "starting"
  if (power?.view?.takeover) return "outage"
  if (status.night.active) return "asleep"
  const showing = status.screens[0]?.showing
  if (showing === "pattern" || showing === "identify") return "test"
  return status.play?.kind === "show" ? "show" : "on"
}

export function useRack(): { screens: RackScreen[]; state: RackState } {
  const { screens } = useConfig()
  const { data: status } = useStatus()
  const { data: roles } = useRoles()
  const { data: power } = usePower()
  return useMemo(
    () => ({
      state: rackState(status, power),
      screens: screens.map((cfg, index) => {
        const entries = entriesOf(cfg, roles)
        const report = status?.screens.find((s) => s.index === index)
        return { index, name: `Screen ${index + 1}`, entries, status: report ? align(report, entries) : null }
      }),
    }),
    [screens, status, roles, power]
  )
}

export interface Course extends Place {
  /**
   * When the current widget came up, on the page's clock (`useNow`), while its
   * time runs; null while it stands still: under a hold or a show, waiting.
   */
  since: number | null
}

/**
 * The place of a screen at `now`, the value of `useTick`, and how a marker goes
 * on from there by itself: `since === null ? elapsed : min(dwell, now - since)`.
 */
export function courseOf(status: ScreenStatus, now: number): Course {
  const ms = sinceOf(status.index, now)
  const p = place(status, ms)
  const held = status.showing === "show" || !!status.pinned || (status.hold?.left_secs ?? 0) > ms / 1000
  return { ...p, since: held || p.waiting || p.left === Infinity ? null : now - p.elapsed }
}
