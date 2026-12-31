// "Now and next": what comes on a screen, as pieces on a tape that runs to the
// left. React names the pieces; between two renders `spotOf` moves them.

import { upcoming, type Entry } from "@/data/clock"
import type { ScreenStatus } from "@/data/types"

export interface Piece {
  role: string
  /** A widget held over the loop. */
  held: boolean
  /** On the page's clock, in seconds. */
  from: number
  to: number
  /** There is nothing to change to. */
  endless: boolean
}
export interface Strip {
  pieces: Piece[]
  /** When this was so, on the page's clock. */
  at: number
  /** Nothing moves: the screen waits for its turn, or for the Pi to answer. */
  still: boolean
}

/** A change is reported up to a second late, so the next widget is taken to be on already. */
const LATE_SECS = 1.5

function overrun({ elapsed_secs, dwell_secs, hold }: ScreenStatus, sinceMs: number): number {
  const ran = Math.max(0, sinceMs / 1000 - (hold?.left_secs ?? 0))
  const over = elapsed_secs + ran - dwell_secs
  return over > 0 && over < LATE_SECS ? over : 0
}

/**
 * The pieces from `at` on, `ahead` seconds far. `show` is how long a show still
 * covers the whole rack: every loop goes on after it.
 */
export function stripOf(
  status: ScreenStatus,
  entries: Entry[],
  sinceMs: number,
  at: number,
  ahead: number,
  show = 0
): Strip {
  const hold = status.hold ? Math.max(0, status.hold.left_secs - sinceMs / 1000) : 0
  if (status.pinned && hold === 0)
    return {
      pieces: [{ role: status.pinned, held: true, from: at, to: at + ahead, endless: true }],
      at,
      still: false,
    }
  const covered = show + hold
  const endless = status.next === null
  const over = endless || status.waiting ? 0 : overrun(status, sinceMs) * Number(show === 0)
  const loop = upcoming(status, entries, sinceMs, Math.max(1, ahead - show))
    .map((b, i): Piece => {
      const from = b.from + show
      return {
        role: entries[b.entry].role,
        held: false,
        from: at - over + (covered > 0 ? Math.max(covered, from) : from),
        to: at - over + b.to + show,
        endless: endless && i === 0,
      }
    })
    .filter((p) => p.endless || p.to > at + 0.05)
  const pieces =
    hold > 0
      ? [{ role: status.hold!.role, held: true, from: at + show, to: at + covered, endless: false }, ...loop]
      : loop
  // its own time is over, and only the others decide when it goes on
  const waits = covered === 0 && !endless && pieces.length > 0 && pieces[0].from >= at
  return { pieces, at, still: waits }
}

export interface Named extends Piece {
  /** The same piece has the same id for as long as it is on the tape. */
  id: number
}

/** Gives the pieces of a new strip the ids they had, so that each one goes on from where it is. */
export class Names {
  private last: Named[] = []
  private count = 0

  follow(pieces: Piece[]): Named[] {
    let from = 0
    const next = pieces.map((p) => {
      const at = this.last.findIndex((o, i) => i >= from && o.role === p.role && o.held === p.held)
      if (at < 0) return { ...p, id: ++this.count }
      from = at + 1
      const old = this.last[at]
      // it began when it was first seen, not at this report
      return { ...p, id: old.id, from: p.held ? Math.min(old.from, p.from) : p.from }
    })
    this.last = next
    return next
  }
}

export interface Spot {
  /** Pixels from the left edge, which is now. */
  x: number
  /** The width as if nothing of it was over, and how much of its right side is cut off. */
  width: number
  cut: number
}

export const GAP = 4

/** Where a piece is, `t` seconds on the page's clock. `lag` is what it is behind, while it glides to its place. */
export function spotOf(p: Piece, t: number, lag: number, pps: number): Spot {
  const x = Math.max(0, (p.from - t + lag) * pps)
  const width = Math.max(0, (p.to - p.from) * pps - GAP)
  if (p.endless) return { x, width, cut: 0 }
  const right = (p.to - t + lag) * pps - GAP
  return { x, width, cut: Math.min(width, Math.max(0, width - (right - x))) }
}
