import { dock, expect, PHONE, search, option, test, type Page } from "./app.ts"

interface Mock {
  state: { config: Record<string, Record<string, unknown>>; secretValues: Record<string, string> }
  places: { page: string; anchor: string }[]
}
const stored = (page: Page, block: string) =>
  page.evaluate((block) => (window as unknown as { __mock: Mock }).__mock.state.config[block], block)

const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true })
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const dialog = (page: Page) => page.getByRole("dialog")
const part = (page: Page, id: string) => page.locator(`section#${id}`)
const edge = (page: Page, name: "go to sleep" | "wake") =>
  page.getByRole("slider", { name: `The screens ${name}` })

async function open(page: Page, query = "") {
  await page.goto(`/settings${query}`)
  await expect(part(page, "display").getByRole("heading", { level: 2 })).toBeVisible()
  await expect(part(page, "access").getByRole("heading", { name: "Addresses" })).toBeVisible()
}
/** The page after a restart of the service: everyone was logged out. */
async function logIn(page: Page, password: string) {
  await expect(page.getByText("RackScreen restarted, so everyone has to log in again.")).toBeVisible({
    timeout: 15_000,
  })
  await page.getByRole("textbox", { name: "Password" }).fill(password)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible()
}

test("every setting that search knows is there, in every state", async ({ page }) => {
  await open(page)
  const places = (await page.evaluate(() => (window as unknown as { __mock: Mock }).__mock.places)).filter(
    (p) => p.page === "/settings"
  )
  expect(places.length).toBeGreaterThan(8)
  for (const query of ["", "?mock=empty", "?mock=stopped", "?mock=readonly", "?mock=nopassword"]) {
    await open(page, query)
    for (const { anchor } of places)
      await expect(page.locator(`[id="${anchor}"]`), `#${anchor} with "${query}"`).toHaveCount(1)
  }
})

test("search leads to a setting", async ({ page }) => {
  await page.goto("/")
  await search(page, "web password")
  await expect(option(page, /password/i).first()).toHaveAttribute("id", /setting:web\.password$/)
  await option(page, /password/i)
    .first()
    .click()
  await expect(page).toHaveURL("/settings#web-password")
  // it is far down the page
  await expect(page.locator("#web-password")).toBeInViewport()
  await expect(page.locator("#web-password").getByRole("button", { name: "Change" })).toBeFocused()
})

test.describe("display", () => {
  test("the brightness dims the disc, is saved and can be undone", async ({ page }) => {
    await open(page)
    const { brightness } = (await stored(page, "display")) as { brightness: number }
    const slider = page.getByRole("slider", { name: "Brightness" })
    await slider.focus()
    await page.keyboard.press("Home")
    await expect.poll(async () => (await stored(page, "display")).brightness).toBe(0.1)
    await expect(page.getByLabel("Screen 1 at 10% brightness")).toBeVisible()
    await undo(page).first().click()
    await expect.poll(async () => (await stored(page, "display")).brightness).toBe(brightness)
  })

  test("sleep follows the schedule, or is on or off", async ({ page }) => {
    await open(page)
    await page.getByRole("radio", { name: /^Asleep/ }).click()
    // at once, not when the Pi reports the next time
    await expect(page.getByRole("heading", { name: "The screens are asleep" })).toBeVisible({ timeout: 700 })
    await expect(page.getByText("You turned them down.", { exact: false })).toBeVisible()
    await page.getByRole("radio", { name: /^Awake/ }).click()
    await expect(page.getByRole("heading", { name: "The screens are awake" })).toBeVisible()
    await page.getByRole("radio", { name: /^Follow the schedule/ }).click()
    await expect(page.getByText(/^They (go to sleep|wake) at /)).toBeVisible()
  })

  test("stopped panels say so, and sleep cannot be chosen", async ({ page }) => {
    await open(page, "?mock=stopped")
    await expect(page.getByRole("heading", { name: "The screens are off" })).toBeVisible()
    await expect(page.getByRole("radio", { name: /^Asleep/ })).toBeDisabled()
  })
})

test.describe("the night", () => {
  test("is dragged by its edge, also over midnight", async ({ page }) => {
    await open(page)
    const before = (await stored(page, "night")) as { start: string; end: string }
    const track = (await page.getByRole("group", { name: /^The night on a line/ }).boundingBox())!
    const drag = async (name: "go to sleep" | "wake", hours: number) => {
      const box = (await edge(page, name).boundingBox())!
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + (track.width / 24) * hours, y, { steps: 8 })
      await page.mouse.up()
    }
    const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
    const target = (minutes(before.start) + 3 * 60) % 1440
    await drag("go to sleep", 3)
    await expect
      .poll(async () => Math.abs(minutes((await stored(page, "night")).start as string) - target))
      .toBeLessThanOrEqual(10)
    expect((await stored(page, "night")).end).toBe(before.end)
    await undo(page).first().click()
    await expect.poll(async () => (await stored(page, "night")).start).toBe(before.start)
  })

  test("goes over midnight by keys, as one change", async ({ page }) => {
    await open(page)
    const field = page.getByLabel("Asleep at", { exact: true })
    await field.fill("23:55")
    await field.press("Enter")
    await expect.poll(async () => (await stored(page, "night")).start).toBe("23:55")
    await edge(page, "go to sleep").focus()
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight")
    await expect(edge(page, "go to sleep")).toHaveAttribute("aria-valuetext", "00:10")
    expect((await stored(page, "night")).start).toBe("23:55")
    await expect.poll(async () => (await stored(page, "night")).start).toBe("00:10")
    await page.keyboard.press("PageUp")
    await page.keyboard.press("Escape")
    await expect(edge(page, "go to sleep")).toHaveAttribute("aria-valuetext", "00:10")
  })

  test("is typed, and a wrong time says what a right one is", async ({ page }) => {
    await open(page)
    const { end } = (await stored(page, "night")) as { end: string }
    const field = page.getByLabel("Awake at", { exact: true })
    await field.fill("25:00")
    await field.press("Enter")
    await expect(field).toHaveAttribute("aria-invalid", "true")
    expect((await stored(page, "night")).end).toBe(end)
    await field.fill("9:15")
    await field.press("Enter")
    await expect.poll(async () => (await stored(page, "night")).end).toBe("09:15")
    await expect(edge(page, "wake")).toHaveAttribute("aria-valuetext", "09:15")
  })

  test("can be off", async ({ page }) => {
    await open(page)
    await page.getByRole("switch", { name: "Sleep at night" }).click()
    await expect(page.getByText("The screens stay on all night")).toBeVisible()
    await expect(edge(page, "wake")).toHaveCount(0)
    await expect(page.getByLabel("Awake at", { exact: true })).toBeDisabled()
  })
})

test.describe("transitions", () => {
  test("a style, its direction and its length save themselves", async ({ page }) => {
    await open(page)
    const box = part(page, "transitions")
    await box.getByRole("radio", { name: "Slide" }).click()
    await expect.poll(async () => (await stored(page, "transitions")).style).toBe("slide")
    await box.getByRole("group", { name: "Direction" }).getByText("Up", { exact: true }).click()
    await expect.poll(async () => (await stored(page, "transitions")).direction).toBe("up")
    // a style without a direction does not keep the one of another
    await box.getByRole("radio", { name: "Crossfade" }).click()
    await expect.poll(() => stored(page, "transitions")).toMatchObject({ style: "crossfade", direction: "" })
    await expect(box.getByText("Crossfade has no direction.")).toBeVisible()
    await box.getByRole("radio", { name: "Random" }).click()
    await expect.poll(async () => (await stored(page, "transitions")).random).toBe(true)
    await undo(page).first().click()
    await expect.poll(async () => (await stored(page, "transitions")).random).toBe(false)
  })

  test("shows can have their own", async ({ page }) => {
    await open(page)
    const box = part(page, "transitions")
    await box.getByText("Its own style").click()
    await expect.poll(async () => (await stored(page, "transitions")).shows).toMatchObject({ secs: 0.4 })
    await box.getByText("The same", { exact: true }).click()
    await expect.poll(async () => (await stored(page, "transitions")).shows).toBeNull()
  })

  test("one is tried on the rack, unless the panels are off", async ({ page }) => {
    await open(page)
    await expect(button(page, "Try it on the rack")).toBeEnabled()
    await button(page, "Try it on the rack").click()
    await open(page, "?mock=stopped")
    await expect(button(page, "Try it on the rack")).toBeDisabled()
  })
})

/** What the previews show, as one text. */
const shown = () =>
  [...document.querySelectorAll<HTMLCanvasElement>("#transitions canvas")].map((el) => el.toDataURL()).join()
/** Whether they move, looked at over more than one whole round. */
const move = async (page: Page) => {
  const before = await page.evaluate(shown)
  return page.waitForFunction(`(${shown})() !== ${JSON.stringify(before)}`, null, { timeout: 2600 }).then(
    () => true,
    () => false
  )
}
test.describe("with less motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } })
  test("the previews stand still until they are asked to play", async ({ page }) => {
    await open(page)
    await part(page, "transitions").getByRole("radiogroup").scrollIntoViewIfNeeded()
    const blank = () => [...document.querySelectorAll("#transitions canvas")].length
    await expect.poll(() => page.evaluate(blank)).toBeGreaterThan(8)
    await page.waitForLoadState("networkidle")
    expect(await move(page)).toBe(false)
    await button(page, "Play them").click()
    expect(await move(page)).toBe(true)
    await button(page, "Stop them").click()
    await expect.poll(() => move(page)).toBe(false)
  })
})

test.describe("the password", () => {
  const SECRET = "correct-horse-battery"

  test("is set, and then it is needed", async ({ page }) => {
    await open(page, "?mock=nopassword")
    const box = part(page, "access")
    await expect(box.getByText("Anyone in your network can open and change this.")).toBeVisible()
    await button(page, "Set a password").click()
    await expect(box.getByText("Type a password first.")).toBeVisible()
    await box.getByRole("textbox", { name: "Password" }).fill(SECRET)
    await button(page, "Set a password").click()
    await expect(dialog(page)).toContainText("RackScreen restarts")
    await expect(dialog(page)).toContainText("You log in again with the new password.")
    expect(await page.content()).not.toContain(SECRET)
    await button(page, "Set and restart").click()
    await expect(
      page.getByText(/^RackScreen restarts\. This takes a few seconds\. Then you log in/).first()
    ).toBeVisible()
    await logIn(page, SECRET)
    await expect(box.getByText("The password is needed to get in.")).toBeVisible()
    await expect(undo(page)).toHaveCount(0)
    expect(await page.content()).not.toContain(SECRET)
    expect(await page.evaluate(() => JSON.stringify([location.href, history.state]))).not.toContain(SECRET)
  })

  test("is asked about before it goes, and nothing happens without a yes", async ({ page }) => {
    await open(page)
    await button(page, "Remove").click()
    await expect(dialog(page)).toContainText("Anyone in your network can then open this page")
    await page.keyboard.press("Escape")
    await expect(dialog(page)).toHaveCount(0)
    await expect(part(page, "access").getByText("The password is needed to get in.")).toBeVisible()
    await button(page, "Remove").click()
    await button(page, "Remove and restart").click()
    await expect(page.getByText(/^RackScreen restarts\. This takes a few seconds\.$/).first()).toBeVisible()
    await expect(
      part(page, "access").getByText("Anyone in your network can open and change this.")
    ).toBeVisible({
      timeout: 15_000,
    })
  })

  test("stays while the shutdown is armed", async ({ page }) => {
    await open(page, "?mock=armed")
    await expect(button(page, "Remove")).toBeDisabled()
    await expect(page.getByText(/cannot be removed while the automatic shutdown is armed/)).toBeVisible()
  })
})

test("an address shows its QR code", async ({ page }) => {
  await open(page)
  const box = part(page, "access")
  const codes = box.getByRole("button", { name: /^Show the QR code of / })
  await codes.nth(1).click()
  await expect(codes.nth(1)).toHaveAttribute("aria-pressed", "true")
  const url = (await codes.nth(1).getAttribute("aria-label"))!.replace("Show the QR code of ", "")
  await expect(box.getByRole("img", { name: `QR code of ${url}` })).toBeVisible()
})

test.describe("Tailscale", () => {
  const STATES: Record<string, string | RegExp> = {
    missing: "Tailscale is not on this Pi yet",
    nosudo: "sudo rackscreen tailscale-setup",
    setup: "Tailscale needs one more step",
    login: "Log in to put the Pi in your network",
    approve: "Somebody has to approve the Pi",
    running: /^\d+ of 6 other devices online$/,
    down: "This Pi, not connected",
    starting: "Connecting",
    unknown: "Tailscale does not say how it is",
    "running&alone": /^No other device yet\./,
    "running&unwell": /^Tailscale says: /,
  }
  test("says in every state what it is and what to do", async ({ page }) => {
    for (const [state, text] of Object.entries(STATES)) {
      await open(page, `?ts=${state}`)
      await expect(part(page, "tailscale").getByText(text).first(), state).toBeVisible()
    }
  })

  test("a setup goes on while another page is open", async ({ page }) => {
    await open(page, "?ts=missing")
    await button(page, "Install Tailscale").click()
    await expect(part(page, "tailscale").getByRole("status").first()).toBeVisible()
    await dock(page).getByRole("link", { name: "Home" }).click()
    await expect(part(page, "tailscale")).toHaveCount(0)
    await dock(page).getByRole("link", { name: "Settings" }).click()
    await expect(button(page, "Log in to Tailscale")).toBeVisible({ timeout: 20_000 })
  })

  test("logs in with a link, and out again", async ({ page }) => {
    await open(page, "?ts=login")
    const box = part(page, "tailscale")
    await button(page, "Log in to Tailscale").click()
    await expect(box.getByRole("img", { name: "QR code of the login at Tailscale" })).toBeVisible()
    await expect(box.getByText("This Pi, connected")).toBeVisible({ timeout: 20_000 })
    await button(page, "Log out of Tailscale").click()
    await button(page, "Log out").click()
    await expect(box.getByText("Log in to put the Pi in your network")).toBeVisible()
  })

  test("asks before SSH, and shares over HTTPS", async ({ page }) => {
    await open(page)
    const box = part(page, "tailscale")
    const ssh = box.getByRole("switch", { name: "SSH over Tailscale" })
    await ssh.click()
    await expect(dialog(page)).toContainText("Allow SSH over Tailscale?")
    await page.keyboard.press("Escape")
    await expect(ssh).not.toBeChecked()
    await ssh.click()
    await button(page, "Allow SSH").click()
    await expect(ssh).toBeChecked()
    await box.getByRole("switch", { name: "An address with HTTPS" }).click()
    await expect(box.getByRole("link", { name: "rackscreen.tail1234.ts.net" })).toBeVisible()
  })

  test("says where HTTPS is turned on, and that a password comes first", async ({ page }) => {
    await open(page, "?ts=running&nohttps")
    await part(page, "tailscale").getByRole("switch", { name: "An address with HTTPS" }).click()
    await expect(page.getByText(/^HTTPS is off in your Tailscale network\./)).toBeVisible()
    await open(page, "?mock=nopassword")
    await expect(part(page, "tailscale").getByText(/needs a password first/)).toBeVisible()
    await expect(page.getByRole("switch", { name: "SSH over Tailscale" })).toBeDisabled()
  })
})

test.describe("this Pi", () => {
  test("says how it is, in words", async ({ page }) => {
    await open(page)
    await expect(part(page, "this-pi").getByText("Everything about this Pi")).toBeVisible()
    await open(page, "?mock=undervolt")
    await expect(
      part(page, "this-pi")
        .getByText(/power supply/i)
        .first()
    ).toBeVisible()
    await open(page, "?mock=nosystem")
    await expect(part(page, "this-pi")).toBeVisible()
  })
})

test.describe("an update", () => {
  const start = async (page: Page, query: string) => {
    await open(page, query)
    await expect(part(page, "updates").getByText("Version 0.26.0 is ready")).toBeVisible()
    await button(page, "Update to 0.26.0").click()
    await expect(part(page, "updates").getByRole("status")).toHaveText(/^(Looking|Downloading)/)
  }

  test("goes on over the restart, and ends with the new version", async ({ page }) => {
    await start(page, "?mock=update")
    await logIn(page, "rackscreen")
    await expect(part(page, "updates").getByText("RackScreen is now 0.26.0")).toBeVisible()
    await expect(
      part(page, "updates")
        .getByRole("link", { name: /What is new/ })
        .first()
    ).toHaveAttribute("href", /v0\.26\.0$/)
  })

  test("that fails says why, and that the old one still runs", async ({ page }) => {
    await start(page, "?mock=update,updatefails")
    const box = part(page, "updates")
    await expect(box.getByText("The last update did not work")).toBeVisible({ timeout: 15_000 })
    await expect(box.getByText(/RackScreen 0\.25\.0 runs as before\./)).toBeVisible()
    await expect(button(page, "Try the update again")).toBeVisible()
  })

  test("that leaves the old version says so", async ({ page }) => {
    await start(page, "?mock=update,updatesame")
    await logIn(page, "rackscreen")
    await expect(part(page, "updates").getByText("The last update did not work")).toBeVisible()
  })

  test("is not offered when it cannot be", async ({ page }) => {
    await open(page, "?mock=norelease")
    await expect(page.getByText("The newest version is not known")).toBeVisible()
    await open(page, "?mock=noself")
    await expect(part(page, "updates").getByText("sudo rackscreen update")).toBeVisible()
    await expect(button(page, /^Update to/)).toHaveCount(0)
  })
})

test("the look is of this browser, and lasts", async ({ page }) => {
  await open(page)
  await page.getByRole("radio", { name: "Dark" }).click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark")
  await page.keyboard.press("ArrowRight")
  await expect(page.getByRole("radio", { name: "Like this device" })).toBeChecked()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
})

test("a config that cannot be written can still be read", async ({ page }) => {
  await open(page, "?mock=readonly")
  await expect(page.getByLabel("Asleep at", { exact: true })).toBeDisabled()
  await expect(page.getByRole("slider", { name: "Brightness" })).toHaveAttribute("aria-disabled", "true")
  await expect(button(page, "Change")).toBeDisabled()
  // sleep is not in the config
  await expect(page.getByRole("radio", { name: /^Asleep/ })).toBeEnabled()
})

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true })
  test("nothing is too wide or too small to touch", async ({ page }) => {
    await open(page, "?mock=update")
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0)
    const small = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "main button, main [role=radio], main [role=switch], main input"
        ),
      ]
        .filter((el) => el.offsetParent && !el.closest("p, [hidden]"))
        .map((el) => {
          const box = el.getBoundingClientRect()
          const after = getComputedStyle(el, "::after")
          const grown = after.content === "none" ? 0 : parseFloat(after.height) || 0
          const shell = el.closest("label, [role=group]")?.getBoundingClientRect().height ?? 0
          return { name: el.ariaLabel || el.textContent, height: Math.max(box.height, grown, shell) }
        })
        .filter((el) => el.height < 43.5)
    )
    expect(small).toEqual([])
  })
})
