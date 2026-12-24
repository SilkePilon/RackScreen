import { expect, test } from "vitest"

import { defaultConfig } from "@/data/mock/config"
import { differing, namesOf } from "./draft"

test("only what differs from the Pi waits", () => {
  const config = defaultConfig()
  expect(
    differing(config, {
      "screens.1.rotate": config.screens[1].rotate,
      "screens.1.hflip": !config.screens[1].hflip,
    })
  ).toEqual({ "screens.1.hflip": !config.screens[1].hflip })
})

test("a change is named with the screen it is for", () => {
  expect(namesOf({ "screens.1.rotate": 90 })).toHaveLength(1)
  expect(namesOf({ "screens.1.rotate": 90 })[0]).toMatch(/^Screen 2: rotation/i)
  expect(namesOf({ "screens.0.cs": 1 })[0]).toMatch(/^Screen 1: /)
  expect(namesOf({ "display.fps": 20 })[0]).not.toMatch(/Screen \d/)
})
