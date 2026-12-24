import { describe, expect, it } from "vitest"

import {
  across,
  clockText,
  detent,
  dropPlace,
  GAP,
  lengthText,
  snapSecs,
  startsOf,
  stepSecs,
  TALL_LEAST,
  tallScale,
  tallSizes,
  ticksOf,
  wideLength,
  wideScale,
} from "./layout"

const VIEW = 1148

describe("seconds", () => {
  it("snap to steps of five, from 3 to 300", () => {
    expect([-40, 0, 3.9, 4.1, 7.4, 7.6, 14, 299, 900].map(snapSecs)).toEqual([
      3, 3, 3, 5, 5, 10, 15, 300, 300,
    ])
  })

  it("go from any time to the next stop", () => {
    expect([3, 5, 12, 15, 298, 300].map((s) => stepSecs(s, 1))).toEqual([5, 10, 15, 20, 300, 300])
    expect([3, 5, 12, 15, 298, 300].map((s) => stepSecs(s, -1))).toEqual([3, 3, 10, 10, 295, 295])
  })

  it("follow a pulled edge without a jump, slower near a stop", () => {
    let last = detent(0)
    for (let raw = 0; raw <= 310; raw += 0.05) {
      const now = detent(raw)
      expect(now).toBeGreaterThanOrEqual(last - 1e-9)
      expect(now - last).toBeLessThan(0.2)
      expect(Math.abs(now - snapSecs(raw))).toBeLessThanOrEqual(2.5)
      last = now
    }
    expect(detent(15.5)).toBeCloseTo(15, 1)
    expect(detent(17.5)).toBeCloseTo(17.5)
    expect([detent(-20), detent(500)]).toEqual([3, 300])
  })

  it("read well", () => {
    expect([0, 45, 60, 125].map(clockText)).toEqual(["0:00", "0:45", "1:00", "2:05"])
    expect([75, 120, 225].map(lengthText)).toEqual(["75\u00a0s", "2\u00a0min", "3\u00a0min 45\u00a0s"])
  })
})

describe("the scale", () => {
  it("fits the longest track in the view, with its next round after it", () => {
    const tracks = [
      [15, 30, 15],
      [15, 45, 15, 15],
    ]
    const pps = wideScale(tracks, VIEW)
    expect(90 * pps).toBeLessThan(VIEW - 60)
    expect(90 * pps).toBeGreaterThan(VIEW * 0.8)
    expect(wideLength(tracks, pps, VIEW)).toBe(VIEW)
  })

  it("does not blow up one short widget", () => {
    expect(15 * wideScale([[15]], VIEW)).toBeLessThan(VIEW / 3)
  })

  it("keeps fifteen widgets in view", () => {
    const tracks = [Array<number>(15).fill(15), [30]]
    const pps = wideScale(tracks, VIEW)
    expect(wideLength(tracks, pps, VIEW)).toBe(VIEW)
    expect(15 * pps).toBeGreaterThan(44)
  })

  it("scrolls when a short widget is in a long loop", () => {
    const tracks = [[5, 300, 300], [15]]
    const pps = wideScale(tracks, VIEW)
    expect(5 * pps - GAP).toBeGreaterThanOrEqual(24)
    expect(wideLength(tracks, pps, VIEW)).toBeGreaterThan(VIEW)
  })

  it("takes the longest loop there can be", () => {
    const tracks = [Array<number>(15).fill(300)]
    const pps = wideScale(tracks, VIEW)
    expect(wideLength(tracks, pps, VIEW)).toBe(VIEW)
    expect(ticksOf(4500, pps).filter((t) => t.major).length).toBeLessThan(12)
  })

  it("has a finger's height for every block of a tall track, and an end to it", () => {
    for (const track of [[15], [3, 300], Array<number>(15).fill(15), Array<number>(15).fill(300)]) {
      const sizes = tallSizes(track, tallScale(track))
      expect(Math.min(...sizes)).toBeGreaterThanOrEqual(TALL_LEAST)
      expect(startsOf(sizes).at(-1)).toBeLessThan(1500)
    }
    expect(tallSizes([15, 30], 8)).toEqual([120, 240])
  })
})

describe("places", () => {
  it("begin where the one before ends", () => {
    expect(startsOf([15, 30, 15])).toEqual([0, 15, 45, 60])
    expect(startsOf([])).toEqual([0])
  })

  it("take a block where it moves least", () => {
    const others = [100, 200, 50]
    expect([-30, 40, 60, 199, 201, 320, 330, 900].map((at) => dropPlace(others, at))).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3,
    ])
    expect(dropPlace([], 400)).toBe(0)
  })

  it("leave a block that is only picked up where it was", () => {
    const sizes = [15, 30, 3, 300, 15]
    sizes.forEach((_, i) => {
      const others = sizes.filter((_, j) => j !== i)
      expect(dropPlace(others, startsOf(sizes)[i])).toBe(i)
    })
  })

  it("have a block across from them on every other track", () => {
    expect([0, 14, 15, 44, 59, 500].map((at) => across([15, 30, 15], at))).toEqual([0, 0, 1, 1, 2, 2])
  })
})

describe("the ruler", () => {
  it("has a time every 15 seconds and a mark every 5", () => {
    const ticks = ticksOf(60, 15)
    expect(ticks.map((t) => t.at)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60])
    expect(ticks.filter((t) => t.major).map((t) => t.at)).toEqual([0, 15, 30, 45, 60])
  })

  it("has fewer when there is less room", () => {
    for (const pps of [0.2, 0.5, 1, 3, 6, 12]) {
      const majors = ticksOf(4500, pps).filter((t) => t.major)
      if (pps > 0.2) expect((majors[1].at - majors[0].at) * pps).toBeGreaterThanOrEqual(60)
    }
  })
})
