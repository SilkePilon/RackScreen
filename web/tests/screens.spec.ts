import type { Locator } from "@playwright/test"

import { expect, PHONE, storedLoop, test, type Page } from "./app.ts"

const FIRST = ["cpu", "power-mix", "watts"]
const SECOND = ["weather", "rain", "renewable", "sun"]

const block = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name}, \\d`) })
const undo = (page: Page) => page.getByRole("button", { name: "Undo" })
const tray = (page: Page, text: string) => page.getByRole("status").getByText(text)
const said = (page: Page) => page.locator("[data-said]")
const inspector = (page: Page) => page.getByRole("dialog")

type Role = string | { role: string; secs?: number }
interface Mock {
  __mock: { state: { config: { screens: { cycle_secs: number; roles: Role[] }[] } } }
}
const entries = (page: Page, screen: number) =>
  page.evaluate((i) => (window as unknown as Mock).__mock.state.config.screens[i].roles, screen)
/** An edit from another browser, or in the file. */
const store = (page: Page, screen: number, roles: Role[]) =>
  page.evaluate(
    ([i, roles]) => {
      ;(window as unknown as Mock).__mock.state.config.screens[i as number].roles = roles as Role[]
    },
    [screen, roles] as const
  )

async function open(page: Page, url = "/screens") {
  await page.goto(url)
  await expect(page.locator("[data-block]").first()).toBeVisible()
}
const middle = async (it: Locator) => {
  const { x, y, width, height } = (await it.boundingBox())!
  return { x: x + width / 2, y: y + height / 2 }
}
async function pull(page: Page, it: Locator, dx: number, dy = 0) {
  const { x, y } = await middle(it)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 8 })
}
const left = async (it: Locator) => (await it.boundingBox())!.x

test.describe("with a mouse", () => {
  test("a drag moves a widget within its screen", async ({ page }) => {
    await open(page)
    await pull(page, block(page, "CPU"), 340)
    await page.mouse.up()
    await expect.poll(() => storedLoop(page, 0)).toEqual(["power-mix", "cpu", "watts"])
    await expect(tray(page, "CPU now comes after Power mix")).toBeVisible()
    await expect
      .poll(async () => (await left(block(page, "Power mix"))) < (await left(block(page, "CPU"))))
      .toBe(true)
    // the click at the end of the drag does not open it
    await expect(inspector(page)).toHaveCount(0)
  })

  test("a drag to another screen is one change, and one undo puts both back", async ({ page }) => {
    await open(page)
    const [from, to] = [await middle(block(page, "CPU")), await middle(block(page, "Rain"))]
    await pull(page, block(page, "CPU"), to.x - from.x, to.y - from.y)
    await page.mouse.up()
    await expect.poll(() => storedLoop(page, 0)).toEqual(["power-mix", "watts"])
    expect(await storedLoop(page, 1)).toEqual(["weather", "cpu", "rain", "renewable", "sun"])
    await expect(tray(page, "CPU moved to Screen 2")).toBeVisible()
    await undo(page).click()
    await expect.poll(() => storedLoop(page, 0)).toEqual(FIRST)
    expect(await storedLoop(page, 1)).toEqual(SECOND)
    // a widget that follows its screen still does
    expect((await entries(page, 0))[0]).toBe("cpu")
  })

  test("the edge changes the time in steps, and undo gives it back", async ({ page }) => {
    await open(page)
    const { width } = (await block(page, "Power mix").boundingBox())!
    const second = (width + 4) / 30
    await pull(page, block(page, "Power mix").locator("[data-hand=size]"), second * 11)
    await expect(block(page, "Power mix").locator("[data-always]")).toHaveText("40\u00a0s")
    await page.mouse.up()
    await expect.poll(() => entries(page, 0)).toContainEqual({ role: "power-mix", secs: 40 })
    await undo(page).click()
    await expect.poll(() => entries(page, 0)).toContainEqual({ role: "power-mix", secs: 30 })
  })

  test("a time stays between 3 and 300 seconds", async ({ page }) => {
    await open(page)
    await pull(page, block(page, "CPU").locator("[data-hand=size]"), -400)
    await page.mouse.up()
    await expect.poll(() => entries(page, 0)).toContainEqual({ role: "cpu", secs: 3 })
    await expect(block(page, "CPU")).toHaveAccessibleName(/^CPU, 3 seconds/)
  })

  test("Escape puts it back", async ({ page }) => {
    await open(page)
    const before = await left(block(page, "CPU"))
    await pull(page, block(page, "CPU"), 340, 90)
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await expect.poll(() => left(block(page, "CPU"))).toBeCloseTo(before, 0)
    expect(await storedLoop(page, 0)).toEqual(FIRST)
    await expect(undo(page)).toHaveCount(0)
    await expect(inspector(page)).toHaveCount(0)
  })

  test("the last widget of a screen stays", async ({ page }) => {
    await open(page, "/screens?mock=empty")
    const loops = [await storedLoop(page, 0), await storedLoop(page, 1)]
    await pull(page, page.locator("[data-block]").first(), 200, 88)
    await expect(page.locator("[data-block] [data-always]")).toHaveText("Screen 1 needs one widget")
    await page.mouse.up()
    await expect(page.getByRole("status").getByText("Screen 1 needs one widget")).toBeVisible()
    expect([await storedLoop(page, 0), await storedLoop(page, 1)]).toEqual(loops)
  })

  test("a drag goes on while the config and the reports change", async ({ page }) => {
    await open(page)
    const { x, y } = await middle(block(page, "Watts"))
    await pull(page, block(page, "Watts"), 0, 88)
    await store(page, 0, ["cpu", "moon", { role: "power-mix", secs: 30 }, "watts"])
    await expect(block(page, "Moon")).toBeVisible({ timeout: 5000 })
    await expect(block(page, "Watts")).toHaveAttribute("data-lifted", "pointer")
    expect(Math.abs((await middle(block(page, "Watts"))).x - x)).toBeLessThan(2)
    await page.mouse.move(x, y + 180, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => storedLoop(page, 0)).toEqual(["cpu", "moon", "power-mix"])
    expect(await storedLoop(page, 2)).toContain("watts")
  })

  test("a drag ends wherever it is let go, also after the loop was put in another order", async ({
    page,
  }) => {
    await open(page)
    await pull(page, block(page, "CPU"), 40)
    // the page takes the block out and puts it back, and with that it loses the pointer
    await store(page, 0, ["power-mix", "cpu", "watts"])
    await expect(block(page, "CPU")).toHaveAccessibleName(/Screen 1, 2 of 3/)
    await page.mouse.move(700, 20, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator("[data-busy]")).toHaveCount(0)

    const dropped = ["power-mix", "watts", "cpu"]
    await expect.poll(() => storedLoop(page, 0)).toEqual(dropped)
    const [from, to] = [await middle(block(page, "Rain")), await middle(block(page, "Sun"))]
    await pull(page, block(page, "Rain"), to.x - from.x + 60)
    await page.mouse.up()
    await expect.poll(() => storedLoop(page, 1)).toEqual(["weather", "renewable", "sun", "rain"])
    expect(await storedLoop(page, 0)).toEqual(dropped)
  })

  test("the page comes along near its edge", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 560 })
    await open(page)
    const { x, y } = await middle(block(page, "CPU"))
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 20, 440, { steps: 6 })
    await expect(page.locator("#screen-4[data-target]")).toBeVisible({ timeout: 5000 })
    await page.mouse.up()
    await expect.poll(() => storedLoop(page, 3)).toContain("cpu")
  })

  test("a widget that is taken out elsewhere ends the drag", async ({ page }) => {
    await open(page)
    await pull(page, block(page, "Watts"), 40, 88)
    await store(page, 0, ["cpu", "power-mix"])
    await expect(block(page, "Watts")).toHaveCount(0, { timeout: 5000 })
    await page.mouse.up()
    expect(await storedLoop(page, 0)).toEqual(["cpu", "power-mix"])
    expect(await storedLoop(page, 1)).toEqual(SECOND)
  })
})

test("the details set the time, the screen and what goes", async ({ page }) => {
  await open(page)
  await block(page, "Renewable").click()
  await expect(inspector(page).getByText("Follows the time of Screen 2")).toBeVisible()
  const field = inspector(page).getByRole("spinbutton", { name: "Time on the screen" })
  await field.fill("17")
  await field.press("Enter")
  await expect.poll(() => entries(page, 1)).toContainEqual({ role: "renewable", secs: 17 })
  await inspector(page)
    .getByRole("button", { name: /^Use the time of Screen 2/ })
    .click()
  await expect.poll(() => entries(page, 1)).toContain("renewable")
  await inspector(page).getByRole("button", { name: "3", exact: true }).click()
  await expect.poll(() => storedLoop(page, 2)).toContain("renewable")
  await inspector(page).getByRole("button", { name: "Remove widget" }).click()
  await expect.poll(() => storedLoop(page, 2)).not.toContain("renewable")
  await expect(inspector(page)).toHaveCount(0)
  await undo(page).click()
  await expect.poll(() => storedLoop(page, 2)).toContain("renewable")
})

test("the time in the details is kept when they close at once", async ({ page }) => {
  await open(page)
  await block(page, "Watts").click()
  await inspector(page)
    .getByRole("button", { name: /increase/i })
    .click()
  await page.keyboard.press("Escape")
  await expect(inspector(page)).toHaveCount(0)
  await expect.poll(() => entries(page, 0)).toContainEqual({ role: "watts", secs: 16 })
  await expect(block(page, "Watts")).toBeFocused()
})

test("a widget is added at the end of its screen", async ({ page }) => {
  await open(page)
  await page.getByRole("button", { name: "Add a widget to Screen 3" }).click()
  await page.getByRole("dialog", { name: "Add to Screen 3" }).getByRole("button", { name: /^Moon/ }).click()
  await expect.poll(async () => (await storedLoop(page, 2)).at(-1)).toBe("moon")
  await expect(tray(page, "Moon added to Screen 3")).toBeVisible()
  await expect(block(page, "Moon")).toBeInViewport()
  await undo(page).click()
  await expect(block(page, "Moon")).toHaveCount(0)
})

test("a widget that takes the place of its button gets the focus", async ({ page }) => {
  await open(page, "/screens?mock=empty")
  await page.getByRole("button", { name: "Add a widget" }).first().focus()
  await page.keyboard.press("Enter")
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Storage/ })
    .click()
  await expect(block(page, "Storage")).toBeFocused()
})

test("the time of a screen is for the widgets without their own", async ({ page }) => {
  await open(page)
  await page.getByRole("button", { name: "Screen 1, seconds per widget" }).click()
  const field = page.getByRole("dialog").getByRole("spinbutton", { name: "Seconds per widget" })
  await field.fill("20")
  await field.press("Enter")
  await expect(block(page, "CPU")).toHaveAccessibleName(/^CPU, 20 seconds/)
  await expect(block(page, "Power mix")).toHaveAccessibleName(/^Power mix, 30 seconds/)
  expect(await entries(page, 0)).toEqual(["cpu", { role: "power-mix", secs: 30 }, "watts"])
})

test.describe("with the keys", () => {
  test("the arrows go to every widget", async ({ page }) => {
    await open(page)
    await block(page, "CPU").focus()
    await page.keyboard.press("ArrowRight")
    await expect(block(page, "Power mix")).toBeFocused()
    await page.keyboard.press("End")
    await expect(block(page, "Watts")).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(block(page, "Sun")).toBeFocused()
    await page.keyboard.press("Home")
    await expect(block(page, "Weather")).toBeFocused()
    await expect(page.locator("[data-block][tabindex='0']")).toHaveCount(1)
  })

  test("Space picks up, the arrows move, Space puts down", async ({ page }) => {
    await open(page)
    await block(page, "CPU").focus()
    await page.keyboard.press("Space")
    await expect(said(page)).toContainText("CPU picked up")
    await page.keyboard.press("ArrowRight")
    await expect(said(page)).toHaveText("Place 2 of 3 on Screen 1")
    await page.keyboard.press("ArrowDown")
    await expect(said(page)).toContainText("on Screen 2")
    expect(await storedLoop(page, 0)).toEqual(FIRST)
    await page.keyboard.press("Space")
    await expect.poll(() => storedLoop(page, 0)).toEqual(["power-mix", "watts"])
    expect(await storedLoop(page, 1)).toContain("cpu")
    await expect(block(page, "CPU")).toBeFocused()
    await expect(inspector(page)).toHaveCount(0)
    await undo(page).click()
    await expect.poll(() => storedLoop(page, 0)).toEqual(FIRST)
  })

  test("Escape puts back what the keys picked up", async ({ page }) => {
    await open(page)
    await block(page, "CPU").focus()
    await page.keyboard.press("Space")
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Escape")
    await expect(said(page)).toHaveText("CPU is back where it was")
    await expect(block(page, "CPU")).toBeFocused()
    expect(await storedLoop(page, 0)).toEqual(FIRST)
  })

  test("Shift with an arrow changes the time, as one step back", async ({ page }) => {
    await open(page)
    await block(page, "CPU").focus()
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight")
    await expect(said(page)).toHaveText("30 seconds")
    await expect.poll(() => entries(page, 0)).toContainEqual({ role: "cpu", secs: 30 })
    await undo(page).click()
    await expect.poll(() => entries(page, 0)).toContain("cpu")
  })

  test("Delete removes and Plus adds after, with the focus on a widget", async ({ page }) => {
    await open(page)
    await block(page, "Rain").focus()
    await page.keyboard.press("Delete")
    await expect.poll(() => storedLoop(page, 1)).toEqual(["weather", "renewable", "sun"])
    await expect(block(page, "Renewable")).toBeFocused()
    await page.keyboard.press("+")
    await page.getByRole("dialog", { name: "Add to Screen 2" }).getByRole("button", { name: /^Moon/ }).click()
    await expect.poll(() => storedLoop(page, 1)).toEqual(["weather", "renewable", "moon", "sun"])
    await expect(page.locator("[data-block]:focus")).toHaveCount(1)
  })

  test("Delete leaves the last one", async ({ page }) => {
    await open(page, "/screens?mock=empty")
    await page.locator("[data-block]").nth(1).focus()
    await page.keyboard.press("Delete")
    await expect(page.getByRole("status").getByText("Screen 2 needs one widget")).toBeVisible()
    expect(await storedLoop(page, 1)).toHaveLength(1)
  })
})

test("a widget that cannot show says why and leads to its source", async ({ page }) => {
  await open(page)
  const sen = page.locator("[data-lack=passed]")
  await expect(sen).toHaveCount(1)
  await sen.click()
  await inspector(page).getByRole("link", { name: "Open Sen" }).click()
  await expect(page).toHaveURL(/\/sources\/sen/)
})

test("every screen has its own marker, which moves on by itself", async ({ page }) => {
  await open(page)
  const markers = page.locator("[data-marker]")
  await expect(markers).toHaveCount(4)
  const at = () =>
    markers.evaluateAll((all) => all.map((m) => new DOMMatrix(getComputedStyle(m).transform).m41))
  const before = await at()
  await expect.poll(async () => (await at()).some((x, i) => x > before[i] + 2)).toBe(true)
  const lefts = await markers.evaluateAll((all) => all.map((m) => Math.round(m.getBoundingClientRect().left)))
  expect(new Set(lefts).size).toBeGreaterThan(1)
})

test("stopped panels have no markers, and the loops can still change", async ({ page }) => {
  await open(page, "/screens?mock=stopped")
  await expect(page.locator("[data-marker]")).toHaveCount(0)
  await block(page, "Rain").focus()
  await page.keyboard.press("Delete")
  await expect.poll(() => storedLoop(page, 1)).not.toContain("rain")
})

test("a config that cannot be written can be looked at", async ({ page }) => {
  await open(page, "/screens?mock=readonly")
  await expect(page.locator("[data-hand]")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Add a widget/ })).toHaveCount(0)
  await pull(page, block(page, "CPU"), 300)
  await page.mouse.up()
  expect(await storedLoop(page, 0)).toEqual(FIRST)
  await page.keyboard.press("Escape")
  await block(page, "Weather").click()
  await expect(inspector(page).getByRole("spinbutton", { name: "Time on the screen" })).toBeDisabled()
  await expect(inspector(page).getByRole("button", { name: "Remove widget" })).toHaveCount(0)
})

test("a long loop scrolls on the board, not the page", async ({ page }) => {
  await open(page)
  await store(page, 0, [
    { role: "cpu", secs: 3 },
    { role: "moon", secs: 300 },
    ...["mem", "watts", "pods", "sun", "net", "iss", "music", "rain", "weather", "health", "renewable"],
    { role: "power-mix", secs: 300 },
  ])
  await expect(block(page, "Moon")).toBeVisible({ timeout: 5000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1440)
  await block(page, "Moon").focus()
  await page.keyboard.press("End")
  await expect(block(page, "Power mix").first()).toBeInViewport()
})

for (const [id, focused] of [
  ["screen-3", "Screen 3, seconds per widget"],
  ["screens-cycle-secs", "Screen 1, seconds per widget"],
  ["screens-roles", "CPU, 15 seconds"],
])
  test(`a link to ${id} arrives there`, async ({ page }) => {
    await page.goto(`/screens#${id}`)
    await expect(page.getByRole("button", { name: focused })).toBeFocused()
  })

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true })

  const finger = async (page: Page) => {
    const client = await page.context().newCDPSession(page)
    return (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
      client.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] })
  }
  const scrolled = (page: Page) => page.evaluate(() => Math.round(scrollY))

  test("one screen at a time, chosen by its disc or the address", async ({ page }) => {
    await open(page, "/screens#screen-2")
    await expect(page.getByRole("tab", { name: "Screen 2" })).toHaveAttribute("aria-selected", "true")
    await expect(page.locator("[data-block]")).toHaveCount(4)
    await page.getByRole("tab", { name: "Screen 1" }).tap()
    await expect(page.locator("[data-block]")).toHaveCount(3)
    await expect(page.locator("[data-marker]")).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(PHONE.width)
  })

  test("the grip moves at once, and the page stays", async ({ page }) => {
    await open(page)
    const touch = await finger(page)
    const { x, y } = await middle(block(page, "CPU").locator("[data-hand=move]"))
    const to = await middle(block(page, "Power mix"))
    await touch("touchStart", x, y)
    for (let i = 1; i <= 8; i++) await touch("touchMove", x, y + ((to.y + 40 - y) * i) / 8)
    await touch("touchEnd")
    await expect.poll(() => storedLoop(page, 0)).toEqual(["power-mix", "cpu", "watts"])
    expect(await scrolled(page)).toBe(0)
  })

  test("a swipe over a widget scrolls, a hold picks it up", async ({ page }) => {
    await open(page)
    const touch = await finger(page)
    const { x, y } = await middle(block(page, "Power mix"))
    await touch("touchStart", x, y)
    for (let i = 1; i <= 10; i++) await touch("touchMove", x, y - i * 14)
    await touch("touchEnd")
    await expect.poll(() => scrolled(page)).toBeGreaterThan(40)
    await expect
      .poll(async () => {
        const y = await scrolled(page)
        await page.waitForTimeout(100)
        return (await scrolled(page)) - y
      })
      .toBe(0)
    expect(await storedLoop(page, 0)).toEqual(FIRST)

    const at = await middle(block(page, "Watts"))
    await touch("touchStart", at.x, at.y)
    await expect(block(page, "Watts")).toHaveAttribute("data-lifted", "pointer")
    const before = await scrolled(page)
    for (let i = 1; i <= 10; i++) await touch("touchMove", at.x, at.y - i * 20)
    expect(Math.abs((await scrolled(page)) - before)).toBeLessThan(2)
    await touch("touchEnd")
    await expect.poll(() => storedLoop(page, 0)).toEqual(["cpu", "watts", "power-mix"])
    await expect(inspector(page)).toHaveCount(0)
  })

  test("a tap opens the details from below", async ({ page }) => {
    await open(page)
    await block(page, "CPU").tap()
    await expect(inspector(page).getByRole("heading", { name: "CPU" })).toBeVisible()
    await inspector(page).getByRole("button", { name: "4", exact: true }).tap()
    await expect.poll(() => storedLoop(page, 3)).toContain("cpu")
  })
})
