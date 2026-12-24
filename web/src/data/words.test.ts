import { expect, it } from "vitest"

import { numberIn, screenNames } from "./words"

it("names screens as people count them", () => {
  expect(screenNames([1])).toBe("Screen 2")
  expect(screenNames([0, 1, 3])).toBe("Screens 1, 2 and 4")
})

it("reads a number with a comma or a point", () => {
  expect([" 2,5 ", "−3", "12"].map(numberIn)).toEqual([2.5, -3, 12])
  expect(["", "2.", "1e3", "ten"].map(numberIn)).toEqual([null, null, null, null])
})
