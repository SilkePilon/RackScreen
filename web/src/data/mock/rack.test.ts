import { describe, expect, it } from "vitest"

import { entryRole } from "../roles"
import { defaultConfig } from "./config"
import { Rack } from "./rack"

const rack = () => new Rack(defaultConfig(), 0, (role) => role === "sen")

describe("the rack of the mock", () => {
  it("changes one screen at a time and passes what cannot show", () => {
    const r = rack()
    const seen = new Set<string>()
    for (let t = 0; t < 200; t += 0.5) {
      const before = r.screens.map((s) => s.entry)
      r.advance(t)
      const now = r.screens
      expect(now.filter((s, i) => s.entry !== before[i]).length).toBeLessThanOrEqual(1)
      now.forEach((s) => seen.add(s.role))
    }
    expect(seen).not.toContain("sen")
    expect(seen).toContain("gh-activity")
  })

  it("lets the others wait when all are ready at once", () => {
    const r = rack()
    r.skip()
    r.advance(0.15)
    expect(r.screens.filter((s) => s.waiting)).toHaveLength(3)
    r.advance(10)
    expect(r.screens.filter((s) => s.waiting)).toHaveLength(0)
  })

  it("holds a widget and goes on where the loop was", () => {
    const r = rack()
    r.hold("moon", 0, 30)
    r.advance(20)
    expect(r.screens[0]).toMatchObject({ role: "cpu", elapsed_secs: 7, hold: { role: "moon" } })
    r.advance(32)
    expect(r.screens[0].hold).toBeNull()
    expect(r.screens[0].elapsed_secs).toBeGreaterThan(8)
  })

  it("ends holds for a show, and names what plays", () => {
    const r = rack()
    r.hold("gif:party", undefined, 10)
    expect(r.playing).toMatchObject({ kind: "gif", title: "party" })
    r.play("freight")
    expect(r.playing).toMatchObject({ kind: "show", title: "Dusk freight" })
    expect(r.screens.every((s) => s.hold === null && s.showing === "show")).toBe(true)
    r.stop()
    r.advance(1)
    expect(r.playing).toBeNull()
  })

  it("keeps the widget that is up through an edit", () => {
    const r = rack()
    const c = defaultConfig()
    c.screens[0].roles.reverse()
    r.apply(c)
    expect(r.screens[0]).toMatchObject({ entry: 2, role: "cpu", elapsed_secs: 7 })
    c.screens[0].roles = c.screens[0].roles.filter((e) => entryRole(e) !== "cpu")
    r.apply(c)
    expect(r.screens[0]).toMatchObject({ entry: null, role: "cpu" })
    r.advance(2)
    expect(r.screens[0].entry).toBe(0)
  })
})
