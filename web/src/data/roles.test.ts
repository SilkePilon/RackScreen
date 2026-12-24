import { expect, it } from "vitest"

import { onlyOn, renamedIn, screensWith, takenOut } from "./roles"
import type { Config, RoleEntry } from "./types"

const loops = (...screens: RoleEntry[][]) =>
  ({ screens: screens.map((roles) => ({ roles, cycle_secs: 15 })) }) as unknown as Config

const rack = loops(["cpu", "gif:party"], [{ role: "gif:party", secs: 20 }], ["gif:party-2"], ["mem"])

it("finds a widget in the loops, by its whole name", () => {
  expect(screensWith(rack, "gif:party")).toEqual([0, 1])
  expect(onlyOn(rack, "gif:party")).toEqual([1])
})

it("changes only the loops that name it", () => {
  expect(renamedIn(rack, "gif:party", "gif:fun")).toEqual({
    "screens.0.roles": ["cpu", "gif:fun"],
    "screens.1.roles": [{ role: "gif:fun", secs: 20 }],
  })
  expect(takenOut(rack, "gif:party")).toEqual({ "screens.0.roles": ["cpu"], "screens.1.roles": [] })
  expect(takenOut(rack, "gif:nod")).toEqual({})
})
