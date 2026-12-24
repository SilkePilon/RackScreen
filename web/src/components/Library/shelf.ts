// What the library shows for a search, and in which order.

import type { Category, Widget } from "@/data/catalog"
import type { SourceStatus } from "@/data/types"

/** `now`: it goes on a screen at once, so it must have something to show. `loop`: it gets a place in a loop. */
export type Purpose = "now" | "loop"

export interface Item {
  widget: Widget
  /** The name of its source, or what kind of widget it is. */
  from: string
  /** Why it cannot be picked; its source is where that changes. Null when it can. */
  why: string | null
  /** Something to know about one that can be picked: it cannot show at this moment. */
  note: string | null
}

export function itemOf(widget: Widget, sources: SourceStatus[] | undefined, purpose: Purpose): Item {
  const source = sources?.find((s) => s.id === widget.source)
  const name = source?.name ?? ""
  const gif = widget.id.startsWith("gif:")
  const from = gif ? "GIF" : name
  if (widget.needs !== null) return { widget, from, why: `Set up ${name}`.trim(), note: null }
  const trouble = !gif && source?.state === "attention" ? `${name} has a problem` : null
  const rest = trouble ?? (widget.available ? null : (widget.reason ?? "Cannot show now"))
  return purpose === "now" ? { widget, from, why: rest, note: null } : { widget, from, why: null, note: rest }
}

const words = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean)

/** Better matches first: the start of the name, then a word in the name, then the rest. */
function rank({ widget, from }: Item, query: string[]): number {
  const name = widget.name.toLowerCase()
  const all = `${name} ${widget.id} ${widget.category} ${from} ${widget.about}`.toLowerCase()
  if (!query.every((w) => all.includes(w))) return -1
  if (name.startsWith(query[0] ?? "")) return 0
  return query.every((w) => name.includes(w)) ? 1 : 2
}

/** The widgets that can be picked, and those that need something first. */
export function shelf(
  items: Item[],
  query: string,
  category: Category | null
): { ready: Item[]; later: Item[] } {
  const wanted = words(query)
  const found = items
    .filter((i) => category === null || i.widget.category === category)
    .map((item) => ({ item, at: rank(item, wanted) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at)
    .map((x) => x.item)
  return { ready: found.filter((i) => i.why === null), later: found.filter((i) => i.why !== null) }
}

/** The tile an arrow key goes to, in a grid whose rows have these lengths; null when there is none. */
export function step(key: string, at: number, rows: number[]): number | null {
  const count = rows.reduce((a, b) => a + b, 0)
  let row = 0
  let start = 0
  while (row < rows.length - 1 && at >= start + rows[row]) start += rows[row++]
  const column = at - start
  switch (key) {
    case "ArrowRight":
      return at + 1 < count ? at + 1 : null
    case "ArrowLeft":
      return at > 0 ? at - 1 : null
    case "ArrowDown":
      return row + 1 < rows.length ? start + rows[row] + Math.min(column, rows[row + 1] - 1) : null
    case "ArrowUp":
      return row > 0 ? start - rows[row - 1] + Math.min(column, rows[row - 1] - 1) : null
    case "Home":
      return 0
    case "End":
      return count - 1
    default:
      return null
  }
}
