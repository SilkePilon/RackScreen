import { expect, offline, PHONE, storedLoop, test, type Page } from "./app.ts"

interface Stored {
  gifs?: { name: string; url: string }[]
  shows: { enabled: boolean; every_mins: number; gap_mm: number; list?: string[]; order?: number[] | null }
}
const stored = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mock: { state: { config: Stored } } }).__mock.state.config)
const stage = (page: Page) => page.getByRole("region", { name: "Stage" })
const names = async (page: Page) => ((await stored(page)).gifs ?? []).map((g) => g.name)
const menu = async (page: Page, gif: string, item: string | RegExp) => {
  await page.getByRole("button", { name: gif, exact: true }).click()
  await page.getByRole("menuitem", { name: item }).click()
}
const findGif = async (page: Page, text: string) => {
  await page.getByRole("button", { name: "Add a GIF" }).click()
  await page.getByRole("searchbox").fill(text)
}
const tiles = (page: Page) => page.getByRole("dialog").locator("[data-tile]")

test("a show plays from the stage, live, and stops there", async ({ page }) => {
  await page.goto("/shows")
  await expect(stage(page).getByRole("img", { name: "Still 1 of Dusk freight" })).toBeVisible()
  await expect(stage(page).locator("canvas")).toHaveCount(0)
  await stage(page).getByRole("button", { name: "Next show" }).click()
  await expect(stage(page).getByRole("heading", { name: "Deep sea lantern" })).toBeVisible()
  await stage(page).getByRole("button", { name: "Play on the rack" }).click()
  const end = stage(page).getByRole("button", { name: "Stop show" })
  await expect(end).toBeFocused()
  await expect(stage(page).locator("canvas[data-seen]")).toHaveCount(4)
  await expect(stage(page).getByRole("img", { name: "Deep sea lantern on Screen 1, live" })).toBeVisible()
  await expect(page.getByText("One plays now.")).toBeVisible()
  await end.click()
  await expect(stage(page).getByRole("button", { name: "Play on the rack" })).toBeFocused()
  await expect(stage(page).locator("canvas")).toHaveCount(0)
})

test("the stage follows the show that starts, and waits with another one", async ({ page }) => {
  await page.goto("/shows")
  await page.getByRole("button", { name: "Play Broadside" }).click()
  await expect(stage(page).getByRole("heading", { name: "Broadside" })).toBeVisible()
  await stage(page).getByRole("button", { name: "Next show" }).click()
  await expect(stage(page).getByText("Broadside plays now.")).toBeVisible()
  await expect(stage(page).getByRole("button", { name: "Play on the rack" })).toHaveAttribute(
    "aria-disabled",
    "true"
  )
  await expect(page.getByRole("button", { name: "Play Air mail" })).toHaveAttribute("aria-disabled", "true")
})

test("a picture puts its show on the stage, with the keyboard on Play", async ({ page }) => {
  await page.goto("/shows")
  await page.getByRole("button", { name: "Look at Snow day" }).click()
  await expect(stage(page).getByRole("heading", { name: "Snow day" })).toBeVisible()
  await expect(stage(page).getByRole("button", { name: "Play on the rack" })).toBeFocused()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
})

test("a tile goes through its stills only while pointed at", async ({ page }) => {
  await page.goto("/shows")
  const tile = page.getByRole("button", { name: "Look at Air mail" })
  await expect(tile.locator("img")).toHaveCount(1)
  await tile.hover()
  await expect(tile.locator("img")).toHaveCount(4)
  await expect(tile.locator("[data-on]")).toHaveCount(1)
  await page.mouse.move(0, 0)
  await expect(tile.locator("[data-on]")).toHaveCount(0)
})

test("nothing moves by itself for people who do not want that", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto("/shows")
  const tile = page.getByRole("button", { name: "Look at Air mail" })
  await tile.hover()
  await page.waitForTimeout(900)
  await expect(tile.locator("img")).toHaveCount(1)
})

test("a show leaves the rotation and comes back with Undo; the last one stays", async ({ page }) => {
  await page.goto("/shows")
  const check = page.getByRole("switch", { name: "Air mail in the rotation" })
  await check.click()
  await expect(check).toHaveAttribute("aria-checked", "false")
  await expect(page.getByText("30 of 31 are in the rotation")).toBeVisible()
  await expect.poll(async () => (await stored(page)).shows.list?.length).toBe(30)
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(check).toHaveAttribute("aria-checked", "true")

  await page.evaluate(() => {
    const { config } = (window as unknown as { __mock: { state: { config: Stored } } }).__mock.state
    config.shows = { ...config.shows, list: ["freight"] }
  })
  await expect(page.getByText("1 of 31 are in the rotation")).toBeVisible()
  const last = page.getByRole("switch", { name: "Dusk freight in the rotation" })
  await last.click()
  await expect(
    page.getByRole("status").filter({ hasText: "Dusk freight is the only one left" })
  ).toBeVisible()
  await expect(last).toHaveAttribute("aria-checked", "true")
  expect((await stored(page)).shows.list).toEqual(["freight"])
})

test("the schedule takes whole minutes, once", async ({ page }) => {
  await page.goto("/shows")
  await expect(page.getByText("The next one comes in 9 min.")).toBeVisible()
  const field = page.getByRole("textbox", { name: "Minutes between shows" })
  await field.fill("1")
  await field.press("Enter")
  await expect(page.getByText("Fill in whole minutes, from 2 to 1440.")).toBeVisible()
  await field.fill("20")
  await field.press("Enter")
  await field.blur()
  await expect.poll(async () => (await stored(page)).shows.every_mins).toBe(20)
  await page.getByRole("switch", { name: "Play shows by themselves" }).click()
  await expect(page.getByText("Off. A show only plays when you start one.")).toBeVisible()
  await page.getByRole("button", { name: "Undo" }).click()
  await expect.poll(async () => (await stored(page)).shows.enabled).toBe(true)
  expect((await stored(page)).shows.every_mins).toBe(20)
})

test("says why nothing plays at night, while stopped and without the Pi", async ({ page }) => {
  await page.goto("/shows?mock=stopped")
  await expect(stage(page).getByText("The panels are stopped. Start them to play a show.")).toBeVisible()
  await page.getByRole("button", { name: "Start the panels" }).click()
  const play = stage(page).getByRole("button", { name: "Play on the rack" })
  await expect(play).not.toHaveAttribute("aria-disabled", "true")
  await page.evaluate(() =>
    fetch("/api/control/night", {
      method: "POST",
      headers: { "X-RackScreen": "1" },
      body: '{"mode":"on"}',
    })
  )
  await expect(stage(page).getByText("The panels are asleep.")).toBeVisible()
  await expect(page.getByText("The first one comes 15 min after the screens wake up.")).toBeVisible()
  await expect(play).toHaveAttribute("aria-disabled", "true")
  await offline(page, true)
  await expect(stage(page).getByText("RackScreen does not answer, so nothing can start.")).toBeVisible({
    timeout: 10_000,
  })
  await offline(page, false)
})

test("a search finds a GIF, that is saved under a name on a screen", async ({ page }) => {
  await page.goto("/shows")
  await findGif(page, "Tom & Jerry / 100%?")
  await expect(tiles(page).first()).toContainText("Tom & Jerry / 100%?")
  await expect(tiles(page)).toHaveCount(25)
  await page.getByRole("button", { name: "Show more" }).click()
  await expect(tiles(page)).toHaveCount(50)
  await page.keyboard.press("Home")
  await page.getByRole("searchbox").press("ArrowDown")
  await expect(tiles(page).first()).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(tiles(page).nth(1)).toBeFocused()
  await page.keyboard.press("Enter")
  const name = page.getByRole("textbox", { name: "Name" })
  await expect(name).toBeFocused()
  await name.fill("Party")
  await name.press("Enter")
  await expect(page.getByText("Another GIF has this name.")).toBeVisible()
  await name.fill("Tom and Jerry")
  await page.getByRole("combobox", { name: "Put it on" }).click()
  await page.getByRole("option", { name: "Screen 2" }).click()
  await page.getByRole("button", { name: "Save" }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add a GIF" })).toBeFocused()
  await expect.poll(() => names(page)).toContain("tom-and-jerry")
  expect((await storedLoop(page, 1)).at(-1)).toBe("gif:tom-and-jerry")
  await page.getByRole("button", { name: "Undo" }).click()
  await expect.poll(() => names(page)).toEqual(["party", "nod"])
  expect(await storedLoop(page, 1)).not.toContain("gif:tom-and-jerry")
})

test("a late answer does not replace a newer one", async ({ page }) => {
  await page.goto("/shows")
  await findGif(page, "slow")
  await page.waitForTimeout(500)
  await page.getByRole("searchbox").fill("quick")
  await expect(tiles(page).first()).toContainText("Quick")
  await page.waitForTimeout(1800)
  await expect(tiles(page).first()).toContainText("Quick")
})

test("a search without results, and one that GIPHY refuses", async ({ page }) => {
  await page.goto("/shows")
  await findGif(page, "nothing")
  await expect(page.getByText("GIPHY has nothing for “nothing”")).toBeVisible()
  await page.getByRole("searchbox").fill("limit")
  await expect(page.getByText("GIPHY rate limit reached; try again in a minute.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("searchbox")).toHaveValue("")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("a link works without a key, and the search says what it needs", async ({ page }) => {
  await page.goto("/shows?mock=nokey")
  await page.getByRole("button", { name: "Add a GIF" }).click()
  await expect(page.getByText("Search needs a GIPHY key")).toBeVisible()
  const field = page.getByRole("searchbox")
  await field.fill("https://example.com/cat.png")
  await expect(page.getByText("Use a page on GIPHY or Tenor, or an address that ends in .gif.")).toBeVisible()
  await field.fill("https://i.giphy.com/l3q2zVr6cu95nF6O4.gif")
  await expect(page.getByText("This GIF is saved already, as party.")).toBeVisible()
  await field.fill("tenor.com/view/dance-party-gif-998877")
  await field.press("Enter")
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("dance-party")
  await page.keyboard.press("Enter")
  await expect
    .poll(async () => (await stored(page)).gifs?.at(-1))
    .toEqual({ name: "dance-party", url: "https://tenor.com/view/dance-party-gif-998877" })
  await page.getByRole("button", { name: "Add a GIF" }).click()
  await page.getByRole("link", { name: "Add a key in Sources" }).click()
  await expect(page).toHaveURL(/\/sources\/gif-search#gif-search-giphy-key$/)
  await expect(page.getByRole("dialog", { name: "Add a GIF" })).toHaveCount(0)
})

test("another name for a GIF follows into the loops", async ({ page }) => {
  await page.goto("/shows?mock=gifs")
  await menu(page, "party", /Change/)
  const name = page.getByRole("textbox", { name: "Name" })
  await name.fill("nod")
  await name.press("Enter")
  await expect(page.getByText("Another GIF has this name.")).toBeVisible()
  await name.fill("fiesta")
  await name.press("Enter")
  await expect(page.getByRole("button", { name: "fiesta", exact: true })).toBeFocused()
  await expect.poll(() => names(page)).toContain("fiesta")
  expect(await storedLoop(page, 1)).toContain("gif:fiesta")
  expect(await storedLoop(page, 3)).toContain("gif:fiesta")
  await page.getByRole("button", { name: "Undo" }).click()
  await expect.poll(() => storedLoop(page, 1)).toContain("gif:party")
  expect(await names(page)).toContain("party")
})

test("a GIF that a screen shows is deleted after a question, from the loops too", async ({ page }) => {
  await page.goto("/shows?mock=gifs")
  await menu(page, "party", "Delete")
  const dialog = page.getByRole("dialog", { name: "Delete party?" })
  await expect(dialog).toContainText("Screens 2 and 4 show it.")
  await dialog.getByRole("button", { name: "Leave it as it is" }).click()
  await expect(page.getByRole("button", { name: "party", exact: true })).toBeFocused()
  await menu(page, "party", "Delete")
  await dialog.getByRole("button", { name: "Delete" }).click()
  await expect.poll(() => names(page)).not.toContain("party")
  expect(await storedLoop(page, 1)).not.toContain("gif:party")
  expect(await storedLoop(page, 3)).not.toContain("gif:party")
  await expect(dialog).toHaveCount(0)
  // the next GIF took its place
  await expect(page.locator("#gifs li").first().locator(":focus")).toHaveCount(1)
})

test("the only widget of a screen is not deleted", async ({ page }) => {
  await page.goto("/shows")
  await expect(page.getByRole("heading", { name: "Saved GIFs" })).toBeVisible()
  await page.evaluate(() => {
    const { config } = (
      window as unknown as { __mock: { state: { config: { screens: { roles: string[] }[] } } } }
    ).__mock.state
    config.screens = config.screens.map((s, i) => (i === 2 ? { ...s, roles: ["gif:party"] } : s))
  })
  await expect(page.locator("#gifs").getByText("Screen 3")).toBeVisible()
  await menu(page, "party", "Delete")
  await page
    .getByRole("dialog", { name: "Screen 3 has only party" })
    .getByRole("button", { name: "Open Screens" })
    .click()
  await expect(page).toHaveURL(/\/screens$/)
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("the last GIF goes at once, and the keyboard to the button for a new one", async ({ page }) => {
  await page.goto("/shows")
  await menu(page, "nod", "Delete")
  await expect(page.getByRole("button", { name: "Add a GIF" })).toBeFocused()
  await menu(page, "party", "Delete")
  await expect(page.getByText("No GIFs yet")).toBeVisible()
  await expect(page.getByRole("button", { name: "Add a GIF" })).toBeFocused()
})

test("a GIF that failed says why, and full memory is told", async ({ page }) => {
  await page.goto("/shows?mock=full")
  await expect(page.getByText("The Pi says: HTTP 404 from media.tenor.com")).toBeVisible()
  await page.getByRole("button", { name: "Change the link" }).click()
  await expect(page.getByRole("dialog", { name: "Change nod" })).toBeVisible()
  await expect(page.getByRole("textbox", { name: "Link" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Change the link" })).toBeFocused()
  await expect(page.getByText("With these GIFs the Pi keeps less than 150 MB")).toBeVisible({
    timeout: 10_000,
  })
})

test("a GIF plays on every screen and stops", async ({ page }) => {
  await page.goto("/shows")
  await page.getByRole("button", { name: "Play party on every screen" }).click()
  await page.locator("#gifs").getByRole("button", { name: "Stop party" }).click()
  await expect(page.getByRole("button", { name: "Play party on every screen" })).toBeVisible()
})

test("the screens get another order by key and by hand", async ({ page }) => {
  await page.goto("/shows")
  const panel = (n: number) => page.getByRole("button", { name: new RegExp(`^Screen ${n}, place`) })
  await panel(1).focus()
  await page.keyboard.press("ArrowRight")
  await expect(panel(1)).toHaveAccessibleName(/place 2 of 4/)
  await expect(panel(1)).toBeFocused()
  await expect.poll(async () => (await stored(page)).shows.order).toEqual([1, 0, 2, 3])
  await page.keyboard.press("ArrowLeft")
  await expect.poll(async () => (await stored(page)).shows.order).toBeNull()

  await panel(4).scrollIntoViewIfNeeded()
  const from = (await panel(4).boundingBox())!
  const to = (await panel(1).boundingBox())!
  await page.mouse.move(from.x + 40, from.y + 40)
  await page.mouse.down()
  await page.mouse.move(to.x + 30, to.y + 40, { steps: 25 })
  await page.mouse.up()
  await expect.poll(async () => (await stored(page)).shows.order).toEqual([3, 0, 1, 2])
})

test("nothing can be changed when the config is read-only, but shows play", async ({ page }) => {
  await page.goto("/shows?mock=readonly")
  await expect(page.getByRole("switch", { name: "Air mail in the rotation" })).toBeDisabled()
  await expect(page.getByRole("textbox", { name: "Minutes between shows" })).toBeDisabled()
  await expect(page.getByRole("button", { name: "Add a GIF" })).toHaveCount(0)
  await stage(page).getByRole("button", { name: "Play on the rack" }).click()
  await expect(stage(page).getByRole("button", { name: "Stop show" })).toBeVisible()
})

test("fits a phone, also with its dialogs", async ({ page }) => {
  await page.setViewportSize(PHONE)
  await page.goto("/shows?mock=gifs")
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth)
  await expect(page.getByRole("heading", { name: "Arrangement" })).toBeVisible()
  expect(await wide()).toBe(PHONE.width)
  await findGif(page, "cat")
  await expect(tiles(page).first()).toBeVisible()
  expect(await wide()).toBe(PHONE.width)
})

test("a link to a setting ends at it", async ({ page }) => {
  await page.goto("/shows#shows-gap-mm")
  await expect(page.getByRole("textbox", { name: "Gap between the screens" })).toBeFocused()
  await page.goto("/shows#gifs")
  await expect(page.getByRole("heading", { name: "Saved GIFs" })).toBeInViewport()
})
