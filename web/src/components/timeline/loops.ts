// The loops as the timeline edits them. An entry in the config has no name of
// its own, and a widget can be in a loop twice, so every place gets an id that
// it keeps through moves, undo and changes from elsewhere.

import { entryRole, entrySecs, withSecs } from "@/data/roles"
import type { RoleEntry, ScreenCfg } from "@/data/types"

export interface Item {
  id: number
  /** As in the config: a plain name follows the time of its screen. */
  entry: RoleEntry
}
/** One list per screen. */
export type Loops = Item[][]

export interface Spot {
  screen: number
  index: number
}

let lastId = 0
export const itemOf = (entry: RoleEntry): Item => ({ id: ++lastId, entry })

const ownSecs = (e: RoleEntry) => (typeof e === "string" ? null : (e.secs ?? null))
const sameEntry = (a: RoleEntry, b: RoleEntry) => entryRole(a) === entryRole(b) && ownSecs(a) === ownSecs(b)

/**
 * The loops of the config, with the ids they had in `old`. What stands where it
 * stood is the same one, then what is nearest on its screen, then what came
 * from another screen.
 */
export function follow(old: Loops, screens: Pick<ScreenCfg, "roles">[]): Loops {
  const next: (Item | null)[][] = screens.map((s) => s.roles.map(() => null))
  const free = old.map((loop) => loop.map(() => true))

  const claim = (fits: (item: Item, entry: RoleEntry, from: Spot, to: Spot) => boolean) =>
    screens.forEach((s, screen) =>
      s.roles.forEach((entry, index) => {
        if (next[screen][index]) return
        let best: Spot | null = null
        old.forEach((loop, i) =>
          loop.forEach((item, j) => {
            if (!free[i][j] || !fits(item, entry, { screen: i, index: j }, { screen, index })) return
            if (!best || Math.abs(j - index) < Math.abs(best.index - index)) best = { screen: i, index: j }
          })
        )
        if (!best) return
        const { screen: i, index: j } = best as Spot
        free[i][j] = false
        next[screen][index] = { id: old[i][j].id, entry }
      })
    )
  const sameRole = (item: Item, entry: RoleEntry) => entryRole(item.entry) === entryRole(entry)
  claim((it, e, a, b) => a.screen === b.screen && a.index === b.index && sameEntry(it.entry, e))
  claim((it, e, a, b) => a.screen === b.screen && sameEntry(it.entry, e))
  claim((it, e, a, b) => a.screen === b.screen && sameRole(it, e))
  claim((it, e) => sameEntry(it.entry, e))
  claim(sameRole)
  return next.map((loop, screen) => loop.map((item, index) => item ?? itemOf(screens[screen].roles[index])))
}

export function spotOf(loops: Loops, id: number): Spot | null {
  for (const [screen, loop] of loops.entries()) {
    const index = loop.findIndex((x) => x.id === id)
    if (index >= 0) return { screen, index }
  }
  return null
}

export const secsOf = (item: Item, screen: Pick<ScreenCfg, "cycle_secs">) =>
  entrySecs(item.entry, screen.cycle_secs)

export const without = (loops: Loops, id: number): Loops =>
  loops.map((loop) => (loop.some((x) => x.id === id) ? loop.filter((x) => x.id !== id) : loop))

export const insert = (loops: Loops, item: Item, { screen, index }: Spot): Loops =>
  loops.map((loop, i) => (i === screen ? [...loop.slice(0, index), item, ...loop.slice(index)] : loop))

/** The widget at another place; `index` counts without the widget itself. Its entry stays as it is. */
export function move(loops: Loops, id: number, to: Spot): Loops {
  const from = spotOf(loops, id)
  return from ? insert(without(loops, id), loops[from.screen][from.index], to) : loops
}

/** Its own seconds, or null to follow its screen. */
export const setSecs = (loops: Loops, id: number, secs: number | null): Loops =>
  loops.map((loop) =>
    loop.some((x) => x.id === id)
      ? loop.map((x) => (x.id === id ? { ...x, entry: withSecs(x.entry, secs) } : x))
      : loop
  )

/** What to set in the config to get from one to the other: only the screens that differ. */
export function editOf(before: Loops, after: Loops): Record<string, RoleEntry[]> {
  const differs = (a: Item[], b: Item[]) =>
    a.length !== b.length || a.some((x, i) => !sameEntry(x.entry, b[i].entry))
  return Object.fromEntries(
    after.flatMap((loop, i) =>
      differs(before[i], loop) ? [[`screens.${i}.roles`, loop.map((x) => x.entry)]] : []
    )
  )
}
