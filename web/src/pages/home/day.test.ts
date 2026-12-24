import { describe, expect, it } from "vitest"

import { hoursIn, latest, rangeOf, runsOf, say, shapeOf, ticksFor, timeAt, whenOf } from "./day"

describe("shapeOf", () => {
  it("leaves the gaps open", () => {
    expect(runsOf([null, 1, 2, null, null, 3])).toEqual([
      { from: 1, values: [1, 2] },
      { from: 5, values: [3] },
    ])
    const { line, area } = shapeOf([null, 0, 5, null, 10], 10)
    expect(line).toBe("M1 1.0000L2 0.5000M4 0.0000h0")
    expect(area).toBe("M1 1L1 1.0000L2 0.5000L2 1ZM4 1L4 0.0000L4 1Z")
  })
  it("has nothing to draw without data", () => {
    expect(shapeOf([null, null], 10)).toEqual({ line: "", area: "" })
  })
})

it("has round steps on the axis", () => {
  expect(ticksFor(58, 100)).toEqual([0, 20, 40, 60])
  expect(ticksFor(97, 100)).toEqual([0, 25, 50, 75, 100])
  expect(ticksFor(74)).toEqual([0, 20, 40, 60, 80])
  expect(ticksFor(420)).toEqual([0, 200, 400, 600])
  expect(ticksFor(0)).toEqual([0, 1, 2, 3, 4])
})

it("says a value the way people do", () => {
  expect([say(41.6, "%"), say(57.9, "°C"), say(63.2, "W"), say(1240, "W")]).toEqual([
    "42%",
    "58\u00a0°C",
    "63\u00a0W",
    "1.2\u00a0kW",
  ])
  expect(rangeOf([27.2, null, 58.4], "%")).toBe("27 to 58%")
  expect(rangeOf([800, 1240], "W")).toBe("800\u00a0W to 1.2\u00a0kW")
  expect(rangeOf([1100, 1240], "W")).toBe("1.1 to 1.2\u00a0kW")
  expect(rangeOf([52, 52.2], "W")).toBe("Steady at 52\u00a0W")
  expect(rangeOf([null, 3], "%")).toBeNull()
})

it("takes the last value only while it is fresh", () => {
  expect(latest([1, 2, null])).toBe(1)
  expect(latest([1, 2, 3])).toBe(2)
  expect(latest([1, null, null, null])).toBeNull()
})

describe("times", () => {
  const at = (...t: [number, number, number, number, number]) => new Date(...t).getTime() / 1000
  const day = { step_secs: 300, end_unix: at(2026, 11, 24, 14, 40) }
  it("names the step by when it began", () => {
    expect(timeAt(day, 288, 287)).toBe(at(2026, 11, 24, 14, 35))
    expect(timeAt(day, 288, 0)).toBe(at(2026, 11, 23, 14, 40))
    expect(whenOf(timeAt(day, 288, 287), day.end_unix)).toBe("14:35")
    expect(whenOf(timeAt(day, 288, 0), day.end_unix)).toBe("Yesterday, 14:40")
  })
  it("has its marks at whole quarters of the day", () => {
    const hours = hoursIn(day, 288).map((i) => new Date(timeAt(day, 288, i) * 1000).getHours())
    expect(hours).toEqual([18, 0, 6, 12])
  })
  it("has no mark at an edge, where it would be cut off", () => {
    const evening = { step_secs: 300, end_unix: at(2026, 11, 24, 18, 5) }
    const hours = hoursIn(evening, 288).map((i) => new Date(timeAt(evening, 288, i) * 1000).getHours())
    expect(hours).toEqual([0, 6, 12])
  })
})
