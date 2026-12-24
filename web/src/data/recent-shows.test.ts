import { expect, it } from "vitest"

import { quickShows } from "./recent-shows"

const all = ["a", "b", "c", "d", "e"]

it("offers the last played first, then the rotation, then the rest", () => {
  expect(quickShows(all, ["c", "d"], ["d", "e"], 4)).toEqual(["d", "e", "c", "a"])
  expect(quickShows(all, undefined, [], 3)).toEqual(["a", "b", "c"])
})

it("leaves out shows that are gone", () => {
  expect(quickShows(all, ["old", "b"], ["older"], 2)).toEqual(["b", "a"])
})
