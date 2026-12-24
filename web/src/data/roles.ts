import type { Config, RoleEntry } from "./types"

/** The role name of a place in a screen's loop. */
export const entryRole = (e: RoleEntry): string => (typeof e === "string" ? e : e.role)

/** Its seconds on screen: its own, else the screen's `cycle_secs`. */
export const entrySecs = (e: RoleEntry, cycleSecs: number): number =>
  (typeof e === "string" ? null : e.secs) ?? cycleSecs

/** The same with its own seconds, or without them (the screen's) for null. */
export const withSecs = (e: RoleEntry, secs: number | null): RoleEntry =>
  secs === null ? entryRole(e) : { role: entryRole(e), secs }

type Loops = Pick<Config, "screens">

/** The screens (0-based) with this widget in their loop. */
export const screensWith = ({ screens }: Loops, role: string): number[] =>
  screens.flatMap((s, i) => (s.roles.some((e) => entryRole(e) === role) ? [i] : []))

/** The screens with nothing else: a screen needs at least one widget. */
export const onlyOn = ({ screens }: Loops, role: string): number[] =>
  screens.flatMap((s, i) => (s.roles.every((e) => entryRole(e) === role) ? [i] : []))

/** The loops that name a widget, as a change: with its new name, at the same places and times. */
export const renamedIn = (config: Loops, from: string, to: string): Record<string, RoleEntry[]> =>
  Object.fromEntries(
    screensWith(config, from).map((i) => [
      `screens.${i}.roles`,
      config.screens[i].roles.map((e) =>
        entryRole(e) !== from ? e : typeof e === "string" ? to : withSecs(to, e.secs ?? null)
      ),
    ])
  )

/** The same loops without it. */
export const takenOut = (config: Loops, role: string): Record<string, RoleEntry[]> =>
  Object.fromEntries(
    screensWith(config, role).map((i) => [
      `screens.${i}.roles`,
      config.screens[i].roles.filter((e) => entryRole(e) !== role),
    ])
  )
