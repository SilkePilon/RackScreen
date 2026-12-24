import { expect, dock, option, PHONE, search, test, type Page } from "./app.ts"

interface Mock {
  state: {
    config: Record<string, unknown> & {
      screens: Record<string, unknown>[]
      display: Record<string, unknown>
      thresholds: Record<string, number>
      web: { port: number; bind: string }
    }
    secretValues: Record<string, string>
  }
  places: { page: string; anchor: string }[]
}
const HERE = "/settings/advanced"
const config = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mock: Mock }).__mock.state.config)
const setSecret = (page: Page, path: string, value: string) =>
  page.evaluate(
    ([path, value]) => {
      ;(window as unknown as { __mock: Mock }).__mock.state.secretValues[path] = value
    },
    [path, value]
  )
const secret = (page: Page, path: string) =>
  page.evaluate((path) => (window as unknown as { __mock: Mock }).__mock.state.secretValues[path], path)

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })
const dialog = (page: Page) => page.getByRole("dialog")
const waiting = (page: Page) => page.getByRole("region", { name: "Not saved yet" })
const undo = (page: Page) => button(page, "Undo")

async function open(page: Page, tab: string, query = "") {
  await page.goto(`${HERE}/${tab}${query}`)
  await expect(page.getByRole("heading", { level: 1, name: "Advanced" })).toBeVisible()
  await expect(page.getByRole("tabpanel")).toBeVisible()
}

test("every setting that search knows is there, in every state", async ({ page }) => {
  test.slow()
  await open(page, "calibration")
  const places = (await page.evaluate(() => (window as unknown as { __mock: Mock }).__mock.places)).filter(
    (p) => p.page.startsWith(HERE)
  )
  expect(places.length).toBeGreaterThan(14)
  const tabs = new Set(places.map((p) => p.page))
  expect(tabs.size).toBe(4)
  for (const query of ["", "?mock=empty", "?mock=stopped", "?mock=readonly", "?mock=wrongpins"])
    for (const tab of tabs) {
      await open(page, tab.slice(HERE.length + 1), query)
      for (const { anchor } of places.filter((p) => p.page === tab))
        await expect(page.locator(`[id="${anchor}"]`), `${tab}#${anchor} with "${query}"`).toHaveCount(1)
    }
})

test("search leads to the tab of a setting", async ({ page }) => {
  await page.goto("/")
  await search(page, "frames a second")
  await option(page, /frames/i)
    .first()
    .click()
  await expect(page).toHaveURL(`${HERE}/rendering#display-fps`)
  await expect(page.locator("#display-fps")).toBeInViewport()
})

test("every tab has its own address, also for the keys", async ({ page }) => {
  await page.goto(HERE)
  await expect(page).toHaveURL(`${HERE}/calibration`)
  await page.getByRole("tab", { name: "Calibration" }).focus()
  await page.keyboard.press("ArrowRight")
  await expect(page).toHaveURL(`${HERE}/rendering`)
  await page.goBack()
  await expect(page.getByRole("tab", { name: "Calibration" })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("link", { name: "Back to Settings" }).click()
  await expect(page).toHaveURL("/settings")
})

test.describe("calibration", () => {
  const rotation = (page: Page, screen: number) => page.getByRole("group", { name: "Rotation" }).nth(screen)

  test("changes wait together, and one restart saves them", async ({ page }) => {
    await open(page, "calibration")
    const [first, second] = (await config(page)).screens
    const to = first.rotate === 90 ? 180 : 90
    await rotation(page, 0).getByText(`${to}°`, { exact: true }).click()
    await expect(waiting(page)).toContainText("1 change not saved")
    await page.getByRole("switch", { name: "Mirror" }).nth(1).click()
    await expect(waiting(page)).toContainText("2 changes not saved")
    await expect(waiting(page)).toContainText(
      "The panels restart, so the screens are dark for a few seconds."
    )
    expect((await config(page)).screens[0].rotate).toBe(first.rotate)
    // the picture turns before it is saved
    await expect(page.getByRole("img", { name: `Screen 1, turned ${to} degrees` })).toBeVisible()
    // they stay over tabs
    await page.getByRole("tab", { name: "Thresholds" }).click()
    await expect(waiting(page)).toBeVisible()
    await button(page, "Save and restart the panels").click()
    await expect(waiting(page)).toHaveCount(0)
    await expect
      .poll(async () => {
        const { screens } = await config(page)
        return [screens[0].rotate, screens[1].hflip]
      })
      .toEqual([to, !second.hflip])
  })

  test("a change back leaves nothing to save", async ({ page }) => {
    await open(page, "calibration")
    const mirror = page.getByRole("switch", { name: "Mirror" }).first()
    await mirror.click()
    await expect(waiting(page)).toBeVisible()
    await mirror.click()
    await expect(waiting(page)).toHaveCount(0)
  })

  test("pins that cannot work are told, and not saved", async ({ page }) => {
    await open(page, "calibration")
    const dc = page.getByLabel("DC pin").first()
    await dc.fill("11")
    await dc.press("Enter")
    await expect(page.getByText("GPIO 11 carries the clock of SPI 0.")).toBeVisible()
    await expect(waiting(page)).toContainText("Correct the wiring of Screen 1 first.")
    await expect(button(page, "Save and restart the panels")).toBeDisabled()
    await button(page, "Discard").click()
    await expect(page.getByText("GPIO 11 carries the clock of SPI 0.")).toHaveCount(0)
    expect((await config(page)).screens[0].dc).not.toBe(11)
  })

  test("two screens on the same pin are both told, when the Pi has it so", async ({ page }) => {
    await open(page, "calibration", "?mock=wrongpins")
    await expect(page.getByText(/^GPIO \d+ is also the DC pin of Screen/)).toHaveCount(2)
  })

  test("the test pattern goes on and off", async ({ page }) => {
    await open(page, "calibration")
    await button(page, "Test pattern").click()
    await expect(page.getByText("It stops by itself after 10 minutes.")).toBeVisible()
    await expect(button(page, "Which screen is which")).toBeDisabled()
    await button(page, "Stop the test pattern").click()
    await expect(button(page, "Test pattern")).toBeVisible()
    await button(page, "Which screen is which").click()
    await open(page, "calibration", "?mock=stopped")
    await expect(button(page, "Test pattern")).toBeDisabled()
  })

  test("leaving with something unsaved asks first", async ({ page }) => {
    await open(page, "calibration")
    await page.getByRole("switch", { name: "Mirror" }).first().click()
    await dock(page).getByRole("link", { name: "Home" }).click()
    await expect(dialog(page)).toContainText("Leave without saving?")
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL(`${HERE}/calibration`)
    await expect(waiting(page)).toBeVisible()
    await dock(page).getByRole("link", { name: "Home" }).click()
    await button(page, "Leave").click()
    await expect(page).toHaveURL("/")
    await page.goBack()
    await expect(waiting(page)).toHaveCount(0)
  })
})

test("rendering: the frame rate waits, one at a time does not", async ({ page }) => {
  await open(page, "rendering")
  await expect(page.getByLabel("How long a picture takes, for each screen")).toBeVisible()
  const before = (await config(page)).display
  await page.getByRole("switch", { name: "Change one screen at a time" }).click()
  await expect.poll(async () => (await config(page)).display.one_at_a_time).toBe(!before.one_at_a_time)
  await expect(waiting(page)).toHaveCount(0)
  await page.getByRole("slider", { name: "Frames a second" }).focus()
  await page.keyboard.press("Home")
  await expect(waiting(page)).toContainText("1 change not saved")
  expect((await config(page)).display.fps).toBe(before.fps)
  await button(page, "Save and restart the panels").click()
  await expect.poll(async () => (await config(page)).display.fps).toBe(1)
})

test("thresholds: what changes is told, saved and undone", async ({ page }) => {
  await open(page, "thresholds")
  const { hot_cpu } = (await config(page)).thresholds
  await page.getByRole("slider").first().focus()
  await page.keyboard.press("Home")
  await expect(page.getByText("From 1% the CPU widget turns amber and says High load.")).toBeVisible()
  await expect.poll(async () => (await config(page)).thresholds.hot_cpu).toBe(1)
  await undo(page).first().click()
  await expect.poll(async () => (await config(page)).thresholds.hot_cpu).toBe(hot_cpu)
})

test.describe("the web address", () => {
  const port = async (page: Page, value: string) => {
    await page.getByLabel("Port").fill(value)
    await page.getByLabel("Port").press("Enter")
  }

  test("a port that is taken stays on the page, and nothing moves", async ({ page }) => {
    await open(page, "configuration")
    await port(page, "99999")
    await expect(page.getByText("A port goes from 1 to 65535.")).toBeVisible()
    await port(page, "3493")
    await button(page, "Save and restart").click()
    await button(page, "Move and restart").click()
    await expect(page.getByRole("tabpanel").getByRole("alert").filter({ hasText: "3493" })).toBeVisible()
    expect((await config(page)).web.port).toBe(8740)
  })

  test("a new port says where the page goes, and leads there", async ({ page }) => {
    await open(page, "configuration")
    await port(page, "9000")
    await expect(page.getByText(/then answers at http:\/\/localhost:9000/)).toBeVisible()
    await button(page, "Save and restart").click()
    await expect(dialog(page)).toContainText("This page goes there by itself. You log in again there.")
    const there = page.waitForRequest((r) => r.url().startsWith("http://localhost:9000/"), {
      timeout: 20_000,
    })
    await page.route("http://localhost:9000/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<h1>The new address</h1>" })
    )
    await button(page, "Move and restart").click()
    await there
  })

  test("an address that shuts you out is told before, and explained after", async ({ page, baseURL }) => {
    await page.route("http://10.9.9.9/**", async (route) => {
      const url = route.request().url().replace("http://10.9.9.9", baseURL!)
      await route.fulfill({ response: await route.fetch({ url }) })
    })
    await page.goto(`http://10.9.9.9${HERE}/configuration`)
    await page.getByRole("radio", { name: /^Only the Pi itself/ }).click()
    await button(page, "Save and restart").click()
    await expect(dialog(page)).toContainText("you cannot use it here any more")
    await expect(dialog(page)).toContainText("/etc/rackscreen/config.yaml")
    await button(page, "Move and restart").click()
    await expect(
      page.getByText(/^RackScreen now answers only in a browser on the Pi itself\./).first()
    ).toBeVisible({
      timeout: 15_000,
    })
  })
})

test.describe("the config file", () => {
  const TOKEN = "ghp_0nlyTheP1Kn0wsThis"
  const editor = (page: Page) => page.locator(".cm-content")
  const upload = (page: Page, text: string, name = "other.yaml") =>
    page
      .getByLabel("A config file")
      .setInputFiles({ name, mimeType: "application/yaml", buffer: Buffer.from(text) })
  /** The file as the Pi has it, in full. */
  const file = (page: Page) =>
    page.evaluate(async () => ((await (await fetch("/api/config/yaml")).json()) as { yaml: string }).yaml)
  /** Starts elsewhere, so the token is there before the file is read. */
  async function start(page: Page) {
    await open(page, "calibration")
    await setSecret(page, "github.token", TOKEN)
    await page.getByRole("tab", { name: "Configuration" }).click()
    await expect(editor(page)).toBeVisible()
    // the addresses of the Pi come in above it, and move it
    await expect(page.getByRole("radio", { name: /^Only 192\.168/ }).first()).toBeVisible()
  }
  /** Writes over the last sign of the line. */
  async function edit(page: Page, line: string, text: string) {
    const at = (await file(page)).split("\n").findIndex((l) => l.trim().startsWith(line))
    await editor(page).focus()
    await page.keyboard.press("Control+Home")
    for (let i = 0; i < at; i++) await page.keyboard.press("ArrowDown")
    await page.keyboard.press("End")
    await page.keyboard.press("Backspace")
    await page.keyboard.insertText(text)
  }

  test("shows dots for the secrets, and saves the real ones", async ({ page }) => {
    await start(page)
    expect(await file(page)).toContain(TOKEN)
    await editor(page).click()
    // walk through the whole file: only what is in view is in the page
    for (let i = 0; i < 12; i++) {
      expect(await page.content()).not.toContain(TOKEN)
      await page.keyboard.press("PageDown")
    }
    await page.keyboard.press("Control+Home")
    await page.keyboard.insertText("# a comment\n")
    await page.keyboard.press("Control+End")
    const { hot_cpu } = (await config(page)).thresholds
    await upload(page, (await file(page)).replace(`hot_cpu: ${hot_cpu}`, "hot_cpu: 55"))
    await expect(dialog(page)).toContainText("1 setting will change")
    expect(await page.content()).not.toContain(TOKEN)
    await button(page, "Save").click()
    await expect(dialog(page)).toHaveCount(0)
    expect((await config(page)).thresholds.hot_cpu).toBe(55)
    expect(await secret(page, "github.token")).toBe(TOKEN)
    await expect(undo(page)).toHaveCount(0)
    expect(await page.content()).not.toContain(TOKEN)
  })

  test("an edit is saved with the dots put back", async ({ page }) => {
    await start(page)
    const { brightness } = (await config(page)).display
    await edit(page, "brightness:", "3")
    await button(page, "Look at the changes").click()
    await expect(dialog(page)).toContainText("1 setting will change")
    await expect(dialog(page)).toContainText("Brightness")
    await button(page, "Save").click()
    await expect.poll(async () => (await config(page)).display.brightness).not.toBe(brightness)
    expect(await secret(page, "github.token")).toBe(TOKEN)
    expect(await secret(page, "web.password")).toBe("rackscreen")
  })

  test("a mistake is told with its line", async ({ page }) => {
    await start(page)
    await editor(page).click()
    await page.keyboard.press("Control+End")
    await page.keyboard.insertText("\nbad: [\n")
    await button(page, "Check it").click()
    await expect(page.getByText(/^Line \d+: /)).toBeVisible()
    await button(page, "Look at the changes").click()
    await expect(dialog(page)).toHaveCount(0)
    await button(page, "Undo my changes").click()
    await button(page, "Check it").click()
    await expect(page.getByText("This works.", { exact: true })).toBeVisible()
  })

  test("an upload that takes secrets away says so, and can be left", async ({ page }) => {
    await start(page)
    const before = await config(page)
    const without = (await file(page)).replace(new RegExp(`token: ['"]?${TOKEN}['"]?`), 'token: ""')
    await upload(page, without)
    await expect(dialog(page)).toContainText("1 password or token will be gone")
    await button(page, "Do not save").click()
    expect(await config(page)).toEqual(before)
    expect(await secret(page, "github.token")).toBe(TOKEN)
    await upload(page, "screens: 4")
    await expect(dialog(page)).toHaveCount(0)
    await expect(page.locator("[role=status]").filter({ hasText: /./ }).last()).toBeVisible()
  })

  test("asks what a file does to the shutdown while the power is out", async ({ page }) => {
    await page.goto("/settings/advanced/configuration?mock=battery,armed")
    await expect(editor(page)).toBeVisible()
    const power = async () =>
      (await config(page)).power as { triggers: { on_battery: { enabled: boolean; secs: number } } }
    const { on_battery } = (await power()).triggers
    const next = (await file(page)).replace(
      new RegExp(`(on_battery:\\n\\s+enabled: true\\n\\s+secs: )${on_battery.secs}`),
      "$130"
    )
    await upload(page, next)
    const review = page.getByRole("dialog", { name: "1 setting will change" })
    const question = page.getByRole("dialog", { name: "Change this during the outage?" })
    await review.getByRole("button", { name: "Save", exact: true }).click()
    await expect(question).toContainText("the rack shuts down at once")
    await question.getByRole("button", { name: "Leave it as it is" }).click()
    await expect(question).toHaveCount(0)
    await expect(review.getByRole("button", { name: "Save", exact: true })).toBeEnabled()
    expect((await power()).triggers.on_battery.secs).toBe(on_battery.secs)
    await review.getByRole("button", { name: "Save", exact: true }).click()
    await question.getByRole("button", { name: "Change and shut down" }).click()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect((await power()).triggers.on_battery.secs).toBe(30)
  })

  test("asks before a restart while the power is out", async ({ page }) => {
    await page.goto("/settings/advanced/configuration?mock=battery,armed")
    await expect(editor(page)).toBeVisible()
    await upload(page, (await file(page)).replace("port: 8740", "port: 9000"))
    await button(page, "Save and restart").click()
    const question = page.getByRole("dialog", { name: "Restart RackScreen now?" })
    await expect(question).toContainText("counts the time on battery from zero again")
    await question.getByRole("button", { name: "Leave it as it is" }).click()
    expect((await config(page)).web.port).toBe(8740)
  })

  test("a file that leaves the web page out does not switch it off", async ({ page }) => {
    await start(page)
    const less = (await file(page))
      .replace(/^ {2}enabled: true\n(?= {2}bind:)/m, "")
      .replace("port: 8740", "port: 9000")
    expect(less).not.toMatch(/^web:\n {2}enabled/m)
    await upload(page, less)
    await expect(dialog(page)).toContainText("1 setting will change")
    await expect(dialog(page)).toContainText(":9000")
    await expect(dialog(page)).not.toContainText("switched off")
  })

  test("a change from somewhere else is told before it is lost", async ({ page }) => {
    await start(page)
    await edit(page, "brightness:", "3")
    await page.evaluate(() =>
      fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-RackScreen": "1" },
        body: JSON.stringify({ set: { "thresholds.hot_mem": 42 } }),
      })
    )
    await expect(page.getByText(/^The config was changed somewhere else after you began\./)).toBeVisible()
    await button(page, "Look at the changes").click()
    await expect(dialog(page)).toContainText("2 settings will change")
    await expect(dialog(page)).toContainText("goes back to how it was")
  })

  test("a download warns, and is the whole file", async ({ page }) => {
    await start(page)
    await button(page, "Download").click()
    await expect(dialog(page)).toContainText("every password and token")
    const download = page.waitForEvent("download")
    await dialog(page).getByRole("button", { name: "Download" }).click()
    expect((await download).suggestedFilename()).toMatch(/^rackscreen-raspberrypi-\d{4}-\d\d-\d\d\.yaml$/)
  })

  test("cannot be edited when the Pi cannot write it", async ({ page }) => {
    await open(page, "configuration", "?mock=readonly")
    await expect(editor(page)).toHaveAttribute("contenteditable", "false")
    await expect(button(page, "Upload")).toBeDisabled()
    await expect(button(page, "Download")).toBeEnabled()
  })
})

test("stopped panels are started from here", async ({ page }) => {
  await open(page, "configuration", "?mock=stopped")
  await button(page, "Start them").click()
  await expect(button(page, "Restart them")).toBeVisible({ timeout: 10_000 })
})

test.describe("logs", () => {
  const lines = (page: Page) => page.getByRole("listbox", { name: "Log lines" }).getByRole("option")

  test("are filtered by level and by a word", async ({ page }) => {
    await open(page, "logs")
    await expect(lines(page).first()).toBeVisible()
    await page.getByRole("group", { name: "From which level" }).getByText("Warnings").click()
    await expect(page.getByText(/^\d+ of \d+ lines\./)).toBeVisible()
    for (const level of await lines(page).locator("b").allTextContents())
      expect(["Warning", "Error"]).toContain(level)
    await page.keyboard.press("Control+f")
    await expect(page.getByLabel("Find in the log")).toBeFocused()
    await page.keyboard.type("zzzz")
    await expect(page.getByText("No line has this in it.")).toBeVisible()
    await button(page, "Show every line").click()
    await expect(lines(page).first()).toBeVisible()
  })

  test("pause, and go on with what came in", async ({ page }) => {
    await open(page, "logs")
    await expect(lines(page).first()).toBeVisible()
    await button(page, "Pause").click()
    await expect(page.getByText("Paused", { exact: true })).toBeVisible()
    const last = await lines(page).last().textContent()
    await expect(button(page, /^Go on, \d+ new$/)).toBeVisible({ timeout: 15_000 })
    expect(await lines(page).last().textContent()).toBe(last)
    await button(page, /^Go on/).click()
    await expect(page.getByText("Live", { exact: true })).toBeVisible()
  })

  test("only the lines in view are in the page, and one opens with the keys", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"])
    await open(page, "logs")
    await expect(lines(page).first()).toBeVisible()
    expect(await lines(page).count()).toBeLessThan(80)
    await page.getByRole("listbox", { name: "Log lines" }).focus()
    await page.keyboard.press("Home")
    await expect(lines(page).first()).toHaveAttribute("aria-selected", "true")
    await expect(button(page, "Copy this line")).toBeVisible()
    await button(page, "Copy").click()
    await expect(page.getByText(/^\d+ lines copied$/).first()).toBeVisible()
    expect((await page.evaluate(() => navigator.clipboard.readText())).split("\n").length).toBeGreaterThan(20)
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true })
  test("no tab is wider than the screen", async ({ page }) => {
    for (const tab of ["calibration", "rendering", "thresholds", "configuration", "logs"]) {
      await open(page, tab)
      await expect(page.getByRole("tab", { selected: true })).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), tab).toBe(0)
    }
  })
})
