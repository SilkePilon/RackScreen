// The log lines on the page: the ones the Pi still has, and the ones that come
// in. The stream can break and the service can start over, which numbers its
// lines from 1 again; the lines from before stay, and nothing is there twice.

import type { LogLevel, LogLine } from "@/data/types"

export const MAX_LINES = 10_000
export const PAGE = 2000

export interface Entry extends LogLine {
  /** Unique on the page, also over a restart. */
  id: number
  /** The first line after the service started again. */
  restarted?: boolean
}

export class Logbook {
  entries: Entry[] = []
  /** Lines that came in while the view stands still. */
  held = 0
  private waiting: Entry[] = []
  private paused = false
  private last = 0
  private ids = 0

  /** A line that the page has already: it came with the stream and with a page of old ones. */
  private known(l: LogLine) {
    return l.seq <= this.last
  }
  private entry(l: LogLine, restarted: boolean): Entry {
    this.last = l.seq
    return { ...l, id: ++this.ids, ...(restarted ? { restarted } : {}) }
  }

  /** What the Pi has kept, oldest first, asked after the stream was opened. */
  load(lines: LogLine[]) {
    // the numbers went back, or they have another time: another run of the service
    const [first] = lines
    const newest = this.newest()
    const same = first && [...this.waiting, ...this.entries].find((e) => !e.restarted && e.seq === first.seq)
    const again =
      newest !== undefined &&
      first !== undefined &&
      (lines.at(-1)!.seq < this.last || (same !== undefined && same.unix_ms !== first.unix_ms))
    if (again) this.last = 0
    this.add(lines.flatMap((l) => (this.known(l) ? [] : [this.entry(l, again && l === first)])))
  }

  /** One line of the stream. False: the service started over, so what it has must be asked again. */
  push(line: LogLine): boolean {
    const newest = this.newest()
    if (line.seq < this.last && newest && line.unix_ms > newest.unix_ms) return false
    if (!this.known(line)) this.add([this.entry(line, false)])
    return true
  }

  private newest(): Entry | undefined {
    return this.waiting.at(-1) ?? this.entries.at(-1)
  }
  private add(lines: Entry[]) {
    if (!lines.length) return
    if (this.paused) {
      this.waiting = [...this.waiting, ...lines].slice(-MAX_LINES)
      this.held = this.waiting.length
    } else this.entries = [...this.entries, ...lines].slice(-MAX_LINES)
  }

  pause(on: boolean) {
    this.paused = on
    if (on || !this.waiting.length) return
    const lines = this.waiting
    this.waiting = []
    this.held = 0
    this.add(lines)
  }

  clear() {
    this.entries = []
    this.waiting = []
    this.held = 0
  }
}

export type Least = "all" | "info" | "warn" | "error"
const RANK: Record<LogLevel, number> = { TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4 }
const FROM: Record<Least, number> = { all: 0, info: 2, warn: 3, error: 4 }

export function matching(entries: Entry[], least: Least, text: string): Entry[] {
  const q = text.trim().toLowerCase()
  const from = FROM[least]
  if (!q && !from) return entries
  return entries.filter(
    (l) =>
      RANK[l.level] >= from && (!q || l.msg.toLowerCase().includes(q) || l.target.toLowerCase().includes(q))
  )
}

/** `text` in parts, with every other one a match. */
export function partsOf(text: string, search: string): string[] {
  const q = search.trim()
  if (!q) return [text]
  return text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"))
}

const two = (n: number) => String(n).padStart(2, "0")
export function clock(ms: number): string {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}
export const lineText = (l: LogLine) =>
  `${new Date(l.unix_ms).toISOString()} ${l.level.padEnd(5)} ${l.target}: ${l.msg}`

/** Which rows of a long list to draw, with a few extra above and below. */
export function windowOf(total: number, top: number, height: number, row: number, extra = 12) {
  const from = Math.max(0, Math.floor(top / row) - extra)
  return { from, to: Math.min(total, Math.ceil((top + height) / row) + extra) }
}
