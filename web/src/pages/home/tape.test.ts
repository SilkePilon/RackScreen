import { describe, expect, it } from "vitest"

import type { Entry } from "@/data/clock"
import type { ScreenStatus } from "@/data/types"
import { Names, spotOf, stripOf, type Piece } from "./tape"

const status = (over: Partial<ScreenStatus> = {}): ScreenStatus => ({
  index: 0,
  role: "cpu",
  title: "CPU",
  roles: ["cpu", "mem"],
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
]
const times = (pieces: Piece[]) => pieces.map((p) => [p.role, p.from, p.to])

describe("stripOf", () => {
  it("starts with what is on and repeats the loop", () => {
    const strip = stripOf(status(), loop, 1000, 100, 30)
    expect(strip.still).toBe(false)
    expect(times(strip.pieces)).toEqual([
      ["cpu", 94, 109],
      ["mem", 109, 119],
      ["cpu", 119, 134],
    ])
  })

  it("has a held widget first, and the rest of the loop after it", () => {
    const { pieces } = stripOf(status({ hold: { role: "rain", left_secs: 20 } }), loop, 2000, 100, 30)
    expect(times(pieces)).toEqual([
      ["rain", 100, 118],
      ["cpu", 118, 128],
      ["mem", 128, 138],
    ])
    expect(pieces.map((p) => p.held)).toEqual([true, false, false])
  })

  it("moves every loop back while a show runs", () => {
    const { pieces, still } = stripOf(status({ showing: "show" }), loop, 3000, 100, 30, 9)
    expect(still).toBe(false)
    expect(times(pieces).slice(0, 2)).toEqual([
      ["cpu", 109, 119],
      ["mem", 119, 129],
    ])
  })

  it("goes on to the next widget before the report of it comes in, but not for long", () => {
    const late = stripOf(status(), loop, 10_500, 100, 30)
    expect(late.still).toBe(false)
    expect(times(late.pieces)[0]).toEqual(["mem", 99.5, 109.5])
    expect(stripOf(status(), loop, 14_000, 100, 30).still).toBe(true)
  })

  it("stands still while a screen waits for its turn", () => {
    const strip = stripOf(status({ waiting: true, elapsed_secs: 15 }), loop, 400, 100, 30)
    expect(strip.still).toBe(true)
    expect(times(strip.pieces)[0]).toEqual(["mem", 100, 110])
  })

  it("has one piece without an end when there is nothing to change to", () => {
    const { pieces, still } = stripOf(status({ roles: ["cpu"], next: null }), loop.slice(0, 1), 0, 100, 30)
    expect(still).toBe(false)
    expect(pieces).toHaveLength(1)
    expect(pieces[0].endless).toBe(true)
  })
})

describe("Names", () => {
  const ids = (names: Names, roles: string[]) =>
    names
      .follow(roles.map((role, i) => ({ role, held: false, from: i, to: i + 1, endless: false })))
      .map((p) => p.id)

  it("keeps the names while the tape runs", () => {
    const names = new Names()
    expect(ids(names, ["a", "b", "a", "b"])).toEqual([1, 2, 3, 4])
    expect(ids(names, ["a", "b", "a", "b"])).toEqual([1, 2, 3, 4])
    expect(ids(names, ["b", "a", "b", "a"])).toEqual([2, 3, 4, 5])
  })

  it("keeps the names of what an edit leaves", () => {
    const names = new Names()
    ids(names, ["a", "b", "c", "a", "b", "c"])
    expect(ids(names, ["a", "c", "a", "c"])).toEqual([1, 3, 4, 6])
  })

  it("lets a held widget begin where it was first seen", () => {
    const names = new Names()
    const held = { role: "rain", held: true, endless: false, to: 130 }
    names.follow([{ ...held, from: 100 }])
    expect(names.follow([{ ...held, from: 104 }])[0]).toMatchObject({ id: 1, from: 100 })
  })
})

describe("spotOf", () => {
  const piece = { role: "cpu", held: false, from: 100, to: 110, endless: false }
  it("comes from the right, then shrinks at the edge", () => {
    expect(spotOf(piece, 95, 0, 10)).toEqual({ x: 50, width: 96, cut: 0 })
    expect(spotOf(piece, 104, 0, 10)).toEqual({ x: 0, width: 96, cut: 40 })
    expect(spotOf(piece, 120, 0, 10)).toEqual({ x: 0, width: 96, cut: 96 })
  })
  it("glides from where it was", () => {
    expect(spotOf(piece, 95, 1, 10).x).toBe(60)
  })
})
