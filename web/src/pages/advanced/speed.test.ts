import { expect, it } from "vitest"

import type { ScreenCfg } from "@/data/types"
import { pacesOf, verdictOf } from "./speed"

const screen = (hz: number) => ({ hz }) as ScreenCfg
const stats = [
  { index: 0, render_ms: 4, render_p95_ms: 6, push_ms: 20, fps: 12 },
  { index: 1, render_ms: 4, render_p95_ms: 6, push_ms: 40, fps: 3 },
]

it("measures a screen against the time between two frames", () => {
  const now = [screen(40e6), screen(40e6)]
  const paces = pacesOf(stats, now, now, 30)
  expect(paces.map((p) => p.late)).toEqual([false, true])
  expect(verdictOf(paces, 30)).toEqual({
    title: "Screen 2 shows 25 a second at most",
    text: "30 frames a second leaves 33.3 ms for each picture. Sending one takes 40 ms, so some are left out when something moves.",
  })
  expect(verdictOf(pacesOf(stats, now, now, 20), 20).title).toBe("Every picture is on time")
  expect(verdictOf(pacesOf(stats, now, now, 45), 45).title).toBe("Screen 2 shows 25 a second at most")
  expect(verdictOf(pacesOf(stats, now, now, 55), 55).title).toBe("The screens show 25 a second at most")
})

it("knows what another clock does", () => {
  const [, two] = pacesOf(stats, [screen(40e6), screen(40e6)], [screen(40e6), screen(80e6)], 30)
  expect(two).toMatchObject({ send: 20, late: false })
})

it("has nothing to say about panels that do not run, or are gone", () => {
  expect(verdictOf([], 30).title).toBe("Nothing is measured now")
  expect(pacesOf(stats, [screen(1)], [screen(1)], 30)).toHaveLength(1)
})
