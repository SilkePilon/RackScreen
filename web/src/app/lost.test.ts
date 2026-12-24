import { expect, test } from "vitest"

import { isLost } from "./lost"

const at = 100_000

test("a late report is not a lost connection", () => {
  expect(isLost({ heard: at, shown: 0, failing: false }, at + 3000)).toBe(false)
  expect(isLost({ heard: at, shown: 0, failing: true }, at + 1500)).toBe(false)
})

test("silence is, and sooner when requests fail", () => {
  expect(isLost({ heard: at, shown: 0, failing: false }, at + 5000)).toBe(true)
  expect(isLost({ heard: at, shown: 0, failing: true }, at + 3000)).toBe(true)
})

test("a tab that comes back gets time to ask first", () => {
  const contact = { heard: at, shown: at + 60_000, failing: false }
  expect(isLost(contact, at + 60_500)).toBe(false)
  expect(isLost(contact, at + 65_000)).toBe(true)
})
