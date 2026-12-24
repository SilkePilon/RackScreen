import { describe, expect, it } from "vitest"

import type { Widget } from "@/data/catalog"
import type { SourceStatus } from "@/data/types"
import { itemOf, shelf, step } from "./shelf"

const widget = (over: Partial<Widget>): Widget => ({
  id: "cpu",
  name: "CPU",
  about: "Cluster CPU use",
  category: "Cluster",
  source: "kubernetes",
  color: "#fff",
  available: true,
  reason: null,
  needs: null,
  picture: "",
  ...over,
})
const source = (id: SourceStatus["id"], name: string, state: SourceStatus["state"]) =>
  ({ id, name, state }) as SourceStatus
const sources = [
  source("kubernetes", "Kubernetes", "connected"),
  source("weather", "Weather and sky", "off"),
  source("bambu", "Bambu Lab", "attention"),
  source("sen", "Sen", "waiting"),
]
const cpu = widget({})
const power = widget({ id: "power-mix", name: "Power mix", about: "Where your power comes from, CPU or not" })
const rain = widget({ id: "rain", name: "Rain", category: "Sky", source: "weather", needs: "Location" })
const printer = widget({ id: "printer", name: "3D printer", category: "Home", source: "bambu" })
const sen = widget({ id: "sen", name: "Sen live", source: "sen", available: false, reason: "Only by day." })

describe("itemOf", () => {
  it("sends a widget that is not set up to its source, whatever it is for", () => {
    for (const purpose of ["now", "loop"] as const)
      expect(itemOf(rain, sources, purpose).why).toBe("Set up Weather and sky")
  })

  it("shows no widget now that has nothing to show, but puts it in a loop", () => {
    expect(itemOf(printer, sources, "now")).toMatchObject({ why: "Bambu Lab has a problem", note: null })
    expect(itemOf(printer, sources, "loop")).toMatchObject({ why: null, note: "Bambu Lab has a problem" })
    expect(itemOf(sen, sources, "now").why).toBe("Only by day.")
    expect(itemOf(sen, sources, "loop")).toMatchObject({ why: null, note: "Only by day." })
  })
})

describe("shelf", () => {
  const items = [power, rain, printer, cpu].map((w) => itemOf(w, sources, "now"))
  const ids = (list: { widget: Widget }[]) => list.map((i) => i.widget.id)

  it("keeps what needs something first apart", () => {
    const { ready, later } = shelf(items, "", null)
    expect([ids(ready), ids(later)]).toEqual([
      ["power-mix", "cpu"],
      ["rain", "printer"],
    ])
  })

  it("puts a name before a description, and finds sources", () => {
    expect(ids(shelf(items, "cpu", null).ready)).toEqual(["cpu", "power-mix"])
    expect(ids(shelf(items, "bambu lab", null).later)).toEqual(["printer"])
    expect(shelf(items, "nothing like it", null)).toEqual({ ready: [], later: [] })
  })

  it("narrows to a category", () => {
    expect(ids(shelf(items, "", "Sky").later)).toEqual(["rain"])
  })
})

describe("step", () => {
  // two rows of ready widgets, then one of the others
  const rows = [4, 2, 3]
  it("goes along and between the rows", () => {
    expect(step("ArrowRight", 3, rows)).toBe(4)
    expect(step("ArrowDown", 1, rows)).toBe(5)
    expect(step("ArrowDown", 3, rows)).toBe(5)
    expect(step("ArrowDown", 4, rows)).toBe(6)
    expect(step("ArrowUp", 8, rows)).toBe(5)
  })
  it("stops at the edges", () => {
    expect(step("ArrowLeft", 0, rows)).toBeNull()
    expect(step("ArrowUp", 2, rows)).toBeNull()
    expect(step("ArrowDown", 7, rows)).toBeNull()
    expect(step("End", 0, rows)).toBe(8)
  })
})
