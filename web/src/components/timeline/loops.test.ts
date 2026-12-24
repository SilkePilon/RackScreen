import { describe, expect, it } from "vitest"

import type { RoleEntry } from "@/data/types"
import { editOf, follow, insert, itemOf, move, setSecs, spotOf, without, type Loops } from "./loops"

const cfg = (...loops: RoleEntry[][]) => loops.map((roles) => ({ roles }))
const ids = (loops: Loops) => loops.map((l) => l.map((x) => x.id))
const entries = (loops: Loops) => loops.map((l) => l.map((x) => x.entry))

const START = cfg(["cpu", { role: "power-mix", secs: 30 }, "watts"], ["music", "pods"])
const start = () => follow([], START)

describe("ids", () => {
  it("are new and different for each place", () => {
    const all = ids(start()).flat()
    expect(new Set(all).size).toBe(5)
  })

  it("stay when nothing or only a time changes", () => {
    const a = start()
    expect(ids(follow(a, START))).toEqual(ids(a))
    const b = follow(a, cfg([{ role: "cpu", secs: 20 }, "power-mix", "watts"], ["music", "pods"]))
    expect(ids(b)).toEqual(ids(a))
    expect(b[0][0].entry).toEqual({ role: "cpu", secs: 20 })
  })

  it("go along with a widget that is moved elsewhere", () => {
    const a = start()
    const [[cpu, mix, watts], [music, pods]] = ids(a)
    const moved = follow(a, cfg(["watts", "cpu"], ["music", { role: "power-mix", secs: 30 }, "pods"]))
    expect(ids(moved)).toEqual([
      [watts, cpu],
      [music, mix, pods],
    ])
  })

  it("tell the same widget apart when it is in a loop twice", () => {
    const a = follow([], cfg(["cpu", "mem", { role: "cpu", secs: 30 }, "cpu"]))
    const [[one, mem, two, three]] = ids(a)
    expect(ids(follow(a, cfg(["mem", { role: "cpu", secs: 30 }, "cpu"])))).toEqual([[mem, two, three]])
    expect(ids(follow(a, cfg(["cpu", "mem", { role: "cpu", secs: 30 }])))).toEqual([[one, mem, two]])
  })

  it("give a widget that comes back after a removal a new one", () => {
    const a = start()
    const gone = follow(a, cfg(["cpu", "watts"], ["music", "pods"]))
    const back = follow(gone, START)
    expect(ids(back)[0][0]).toBe(ids(a)[0][0])
    expect(ids(back)[0][2]).toBe(ids(a)[0][2])
    expect(ids(a).flat()).not.toContain(ids(back)[0][1])
  })
})

describe("edits", () => {
  it("move a widget between two screens in one go, and keep how its time is written", () => {
    const a = start()
    const plain = move(a, a[0][0].id, { screen: 1, index: 1 })
    expect(editOf(a, plain)).toEqual({
      "screens.0.roles": [{ role: "power-mix", secs: 30 }, "watts"],
      "screens.1.roles": ["music", "cpu", "pods"],
    })
    const timed = move(a, a[0][1].id, { screen: 1, index: 2 })
    expect(entries(timed)[1]).toEqual(["music", "pods", { role: "power-mix", secs: 30 }])
  })

  it("only touch the screens that differ", () => {
    const a = start()
    expect(editOf(a, move(a, a[0][2].id, { screen: 0, index: 0 }))).toEqual({
      "screens.0.roles": ["watts", "cpu", { role: "power-mix", secs: 30 }],
    })
    expect(editOf(a, move(a, a[0][1].id, { screen: 0, index: 1 }))).toEqual({})
  })

  it("give a widget its own time, and take it away", () => {
    const a = start()
    const own = setSecs(a, a[1][1].id, 45)
    expect(editOf(a, own)).toEqual({ "screens.1.roles": ["music", { role: "pods", secs: 45 }] })
    expect(editOf(own, setSecs(own, a[1][1].id, null))).toEqual({ "screens.1.roles": ["music", "pods"] })
  })

  it("add after a widget and take one out", () => {
    const a = start()
    const more = insert(a, itemOf("moon"), { screen: 1, index: 1 })
    expect(editOf(a, more)).toEqual({ "screens.1.roles": ["music", "moon", "pods"] })
    expect(editOf(a, without(a, a[1][0].id))).toEqual({ "screens.1.roles": ["pods"] })
    expect(spotOf(more, a[1][1].id)).toEqual({ screen: 1, index: 2 })
    expect(spotOf(without(a, a[1][0].id), a[1][0].id)).toBeNull()
  })
})
