// Where a source is on the page. A problem that was just fixed stays in its
// place while the source tries again, and says so when it works.

import type { SourceId, SourceStatus } from "@/data/types"

export type Phase = "problem" | "trying" | "done"

interface Memory {
  /** The source when it last had a problem. */
  was: SourceStatus
  /** When the problem went away; null while it is there. */
  left: number | null
  /** When it worked again. */
  done: number | null
}
export type Memories = Partial<Record<SourceId, Memory>>
/** When something was last changed to fix a source. */
export type Tries = Partial<Record<SourceId, number>>

/** The Pi may still report the old problem right after a change. */
const TRY_MS = 8000
const WAIT_MS = 30_000
export const DONE_MS = 2600

/** What to remember after a report. The same object when nothing is new. */
export function remember(old: Memories, sources: SourceStatus[], now: number): Memories {
  const next: Memories = {}
  for (const s of sources) {
    const m = old[s.id]
    if (s.state === "attention") next[s.id] = { was: s, left: null, done: null }
    else if (m && s.state === "waiting" && m.done === null) next[s.id] = { ...m, left: m.left ?? now }
    else if (m && s.state === "connected") {
      const late = m.left !== null && m.done === null && now - m.left > WAIT_MS
      if (!late) next[s.id] = { ...m, left: m.left ?? now, done: m.done ?? now }
    }
  }
  return next
}

/** A source that works is done trying: what goes wrong after that is new. */
export const stillTrying = (tries: Tries, sources: SourceStatus[]): Tries =>
  Object.fromEntries(
    Object.entries(tries).filter(([id]) => sources.find((s) => s.id === id)?.state !== "connected")
  )

/** Null: it has no place among the problems. */
export function phaseOf(
  source: SourceStatus,
  memory: Memory | undefined,
  tried: number | undefined,
  now: number
): Phase | null {
  if (source.state === "attention") return tried !== undefined && now - tried < TRY_MS ? "trying" : "problem"
  if (source.state === "off" || !memory || memory.left === null) return null
  if (memory.done !== null) return now - memory.done < DONE_MS ? "done" : null
  return now - memory.left < WAIT_MS ? "trying" : null
}
