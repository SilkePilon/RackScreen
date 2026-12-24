import { dock, expect, PHONE, test } from "./app.ts"

const PAGES = {
  "/": "Home",
  "/screens": "Screens",
  "/shows": "Shows",
  "/sources": "Sources",
  "/sources/spotify": "Sources",
  "/power": "Power",
  "/settings": "Settings",
  "/settings/advanced": "Advanced",
  "/nothing-here": "This page does not exist",
}
const LOOKS = {
  light: { colorScheme: "light" },
  dark: { colorScheme: "dark" },
  phone: { colorScheme: "light", viewport: PHONE, hasTouch: true },
} as const

for (const [look, use] of Object.entries(LOOKS))
  test.describe(look, () => {
    test.use(use)
    for (const [path, title] of Object.entries(PAGES))
      test(path, async ({ page }) => {
        await page.goto(path)
        await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible()
        await expect(page).toHaveTitle(`${title} · RackScreen`)
        await expect(dock(page)).toBeVisible()
        await expect(page.locator("html")).toHaveAttribute("data-theme", use.colorScheme)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
      })
  })

test("links of the old UI lead to the new pages", async ({ page }) => {
  await page.goto("/integrations/spotify")
  await expect(page).toHaveURL("/sources/spotify")
  await page.goto("/logs")
  await expect(page).toHaveURL("/settings/advanced/logs")
  await page.goto("/system?mock=update#update")
  await expect(page).toHaveURL("/settings?mock=update#updates")
  await page.goto("/system#web.port")
  await expect(page).toHaveURL("/settings/advanced/configuration#web-port")
  await expect(page.locator("#web-port input")).toBeFocused()
})

test("a new version is marked in the dock, and leads to the update", async ({ page }) => {
  await page.goto("/")
  await expect(dock(page).getByRole("link", { name: "Settings", exact: true })).toBeVisible()
  await page.goto("/?mock=update")
  await dock(page).getByRole("link", { name: "Settings, version 0.26.0 is ready" }).click()
  await expect(page).toHaveURL(/\/settings.*#updates$/)
  await expect(page.getByRole("button", { name: "Update to 0.26.0" })).toBeInViewport()
})

test("the light and dark switch is on every page but Shows, and lasts", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("button", { name: "Use dark theme" }).click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark")
  await page.reload()
  await expect(page.getByRole("button", { name: "Use light theme" })).toBeVisible()
  await dock(page).getByRole("link", { name: "Shows" }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Shows" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Use light theme" })).toHaveCount(0)
})

const moving = () =>
  [...document.querySelectorAll("[data-screen]")].filter((el) => el.getAnimations().length > 0).length

test("discs travel from page to page", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator("[data-screen]")).toHaveCount(4)
  // a jump would pass unseen, so look in the first frame of the new page
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      if (document.querySelector("h1")?.textContent !== "Screens") return
      seen.disconnect()
      const discs = [...document.querySelectorAll("[data-screen]")]
      Object.assign(window, { travelled: discs.filter((el) => el.getAnimations().length > 0).length })
    })
    seen.observe(document.body, { childList: true, subtree: true })
  })
  await dock(page).getByRole("link", { name: "Screens" }).click()
  await page.waitForFunction(() => "travelled" in window)
  expect(await page.evaluate(() => (window as unknown as { travelled: number }).travelled)).toBe(4)
  await expect.poll(() => page.evaluate(moving)).toBe(0)
})

test.describe("with less motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } })
  test("discs are simply there", async ({ page }) => {
    await page.goto("/")
    await expect(page.locator("[data-screen]")).toHaveCount(4)
    await dock(page).getByRole("link", { name: "Screens" }).click()
    await expect(page.getByRole("heading", { level: 1, name: "Screens" })).toBeVisible()
    expect(await page.evaluate(moving)).toBe(0)
  })
})
