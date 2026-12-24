import {
  addWidget,
  dock,
  expect,
  offline,
  option,
  PHONE,
  search,
  searchBox,
  storedLoop,
  test,
} from "./app.ts"

test("the dock works with the keyboard", async ({ page }) => {
  await page.goto("/")
  const sources = dock(page).getByRole("link", { name: "Sources" })
  await expect(sources).toBeVisible()
  await expect(sources.getByText("Sources")).toHaveCount(0)

  await dock(page).getByRole("link", { name: "Home" }).focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab")
  await expect(sources).toBeFocused()
  await expect(sources.getByText("Sources")).toBeVisible()

  await page.keyboard.press("Enter")
  await expect(page).toHaveURL("/sources")
  await expect(sources).toHaveAttribute("aria-current", "page")
  await expect(page.getByRole("main")).toBeFocused()
})

test("search opens with / and Ctrl+K and gives the focus back", async ({ page }) => {
  await page.goto("/")
  const button = dock(page).getByRole("button", { name: "Search" })
  await button.focus()
  await page.keyboard.press("/")
  await expect(searchBox(page)).toBeFocused()
  await expect(searchBox(page)).toHaveValue("")

  await page.keyboard.type("moon")
  await expect(option(page, /^Moon/)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(searchBox(page)).toHaveValue("")
  await page.keyboard.press("Escape")
  await expect(searchBox(page)).toHaveCount(0)
  await expect(button).toBeFocused()

  await page.keyboard.press("Control+k")
  await expect(searchBox(page)).toBeFocused()
})

test("search leads to a setting and lights it up", async ({ page }) => {
  await page.goto("/")
  await search(page, "brightness")
  await expect(option(page, /^Brightness/)).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL("/settings#display-brightness")
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible()
  // the page draws it a little later
  await page.evaluate(() => {
    document
      .querySelector("main h1")!
      .insertAdjacentHTML(
        "afterend",
        '<div style="height:2000px"></div><div id="display-brightness"><button>Set it</button></div>'
      )
  })
  await expect(page.locator("#display-brightness")).toHaveAttribute("data-found", "")
  await expect(page.getByRole("button", { name: "Set it" })).toBeFocused()
  await expect(page.getByRole("button", { name: "Set it" })).toBeInViewport()
})

test("search opens pages and sources, and says what still needs a source", async ({ page }) => {
  await page.goto("/?mock=empty")
  await search(page, "spotify")
  await option(page, /^Spotify The music/).click()
  await expect(page).toHaveURL(/\/sources\/spotify$/)
  await expect(page.getByRole("main")).toBeFocused()
  await search(page, "rain")
  await option(page, /^Rain Set up Weather and sky first/).click()
  await expect(page).toHaveURL(/\/sources\/weather$/)
})

test("a change can be undone, with the button and with Ctrl+Z", async ({ page }) => {
  await page.goto("/")
  await expect(dock(page)).toBeVisible()
  const loop = await storedLoop(page, 1)

  await addWidget(page, "Uptime", 1)
  await expect(page.getByRole("status").getByText("Uptime added to Screen 2")).toBeAttached()
  await expect.poll(() => storedLoop(page, 1)).toEqual([...loop, "uptime"])
  await page.getByRole("button", { name: "Undo" }).click()
  await expect.poll(() => storedLoop(page, 1)).toEqual(loop)

  await addWidget(page, "Uptime", 1)
  await expect.poll(() => storedLoop(page, 1)).toEqual([...loop, "uptime"])
  await page.keyboard.press("Control+z")
  await expect.poll(() => storedLoop(page, 1)).toEqual(loop)
})

test("a change that fails says why and can be tried again", async ({ page }) => {
  await page.goto("/")
  await expect(dock(page)).toBeVisible()
  const loop = await storedLoop(page, 0)
  await search(page, "uptime")
  await option(page, /^Uptime/).click()
  await offline(page, true)
  await option(page, /^Add to Screen 1/).click()
  await expect(page.getByRole("alert").getByText("Not saved. RackScreen does not answer.")).toBeAttached()
  await offline(page, false)
  await page.getByRole("button", { name: "Try again" }).click()
  await expect.poll(() => storedLoop(page, 0)).toEqual([...loop, "uptime"])
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible()
})

test("the tray goes by itself, but not under the pointer", async ({ page }) => {
  await page.clock.install()
  await page.goto("/")
  await addWidget(page, "Uptime", 1)
  const undo = page.getByRole("button", { name: "Undo" })
  await expect(undo).toBeVisible()
  await expect.poll(() => storedLoop(page, 1)).toContain("uptime")
  await undo.hover()
  await page.clock.runFor(12_000)
  await expect(undo).toBeVisible()
  await page.mouse.move(10, 10)
  // the message itself: its way out is an animation, which the held clock holds up too
  const said = page.getByRole("status").getByText("Uptime added to Screen 2")
  await expect
    .poll(async () => {
      await page.clock.runFor(1000)
      return said.count()
    })
    .toBe(0)
})

for (const [name, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: PHONE }))
  test.describe(name, () => {
    test.use({ viewport })

    test("what plays is in the dock and stops there", async ({ page }) => {
      await page.goto("/")
      await search(page, "northern")
      await page.keyboard.press("Enter")
      const stop = page.getByRole("button", { name: "Stop Northern lights" })
      await expect(stop).toContainText(/\d+ s/)
      await expect(stop).toBeInViewport({ ratio: 1 })
      await stop.click()
      await expect(stop).toHaveCount(0)
    })

    test("a widget can be shown now", async ({ page }) => {
      await page.goto("/")
      await search(page, "weather")
      await page.keyboard.press("Enter")
      // the first choice is a screen that has it
      await expect(option(page, /^On Screen 2 for 30 s/)).toHaveAttribute("aria-selected", "true")
      await page.keyboard.press("Enter")
      await expect(page.getByRole("button", { name: "Stop Weather on Screen 2" })).toBeVisible()
    })

    test("the dock does not cover the end of a page", async ({ page }) => {
      await page.goto("/settings")
      await addWidget(page, "Uptime", 1)
      await expect(page.getByRole("button", { name: "Undo" })).toBeVisible()
      await page.evaluate(() => {
        document
          .querySelector("main h1")!
          .insertAdjacentHTML("afterend", '<div style="height:2000px"></div><button>The last one</button>')
        scrollTo(0, document.body.scrollHeight)
      })
      const last = (await page.getByRole("button", { name: "The last one" }).boundingBox())!
      const tray = (await page.getByRole("button", { name: "Undo" }).boundingBox())!
      expect(last.y + last.height).toBeLessThan(tray.y)
    })
  })
