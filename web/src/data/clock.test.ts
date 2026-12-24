import { describe, expect, it } from "vitest"

import { align, entriesOf, follow, place, since, upcoming, type Entry, type Track } from "./clock"
import type { ScreenStatus } from "./types"

const status = (over: Partial<ScreenStatus> = {}): ScreenStatus => ({
  index: 0,
  role: "cpu",
  title: "CPU",
  roles: ["cpu", "mem", "pods"],
  cycle_secs: 15,
  cycle_progress: 0,
  showing: "role",
  entry: 0,
  elapsed_secs: 5,
  dwell_secs: 15,
  waiting: false,
  next: 1,
  hold: null,
  ...over,
})
const loop: Entry[] = [
  { role: "cpu", secs: 15 },
  { role: "mem", secs: 10 },
  { role: "pods", secs: 20 },
]

describe("place", () => {
  it("runs on after the report", () => {
    expect(place(status(), 2500)).toEqual({ entry: 0, elapsed: 7.5, dwell: 15, waiting: false, left: 7.5 })
  })

  it("rests at the end while the screen waits for its turn", () => {
    const end = { entry: 0, elapsed: 15, dwell: 15, waiting: true, left: 0 }
    expect(place(status(), 60_000)).toEqual(end)
    expect(place(status({ waiting: true, elapsed_secs: 17.2 }), 0)).toEqual(end)
  })

  it("stands still under a held widget, and goes on when that is over", () => {
    const held = status({ hold: { role: "weather", left_secs: 10 } })
    expect(place(held, 8000).elapsed).toBe(5)
    expect(place(held, 12_000).elapsed).toBe(7)
  })

  it("stands still during a show", () => {
    expect(place(status({ showing: "show" }), 9000).elapsed).toBe(5)
  })

  it("never ends on a screen with nothing to change to", () => {
    const p = place(status({ roles: ["cpu"], next: null, elapsed_secs: 4000 }), 0)
    expect(p).toMatchObject({ waiting: false, left: Infinity, elapsed: 15 })
  })

  it("has no entry while a widget that was taken out is still up", () => {
    expect(place(status({ entry: null }), 0).entry).toBeNull()
  })
})

describe("upcoming", () => {
  it("starts with the current widget and repeats the loop", () => {
    expect(upcoming(status(), loop, 0, 60)).toEqual([
      { entry: 0, from: -5, to: 10 },
      { entry: 1, from: 10, to: 20 },
      { entry: 2, from: 20, to: 40 },
      { entry: 0, from: 40, to: 55 },
      { entry: 1, from: 55, to: 65 },
    ])
  })

  it("passes the entries that cannot show", () => {
    const night = loop.map((e) => (e.role === "mem" ? { ...e, skip: true } : e))
    expect(upcoming(status({ next: 2 }), night, 0, 50).map((b) => b.entry)).toEqual([0, 2, 0, 2])
  })

  it("tells the two places of a widget that is in the loop twice apart", () => {
    const twice = [loop[0], loop[1], { role: "cpu", secs: 5 }]
    const s = status({ roles: ["cpu", "mem", "cpu"], entry: 2, elapsed_secs: 1, dwell_secs: 5, next: 0 })
    expect(upcoming(s, twice, 0, 20)).toEqual([
      { entry: 2, from: -1, to: 4 },
      { entry: 0, from: 4, to: 19 },
      { entry: 1, from: 19, to: 29 },
    ])
  })

  it("comes later under a held widget", () => {
    const held = status({ hold: { role: "weather", left_secs: 30 } })
    expect(upcoming(held, loop, 10_000, 45)).toEqual([
      { entry: 0, from: 15, to: 30 },
      { entry: 1, from: 30, to: 40 },
      { entry: 2, from: 40, to: 60 },
    ])
  })

  it("is one long block when nothing comes after it", () => {
    const s = status({ roles: ["cpu"], next: null })
    expect(upcoming(s, [loop[0]], 0, 120)).toEqual([{ entry: 0, from: -5, to: 120 }])
  })

  it("puts the next widget first when the current one was taken out", () => {
    const s = status({ entry: null, next: 1, elapsed_secs: 15, waiting: true })
    expect(upcoming(s, loop, 0, 5)).toEqual([{ entry: 1, from: 0, to: 10 }])
  })
})

describe("entriesOf", () => {
  it("gives every entry its time, and marks what cannot show", () => {
    const screen = { roles: ["cpu", { role: "sen", secs: 40 }], cycle_secs: 15 }
    const roles = [{ name: "sen", available: false }]
    expect(entriesOf(screen as never, roles as never)).toEqual([
      { role: "cpu", secs: 15 },
      { role: "sen", secs: 40, skip: true },
    ])
  })
})

describe("align", () => {
  it("leaves a report about the same loop alone", () => {
    expect(align(status(), loop)).toEqual(status())
  })

  it("finds the current widget back after a move", () => {
    const moved = [loop[1], loop[2], loop[0]]
    expect(align(status(), moved)).toMatchObject({ entry: 2, next: 0 })
  })

  it("takes the nearest of two, and the new time", () => {
    const s = status({ roles: ["cpu", "mem", "cpu"], entry: 2, next: 0 })
    const now = [
      { role: "cpu", secs: 15 },
      { role: "cpu", secs: 30 },
    ]
    expect(align(s, now)).toMatchObject({ entry: 1, dwell_secs: 30, next: 0 })
  })

  it("has no entry when the widget is gone, and nothing next when it is alone", () => {
    expect(align(status(), [loop[1], loop[2]])).toMatchObject({ entry: null, next: 0 })
    expect(align(status(), [loop[0]])).toMatchObject({ entry: 0, next: null })
  })
})

describe("the clock between reports", () => {
  const at = (track: Track, now: number) => place(track.status, since(track, now)).elapsed
  const first = follow(undefined, status(), 1000, 1000)

  it("keeps its own pace when a report is a little off", () => {
    const next = follow(first, status({ elapsed_secs: 5.8 }), 2000, 2000)
    expect(at(first, 2000)).toBeCloseTo(6)
    expect(at(next, 2000)).toBeCloseTo(6)
    expect(at(next, 5000)).toBeCloseTo(9)
  })

  it("does not add up small differences", () => {
    let track = first
    for (let i = 1; i <= 8; i++) {
      track = follow(track, status({ elapsed_secs: 5 + i * 0.95 }), 1000 + i * 1000, 1000 + i * 1000)
      expect(Math.abs(at(track, 1000 + i * 1000) - (5 + i * 0.95))).toBeLessThanOrEqual(0.3001)
    }
  })

  it("glides to a report that is more than 0.3 s off", () => {
    const next = follow(first, status({ elapsed_secs: 8 }), 2000, 2000)
    expect(at(next, 2000)).toBeCloseTo(6)
    const half = at(next, 2250)
    expect(half).toBeGreaterThan(7)
    expect(half).toBeLessThan(8.25)
    expect(at(next, 2500)).toBeCloseTo(8.5)
    expect(at(next, 4000)).toBeCloseTo(10)
  })

  it("goes to another widget at once", () => {
    const next = follow(first, status({ entry: 1, role: "mem", elapsed_secs: 0.4 }), 2000, 2000)
    expect(at(next, 2000)).toBeCloseTo(0.4)
  })

  it("counts the time the report was on its way", () => {
    expect(at(follow(undefined, status(), 700, 1000), 1000)).toBeCloseTo(5.3)
  })
})
