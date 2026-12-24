import { dock, expect, PHONE, test, type Page } from "./app.ts"

const library = (page: Page) => page.getByRole("dialog", { name: /^Show on Screen/ })
const field = (page: Page) => library(page).getByRole("searchbox")
const tile = (page: Page, name: RegExp) => library(page).getByRole("button", { name })
const disc = (page: Page, screen: number) =>
  page.getByRole("button", { name: new RegExp(`^Screen ${screen}\\b.*Show something else$`) })

for (const [name, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: PHONE }))
  test.describe(name, () => {
    test.use({ viewport })

    test("a click on a disc shows another widget on it, until it is stopped", async ({ page }) => {
      await page.goto("/")
      await disc(page, 2).click()
      await expect(library(page)).toBeInViewport({ ratio: 0.99 })
      await tile(page, /^Moon/).click()
      await expect(library(page)).toHaveCount(0)

      const stage = page.getByRole("listitem").filter({ has: disc(page, 2) })
      await expect(stage.getByRole("heading", { name: "Moon" })).toBeVisible()
      await expect(stage.getByText("Then Weather")).toBeVisible()
      await stage.getByRole("button", { name: "Stop" }).click()
      await expect(stage.getByRole("heading", { name: "Moon" })).toHaveCount(0)
      await expect(stage.getByRole("button", { name: "Stop" })).toHaveCount(0)
    })
  })

test("the library works with the keyboard and gives the focus back", async ({ page }) => {
  await page.goto("/")
  await disc(page, 1).focus()
  await page.keyboard.press("Enter")
  await expect(field(page)).toBeFocused()

  await page.keyboard.type("moon")
  await expect(tile(page, /^CPU/)).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(field(page)).toHaveValue("")

  await page.keyboard.press("ArrowDown")
  await expect(tile(page, /^CPU/)).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(tile(page, /^Memory/)).toBeFocused()

  await page.keyboard.press("Escape")
  await expect(library(page)).toHaveCount(0)
  await expect(disc(page, 1)).toBeFocused()

  await page.keyboard.press("Enter")
  await field(page).fill("moon")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("button", { name: "Stop Moon on Screen 1" })).toBeVisible()
})

test("categories and a search without a match", async ({ page }) => {
  await page.goto("/")
  await disc(page, 1).click()
  await library(page).getByRole("button", { name: "Sky", exact: true }).click()
  await expect(tile(page, /^Weather/)).toBeVisible()
  await expect(tile(page, /^CPU/)).toHaveCount(0)
  await field(page).fill("zzz")
  await expect(library(page).getByText("No widget matches")).toBeVisible()
  await library(page).getByRole("button", { name: "Show all widgets" }).click()
  await expect(tile(page, /^CPU/)).toBeVisible()
})

test("a widget that is not set up leads to its source", async ({ page }) => {
  await page.goto("/?mock=empty")
  await disc(page, 1).click()
  await tile(page, /^Music.*Set up Spotify/).click()
  await expect(page).toHaveURL(/\/sources\/spotify$/)
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
})

test("nothing goes on a rack that sleeps", async ({ page }) => {
  await page.goto("/")
  await expect(dock(page)).toBeVisible()
  await page.evaluate(() =>
    fetch("/api/control/night", {
      method: "POST",
      headers: { "X-RackScreen": "1" },
      body: JSON.stringify({ mode: "on" }),
    })
  )
  await expect(page.getByRole("status").getByText("The panels are asleep")).toBeVisible()
  await disc(page, 1).click()
  await expect(library(page).getByText("The panels are asleep.")).toBeVisible()
})
