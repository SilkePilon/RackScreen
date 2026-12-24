import type { RoleEntry } from "./types"

/** The role name of a place in a screen's loop. */
export const entryRole = (e: RoleEntry): string => (typeof e === "string" ? e : e.role)

/** Its seconds on screen: its own, else the screen's `cycle_secs`. */
export const entrySecs = (e: RoleEntry, cycleSecs: number): number =>
  (typeof e === "string" ? null : e.secs) ?? cycleSecs

/** The same with its own seconds, or without them (the screen's) for null. */
export const withSecs = (e: RoleEntry, secs: number | null): RoleEntry =>
  secs === null ? entryRole(e) : { role: entryRole(e), secs }
