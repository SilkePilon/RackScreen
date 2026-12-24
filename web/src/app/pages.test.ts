import { expect, test } from "vitest"

import { pageOf } from "./pages"

test("a place on a page belongs to that page", () => {
  expect(pageOf("/")).toBe("home")
  expect(pageOf("/sources")).toBe("sources")
  expect(pageOf("/sources/spotify")).toBe("sources")
  expect(pageOf("/settings")).toBe("settings")
  expect(pageOf("/settings/advanced/logs")).toBe("advanced")
})

test("other paths have no page", () => {
  for (const path of ["/nothing", "/home", "/advanced", "/toString"]) expect(pageOf(path)).toBeNull()
})
