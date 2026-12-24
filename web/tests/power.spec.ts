import { expect, offline, PHONE, test, type Page } from "./app.ts"

interface Mock {
  state: { config: { power: Record<string, unknown> } }
  places: { path: string; page: string; anchor: string }[]
  power: { mains: (on: boolean) => void; skip: (secs: number) => void }
}
/** The settings of the shutdown as the fake Pi has them stored. */
const stored = (page: Page) =>
  page.evaluate(() => (window as unknown as { __mock: Mock }).__mock.state.config.power) as Promise<{
    mode: string
    triggers: {
      runtime_left: { enabled: boolean; secs: number }
      on_battery: { enabled: boolean; secs: number }
      charge: { enabled: boolean; pct: number }
    }
    failsafe: { runtime_secs: number; charge_pct: number }
    extra_hosts: { name: string; ip: string }[]
  }>
const mains = (page: Page, on: boolean) =>
  page.evaluate((on) => (window as unknown as { __mock: Mock }).__mock.power.mains(on), on)
const skip = (page: Page, secs: number) =>
  page.evaluate((secs) => (window as unknown as { __mock: Mock }).__mock.power.skip(secs), secs)

const now = (page: Page) => page.getByRole("region", { name: "The UPS now" })
const bar = (page: Page) => page.getByRole("region", { name: "What goes on now" })
const mode = (page: Page, name: "Off" | "Dry run" | "Armed") =>
  page.getByRole("radio", { name: new RegExp(`^${name}`) })
const handle = (page: Page, name: string) => page.getByRole("slider", { name: `${name}, trigger` })
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })

async function open(page: Page, path = "/power") {
  await page.goto(path)
  await expect(now(page).getByRole("heading", { level: 2 })).toBeVisible()
}

test.describe("the plan", () => {
  test("says what happens, and what is measured or only a limit", async ({ page }) => {
    await open(page)
    await expect(page.getByRole("heading", { name: "When the power fails" })).toBeVisible()
    await expect(page.getByText(/^After 10 min on battery, RackScreen writes down/)).toBeVisible()
    await expect(page.getByText("At most 3 min").first()).toBeVisible()

    await open(page, "/power?mock=armed")
    await expect(page.getByText("1 min 14 s, measured")).toBeVisible()
    await expect(page.getByText(/^After 10 min on battery, the apps stop and the machines/)).toBeVisible()
  })

  test("warns where it does not fit in the battery", async ({ page }) => {
    await open(page, "/power?mock=tight")
    await expect(page.getByText(/^This does not fit in the battery\./)).toBeVisible()
  })

  test("does not draw a battery that it does not know", async ({ page }) => {
    await open(page, "/power?mock=noups")
    await expect(now(page)).toContainText("The UPS does not answer")
    await expect(page.getByText("How long the battery lasts is not known", { exact: true })).toBeVisible()
    await page.getByRole("link", { name: "check its address" }).click()
    await expect(page.getByLabel("NUT server")).toBeFocused()
  })
})

test.describe("a trigger", () => {
  test("moves on the line with the keyboard, and goes back", async ({ page }) => {
    await open(page)
    const time = handle(page, "Time on battery")
    await expect(time).toHaveAttribute("aria-valuetext", "10 min on battery")
    await time.focus()
    await page.keyboard.press("ArrowLeft")
    await expect.poll(async () => (await stored(page)).triggers.on_battery.secs).toBeLessThan(600)
    const { secs } = (await stored(page)).triggers.on_battery
    await expect(page.getByLabel("Shut down after")).toHaveValue(secs % 60 ? /s$/ : `${secs / 60} min`)
    await button(page, "Undo").click()
    await expect.poll(async () => (await stored(page)).triggers.on_battery.secs).toBe(600)
  })

  test("is dragged on the line", async ({ page }) => {
    await open(page)
    const box = (await handle(page, "Time on battery").boundingBox())!
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x - 120, y, { steps: 6 })
    expect((await stored(page)).triggers.on_battery.secs).toBe(600)
    await page.mouse.up()
    await expect.poll(async () => (await stored(page)).triggers.on_battery.secs).toBeLessThan(540)
  })

  test("is an exact field that refuses what cannot be", async ({ page }) => {
    await open(page)
    const after = page.getByLabel("Shut down after")
    await after.fill("7:30")
    await after.press("Enter")
    await expect.poll(async () => (await stored(page)).triggers.on_battery.secs).toBe(450)
    await expect(after).toHaveValue("7 min 30 s")
    await after.fill("soon")
    await after.press("Enter")
    await expect(page.getByText("Write a time, such as 8 min or 90 s.")).toBeVisible()
    const left = page.getByLabel("Shut down below").first()
    await left.fill("2 min")
    await left.press("Enter")
    await expect(page.getByText("At least 5 min, or low battery comes first.")).toBeVisible()
    const { triggers } = await stored(page)
    expect([triggers.on_battery.secs, triggers.runtime_left.secs]).toEqual([450, 480])
  })

  test("goes off and on, and all of them off is said", async ({ page }) => {
    await open(page)
    await page.getByRole("switch", { name: "Runtime left" }).click()
    await expect(handle(page, "Runtime left")).toHaveCount(0)
    await page.getByRole("switch", { name: "Time on battery" }).click()
    await expect(page.getByText(/^Nothing starts the shutdown, because every trigger is off\./)).toBeVisible()
    await page.getByRole("switch", { name: "Battery charge" }).click()
    await expect(handle(page, "Battery charge")).toBeVisible()
  })
})

test.describe("arming", () => {
  test("without a password explains why, and leads to setting one", async ({ page }) => {
    await open(page, "/power?mock=nopassword")
    await mode(page, "Armed").click()
    const dialog = page.getByRole("dialog", { name: "Set a password first" })
    await expect(dialog).toContainText("everyone in your network could power off your machines")
    await dialog.getByRole("button", { name: "Set a password" }).click()
    await expect(page).toHaveURL(/\/settings.*#web-password$/)
    expect((await stored(page)).mode).toBe("dry")
  })

  test("waits for the setup", async ({ page }) => {
    await open(page)
    await mode(page, "Armed").click()
    const dialog = page.getByRole("dialog", { name: "The shutdown is not ready to be armed" })
    await expect(dialog).toContainText("1 machine without a connection to NUT")
    await dialog.getByRole("button", { name: "Leave it as it is" }).click()
    await expect(mode(page, "Dry run")).toBeChecked()
    expect((await stored(page)).mode).toBe("dry")
  })

  test("says what changed, without an undo", async ({ page }) => {
    await open(page, "/power?mock=armed")
    await mode(page, "Off").click()
    await expect.poll(async () => (await stored(page)).mode).toBe("off")
    await expect(button(page, "Undo")).toHaveCount(0)
    await expect(page.getByText(/^RackScreen does nothing\./)).toBeVisible()
    await mode(page, "Armed").click()
    await expect.poll(async () => (await stored(page)).mode).toBe("armed")
    await expect(button(page, "Undo")).toHaveCount(0)
  })
})

test.describe("a run", () => {
  test("Shut down now needs the word", async ({ page }) => {
    await open(page, "/power?mock=armed")
    await button(page, "Shut down now").click()
    const dialog = page.getByRole("dialog", { name: "Shut the whole rack down?" })
    const word = dialog.getByLabel("Type shutdown to go on")
    const go = dialog.getByRole("button", { name: "Shut down now" })
    await expect(word).toBeFocused()
    await expect(dialog).toContainText("truenas-scale and this Pi")
    await expect(go).toBeDisabled()
    await word.fill("shut down")
    await word.press("Enter")
    await expect(dialog).toBeVisible()
    await expect(go).toBeDisabled()
    await expect(bar(page)).toHaveCount(0)
    await word.fill("shutdown")
    await go.click()
    await expect(bar(page)).toContainText(/apps stopped|Finding the apps/)
    await expect(now(page)).toContainText("Shutting down")
    await bar(page).getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(now(page)).toContainText("The apps are coming back")
    expect((await stored(page)).mode).toBe("armed")
  })

  test("Shut down now only when armed", async ({ page }) => {
    await open(page)
    await expect(button(page, "Shut down now")).toBeDisabled()
    await expect(page.getByText("Only when automatic shutdown is armed.")).toBeVisible()
  })

  test("the app stop test asks for the word, and says that it is a test", async ({ page }) => {
    await open(page)
    await button(page, "Test the app stop").click()
    const dialog = page.getByRole("dialog", { name: "Stop the apps for a test?" })
    await dialog.getByLabel("Type shutdown to go on").fill("shutdown")
    await page.keyboard.press("Enter")
    await expect(bar(page)).toContainText("Test")
    await expect(now(page)).toContainText("No machine powers off")
    await skip(page, 62)
    await expect(now(page)).toContainText("The apps are coming back")
    await skip(page, 40)
    await expect(now(page)).toContainText("The power is on")
    await expect(page.getByText("1 min, measured")).toBeVisible()
  })

  test("a dry run says that it is one, and stops nothing", async ({ page }) => {
    await open(page, "/power?mock=armed")
    await button(page, "Start a dry run").click()
    await expect(bar(page)).toContainText("Dry run")
    await expect(now(page)).toContainText("stops nothing")
    await skip(page, 15)
    await expect(bar(page)).toHaveCount(0)
  })
})

test.describe("a power cut", () => {
  test("goes from the battery to a shutdown that Cancel stops for good", async ({ page }) => {
    await open(page, "/power?mock=armed")
    await expect(bar(page)).toHaveCount(0)
    await mains(page, false)
    await expect(now(page)).toContainText("The power is out")
    await expect(bar(page)).toContainText(/Shuts down in 9 min/)
    await expect(bar(page).getByRole("button")).toHaveCount(0)
    await skip(page, 610)
    await expect(bar(page)).toContainText(/\d+ of 22 apps stopped/)
    await expect(bar(page)).toContainText("Cancel once the shutdown starts again at once")
    await bar(page).getByRole("button", { name: "Cancel and disarm" }).click()
    await expect.poll(async () => (await stored(page)).mode).toBe("dry")
    await expect(now(page)).toContainText("The apps are coming back")
    await expect(button(page, "Undo")).toHaveCount(0)
    await skip(page, 40)
    await expect(now(page)).not.toContainText("Shutting down")
  })

  test("is right when the page opens halfway, and Cancel is in view", async ({ page }) => {
    await page.setViewportSize(PHONE)
    await open(page, "/power?mock=shutdown")
    const cancel = bar(page).getByRole("button", { name: "Cancel and disarm" })
    await expect(cancel).toBeInViewport()
    await page.getByRole("heading", { name: "History" }).scrollIntoViewIfNeeded()
    await expect(cancel).toBeInViewport()
    await expect(bar(page)).toContainText(/On battery for 10 min/)
  })

  test("cannot be cancelled once the machines have the signal", async ({ page }) => {
    await open(page, "/power?mock=signal")
    await expect(bar(page)).toContainText(/\d machines? still on/)
    await expect(page.getByText("Powering off", { exact: true }).first()).toBeVisible()
    await expect(bar(page)).toContainText("cannot be cancelled any more")
    await expect(bar(page).getByRole("button")).toHaveCount(0)
    await skip(page, 30)
    await expect(page.getByText("Signed off", { exact: true }).first()).toBeVisible()
  })

  test("does not say that the machines have a signal that failed", async ({ page }) => {
    await open(page, "/power?mock=nosignal")
    await expect(bar(page)).toContainText("The signal failed: upsd refused the command")
    await expect(now(page)).toContainText("The machines did not get the signal")
    for (const text of ["Powering off", "They are powering off.", "cannot be cancelled any more"])
      await expect(page.getByText(text)).toHaveCount(0)
  })

  test("is not brought on by an undo or a retry", async ({ page, errors }) => {
    await open(page, "/power?mock=armed")
    const after = page.getByLabel("Shut down after")
    await after.fill("30 min")
    await after.press("Enter")
    await expect.poll(async () => (await stored(page)).triggers.on_battery.secs).toBe(1800)
    await mains(page, false)
    await skip(page, 700)
    await expect(now(page)).toContainText("The power is out")
    await page.locator("body").click({ position: { x: 5, y: 5 } })
    await page.keyboard.press("Control+z")
    await expect(page.getByText(/not undone\. The power is out/).first()).toBeVisible()
    expect((await stored(page)).triggers.on_battery.secs).toBe(1800)
    await expect(now(page)).toContainText("The power is out")

    await page.getByRole("switch", { name: "Runtime left" }).click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("The power is out")
    await offline(page, true)
    await dialog.getByRole("button", { name: "Change it" }).click()
    await expect(page.getByText(/^Not saved\./).first()).toBeVisible({ timeout: 15_000 })
    await offline(page, false)
    await button(page, "Try again").click()
    await expect(page.getByText(/^Not saved\. The (power is out|Pi does not say)/).first()).toBeVisible({
      timeout: 15_000,
    })
    expect((await stored(page)).triggers.runtime_left.enabled).toBe(true)
    errors.length = 0
  })

  test("asks again when it got serious while the question was open", async ({ page }) => {
    await open(page, "/power?mock=battery,armed")
    const after = page.getByLabel("Shut down after")
    await after.fill("4 min")
    await after.press("Enter")
    const dialog = page.getByRole("dialog")
    await expect(dialog).toContainText("the shutdown starts in")
    // the field lost the focus to it, and does not ask a second time
    await page.waitForTimeout(400)
    await expect(dialog).toHaveCount(1)
    await skip(page, 240)
    // what the page knows is older than it accepts for an answer
    await page.waitForTimeout(3200)
    await dialog.getByRole("button", { name: "Change it" }).click()
    await expect(dialog).toContainText("the rack shuts down at once")
    expect((await stored(page)).triggers.on_battery.secs).toBe(600)
    await dialog.getByRole("button", { name: "Leave it as it is" }).click()
    await expect(now(page)).toContainText("The power is out")
  })

  test("takes its question along when the page goes away", async ({ page }) => {
    await open(page, "/power?mock=battery,armed")
    await mode(page, "Off").click()
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.evaluate(() => {
      history.pushState({}, "", "/settings?mock=battery,armed")
      dispatchEvent(new PopStateEvent("popstate", { state: {} }))
    })
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await page.goBack()
    await expect(now(page).getByRole("heading", { level: 2 })).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect((await stored(page)).mode).toBe("armed")
  })

  test("says that it is still armed when only the cancel worked", async ({ page, errors }) => {
    await open(page, "/power?mock=shutdown,readonly")
    await bar(page).getByRole("button", { name: "Cancel and disarm" }).click()
    await expect(page.getByText(/^Cancelled, but it is still armed/).first()).toBeVisible()
    errors.length = 0
  })

  test("that ends says so, and the apps come back", async ({ page }) => {
    await open(page, "/power?mock=shutdown")
    await mains(page, true)
    await expect(now(page)).toContainText("The apps are coming back")
    await expect(bar(page)).toContainText(/\d+ of 22 apps are back/)
    await skip(page, 40)
    await expect(now(page)).toContainText("The power is on")
    await expect(bar(page)).toHaveCount(0)
  })

  test("that failed to bring the apps back offers it", async ({ page }) => {
    await open(page, "/power?mock=failed")
    await expect(now(page)).toContainText("The apps did not come back")
    await bar(page).getByRole("button", { name: "Bring the apps back" }).click()
    await expect(now(page)).toContainText("The apps are coming back")
  })

  test("without reports says that it does not know", async ({ page, errors }) => {
    await open(page, "/power?mock=shutdown")
    await expect(page.getByText("Now", { exact: true })).toBeVisible()
    await offline(page, true)
    await expect(bar(page)).toContainText("What happens now is not known", { timeout: 12_000 })
    await expect(page.getByText("Last seen")).toBeVisible()
    await offline(page, false)
    await expect(bar(page)).not.toContainText("What happens now is not known", { timeout: 12_000 })
    errors.length = 0
  })

  test("makes the mode, a trigger and low battery ask first", async ({ page }) => {
    await open(page, "/power?mock=battery,armed")
    await expect(bar(page)).toBeVisible()
    const stay = page.getByRole("dialog").getByRole("button", { name: "Leave it as it is" })

    await mode(page, "Off").click()
    await expect(page.getByRole("dialog")).toContainText("The power is out")
    await expect(stay).toBeFocused()
    await stay.click()
    expect((await stored(page)).mode).toBe("armed")

    const after = page.getByLabel("Shut down after")
    await after.fill("1 min")
    await after.press("Enter")
    await expect(page.getByRole("dialog")).toContainText("the rack shuts down at once")
    await stay.click()
    expect((await stored(page)).triggers.on_battery.secs).toBe(600)

    await page.getByRole("switch", { name: "Runtime left" }).click()
    await expect(page.getByRole("dialog")).toContainText("The power is out")
    await stay.click()
    expect((await stored(page)).triggers.runtime_left.enabled).toBe(true)

    const low = page.getByLabel("Or below")
    await low.fill("15")
    await low.press("Enter")
    await expect(page.getByRole("dialog")).toContainText("Low battery stays as it is until you apply")
    await stay.click()
    expect((await stored(page)).failsafe.charge_pct).toBe(10)

    await handle(page, "Time on battery").focus()
    await page.keyboard.press("ArrowRight")
    await page.getByRole("dialog").getByRole("button", { name: "Change it" }).click()
    await expect.poll(async () => (await stored(page)).triggers.on_battery.secs).toBeGreaterThan(600)
  })
})

test.describe("machines and setup", () => {
  test("a machine is added, changed and removed", async ({ page }) => {
    await open(page)
    await button(page, "Add a machine").click()
    const form = page.getByRole("form", { name: "Add a machine" })
    await form.getByLabel("Name").fill("nas-2")
    await form.getByLabel("IP address").fill("192.168.0")
    await page.keyboard.press("Enter")
    await expect(form).toContainText("Write an IP address")
    await form.getByLabel("IP address").fill("192.168.0.77")
    await page.keyboard.press("Enter")
    await expect
      .poll(async () => (await stored(page)).extra_hosts.at(-1))
      .toEqual({
        name: "nas-2",
        ip: "192.168.0.77",
      })
    await button(page, "Remove nas-2").click()
    await expect.poll(async () => (await stored(page)).extra_hosts.length).toBe(1)
    await button(page, "Undo").click()
    await expect.poll(async () => (await stored(page)).extra_hosts.length).toBe(2)
  })

  test("the steps for a machine never show the password", async ({ page }) => {
    await open(page)
    await button(page, "Connect raspberrypi-5-16gb-1").click()
    const dialog = page.getByRole("dialog", { name: "Connect raspberrypi-5-16gb-1" })
    await expect(dialog).toContainText("••••••••")
    for (const system of ["Debian, Ubuntu", "TrueNAS"]) {
      await dialog.getByText(system, { exact: true }).click()
      await expect(dialog).toContainText("••••••••")
      expect(await page.content()).not.toContain("mock-secondary")
    }
  })

  test("the steps are copied in full, also without https", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }))
    await open(page)
    await button(page, "Connect raspberrypi-5-16gb-1").click()
    const dialog = page.getByRole("dialog", { name: "Connect raspberrypi-5-16gb-1" })
    await dialog.getByRole("button", { name: "Copy", exact: true }).click()
    await expect(dialog.getByRole("status")).toHaveText("Copy: Copied")
    await page.keyboard.press("Escape")
    const search = page.getByLabel("Shut down after")
    await search.fill("")
    await page.keyboard.press("Control+v")
    await expect(search).toHaveValue(/mock-secondary/)
    await page.keyboard.press("Escape")
  })

  test("a time without a unit is asked about", async ({ page }) => {
    await open(page, "/power#power-ups-offdelay-secs")
    const off = page.locator("#power-ups-offdelay-secs input")
    await off.fill("10")
    await off.press("Enter")
    await expect(page.getByText("Add the unit: 10 s or 10 min.")).toBeVisible()
  })

  test("setting up from nothing gets to armed", async ({ page }) => {
    await open(page, "/power?mock=nosetup#setup-nut")
    await button(page, "Set up NUT").click()
    await expect(page.getByText("It has the settings of this page.")).toBeVisible()
    await page.getByRole("button", { name: /^Access to the cluster/ }).click()
    await page.getByLabel("Token", { exact: true }).fill("a-very-secret-token")
    await button(page, "Save the token").click()
    await expect(page.getByText("RackScreen may stop the apps and start them again.")).toBeVisible()
    await expect(button(page, "Undo")).toHaveCount(0)
    expect(await page.content()).not.toContain("a-very-secret-token")
  })
})

test("a link to a setting under More opens it and goes there", async ({ page }) => {
  await open(page)
  await page.evaluate(() => (location.hash = "power-nut-port"))
  await expect(page.getByLabel("NUT port")).toBeFocused()
  await expect(page.getByLabel("NUT port")).toBeInViewport()
})

test("every setting has its place", async ({ page }) => {
  await open(page)
  const places = await page.evaluate(() =>
    (window as unknown as { __mock: Mock }).__mock.places.filter((p) => p.page === "/power")
  )
  expect(places.length).toBeGreaterThan(20)
  for (const { anchor } of places) {
    await page.evaluate((hash) => (location.hash = hash), anchor)
    await expect(page.locator(`#${anchor}`), anchor).toBeInViewport()
  }
})

test("read-only changes nothing", async ({ page }) => {
  await open(page, "/power?mock=readonly")
  await expect(mode(page, "Off")).toBeDisabled()
  await expect(page.getByLabel("Shut down after")).toBeDisabled()
  await handle(page, "Time on battery").focus()
  await page.keyboard.press("ArrowLeft")
  await expect(handle(page, "Time on battery")).toHaveAttribute("aria-valuetext", "10 min on battery")
})

for (const state of ["", "shutdown", "signal", "tight", "nosetup", "noups"])
  test(`fits a phone: ${state || "dry run"}`, async ({ page }) => {
    await page.setViewportSize(PHONE)
    await open(page, `/power?mock=${state}`)
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    expect(over).toBeLessThanOrEqual(0)
  })
