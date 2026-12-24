import { describe, expect, it } from "vitest"

import { clockSays, lengthOf, minuteAt, minutesOf, pieces, placeOn, readTime, timeAt, timeOf } from "./night"

const at = (time: string) => minutesOf(time)!

it("reads the clock where the Pi is", () => {
  const unix = Date.UTC(2026, 11, 24, 23, 30, 59) / 1000
  expect(timeOf(minuteAt(unix, 0))).toBe("23:30")
  expect(timeOf(minuteAt(unix, 3600))).toBe("00:30")
  expect(timeOf(minuteAt(unix, -5 * 3600))).toBe("18:30")
})

it("reads times as people write them", () => {
  for (const [text, time] of [
    ["23:00", "23:00"],
    ["7:30", "07:30"],
    ["7.30", "07:30"],
    ["2315", "23:15"],
    ["715", "07:15"],
    ["7", "07:00"],
    ["22", "22:00"],
    ["11 pm", "23:00"],
    ["12am", "00:00"],
  ])
    expect(readTime(text), text).toEqual({ value: time })
  for (const text of ["", "24:00", "7:61", "late", "13 pm", "-1"])
    expect(readTime(text).error, text).toBeTruthy()
})

describe("the track", () => {
  it("begins at noon", () => {
    expect(placeOn(at("12:00"))).toBe(0)
    expect(placeOn(0)).toBe(0.5)
    expect(timeOf(timeAt(0.25))).toBe("18:00")
    expect(timeOf(timeAt(placeOn(at("23:02"))))).toBe("23:00")
    expect(timeOf(timeAt(2))).toBe("12:00")
  })
  it("has a night over midnight in one piece", () => {
    expect(pieces(at("23:00"), at("07:00"))).toEqual([{ from: 660 / 1440, to: 1140 / 1440 }])
    expect(lengthOf(at("23:00"), at("07:00"))).toBe(480)
  })
  it("has a night over noon in two", () => {
    expect(pieces(at("10:00"), at("14:00"))).toEqual([
      { from: 0, to: 120 / 1440 },
      { from: 1320 / 1440, to: 1 },
    ])
    expect(pieces(at("10:00"), at("12:00"))).toEqual([{ from: 1320 / 1440, to: 1 }])
  })
  it("has no night when it ends as it starts", () => {
    expect(pieces(60, 60)).toEqual([])
    expect(clockSays(60, 60, 60)).toBeNull()
  })
})

it("knows what the clock says about now", () => {
  const night = [at("23:00"), at("07:00")] as const
  expect(clockSays(at("15:00"), ...night)).toEqual({ asleep: false, left: 480 })
  expect(clockSays(at("23:00"), ...night)).toEqual({ asleep: true, left: 480 })
  expect(clockSays(at("06:59"), ...night)).toEqual({ asleep: true, left: 1 })
  expect(clockSays(at("07:00"), ...night)).toEqual({ asleep: false, left: 960 })
})
