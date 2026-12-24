import { dock, expect, offline, PHONE, search, option, storedLoop, test, type Page } from "./app.ts"

const row = (page: Page, id: string) => page.locator(`#source-${id}`)
const panel = (page: Page) => page.getByRole("region", { name: "Needs attention" })
const connected = (page: Page) => page.getByRole("region", { name: "Connected" })
const idle = (page: Page) => page.getByRole("region", { name: "Not set up yet" })
const undo = (page: Page) => page.getByRole("button", { name: "Undo" })

interface Mock {
  state: { config: Record<string, Record<string, unknown>>; secretValues: Record<string, string> }
  places: { page: string; anchor: string }[]
}
const stored = (page: Page, block: string) =>
  page.evaluate((block) => (window as unknown as { __mock: Mock }).__mock.state.config[block], block)
const secret = (page: Page, path: string) =>
  page.evaluate((path) => (window as unknown as { __mock: Mock }).__mock.state.secretValues[path], path)

async function open(page: Page, path = "/sources") {
  await page.goto(path)
  await expect(page.locator("#source-ups")).toBeVisible()
}

test.describe("a problem", () => {
  test("is fixed where it is told, and the source goes to the ones that work", async ({ page }) => {
    await open(page, "/sources?mock=trouble")
    const electricity = panel(page).getByRole("article", { name: "Electricity Maps" })
    await expect(electricity).toContainText("Electricity Maps refuses the token.")
    await expect(electricity).toContainText("Check the token.")
    await expect(connected(page).getByText("Electricity Maps")).toHaveCount(0)

    await electricity.getByLabel("API token").fill("a-better-one")
    await page.keyboard.press("Enter")
    await expect(electricity.getByRole("status").first()).toHaveText("Trying again")
    await expect(electricity.getByRole("status").first()).toHaveText("Connected")
    await expect(electricity).toHaveCount(0)
    await expect(connected(page).getByRole("button", { name: /^Electricity Maps/ })).toBeVisible()
    expect(await secret(page, "electricity.token")).toBe("a-better-one")
    // what was typed is nowhere: not on the page, and not in an undo
    await expect(undo(page)).toHaveCount(0)
    expect(await page.content()).not.toContain("a-better-one")
  })

  test("that stays says so again", async ({ page }) => {
    await open(page, "/sources?mock=attention")
    const printer = panel(page).getByRole("article", { name: "Bambu Lab" })
    await expect(printer).toContainText("The printer does not answer at 192.168.1.50.")
    await expect(printer).toContainText("3D printer on Screen 2 gets no data.")
    const address = printer.getByLabel("Printer address")
    await address.fill("192.168.1")
    await address.press("Enter")
    await expect(printer).toContainText("An IP address is four numbers up to 255")
    expect((await stored(page, "bambu")).host).toBe("192.168.1.50")
    await address.fill("nowhere.lan")
    await address.press("Enter")
    await expect(printer.getByRole("status").first()).toHaveText("Trying again")
    await expect(printer).toContainText("The printer does not answer at nowhere.lan.", { timeout: 12_000 })
  })

  test("of a lost entity is only about that entity", async ({ page }) => {
    await open(page, "/sources?mock=trouble")
    const ha = panel(page).getByRole("article", { name: "Home Assistant" })
    await expect(ha).toContainText("Home Assistant has no entity light.old_lamp.")
    await expect(ha).toContainText("Old lamp on Screen 4 gets no data.")
    await ha.getByRole("button", { name: "Remove the entity" }).click()
    await expect(ha).toContainText("Screen 4 shows it. It leaves that loop too.")
    await ha.getByRole("button", { name: "Remove", exact: true }).click()
    await expect.poll(() => storedLoop(page, 3)).not.toContain("ha:old-lamp")
    await undo(page).click()
    await expect.poll(() => storedLoop(page, 3)).toContain("ha:old-lamp")
  })

  test("on Home leads to the field that fixes it", async ({ page }) => {
    await page.goto("/?mock=attention")
    await page.getByRole("button", { name: "Fix Bambu Lab" }).first().click()
    await expect(page).toHaveURL(/\/sources\/bambu.*#bambu-host$/)
    await expect(panel(page).getByLabel("Printer address")).toBeFocused()
  })
})

test.describe("a row", () => {
  test("opens at its own address, and with the keys", async ({ page }) => {
    await open(page)
    const jellyfin = idle(page).getByRole("button", { name: /^Jellyfin/ })
    await jellyfin.focus()
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL("/sources/jellyfin")
    await expect(jellyfin).toHaveAttribute("aria-expanded", "true")
    await expect(jellyfin).toBeFocused()
    await page.keyboard.press("Tab")
    await expect(row(page, "jellyfin").getByLabel("Server address")).toBeFocused()
    await jellyfin.focus()
    await page.keyboard.press("Space")
    await expect(page).toHaveURL("/sources")
    await page.goto("/sources/github")
    await expect(connected(page).getByRole("button", { name: /^GitHub/ })).toHaveAttribute(
      "aria-expanded",
      "true"
    )
  })

  test("shows its widgets and their screens, and puts one on a screen", async ({ page }) => {
    await open(page, "/sources/kubernetes")
    const story = row(page, "kubernetes")
    await expect(story.getByRole("button", { name: /^CPU, on Screen/ })).toBeVisible()
    await story.getByRole("button", { name: "Storage", exact: true }).click()
    await page.getByRole("button", { name: /^Screen 3/ }).click()
    await expect.poll(() => storedLoop(page, 2)).toContain("storage")
    await expect(story.getByRole("button", { name: /^Storage, on Screen 3/ })).toBeVisible()
    await undo(page).click()
    await expect.poll(() => storedLoop(page, 2)).not.toContain("storage")
  })

  test("has a place for every setting that search knows", async ({ page }) => {
    test.setTimeout(90_000)
    await open(page)
    const places = await page.evaluate(() =>
      (window as unknown as { __mock: Mock }).__mock.places.filter((p) => p.page.startsWith("/sources"))
    )
    expect(places.length).toBeGreaterThan(35)
    for (const mock of ["", "?mock=empty", "?mock=attention", "?mock=trouble"]) {
      await open(page, `/sources${mock}`)
      for (const { page: path, anchor } of places) {
        await page.evaluate(
          ([to]) => {
            history.pushState({}, "", to)
            dispatchEvent(new PopStateEvent("popstate", { state: {} }))
          },
          [`${path}${mock}#${anchor}`]
        )
        await expect(page.locator(`[id="${anchor}"]`), `${path}#${anchor} with "${mock}"`).toHaveCount(1)
      }
    }
  })
})

test("search opens a setting that is behind More", async ({ page }) => {
  await open(page)
  await search(page, "prometheus port")
  await option(page, /port/i).first().click()
  await expect(page).toHaveURL("/sources/kubernetes#prometheus-port")
  await expect(page.locator("#prometheus-port input")).toBeFocused()
})

test.describe("settings", () => {
  test("save themselves, and say what is wrong next to the field", async ({ page }) => {
    await open(page, "/sources/weather")
    const lowest = row(page, "weather").getByLabel("Lowest ISS pass")
    await lowest.fill("120")
    await lowest.press("Enter")
    await expect(lowest).toHaveAttribute("aria-invalid", "true")
    expect((await stored(page, "iss")).min_elevation).toBe(10)
    await lowest.fill("25")
    await lowest.blur()
    await expect.poll(async () => (await stored(page, "iss")).min_elevation).toBe(25)
    await undo(page).click()
    await expect(lowest).toHaveValue("10")
    await row(page, "weather").getByRole("switch", { name: "Rain" }).click()
    await expect.poll(async () => (await stored(page, "rain")).enabled).toBe(false)
  })

  test("a location is pasted as it comes from a map", async ({ page }) => {
    await open(page, "/sources/weather?mock=empty")
    const latitude = row(page, "weather").getByLabel("Latitude")
    // typed: nothing is saved before the end
    await latitude.pressSequentially("51.9244, 4.4")
    expect(await stored(page, "location")).toEqual({ lat: null, lon: null })
    await latitude.pressSequentially("777")
    await latitude.press("Enter")
    await expect.poll(() => stored(page, "location")).toEqual({ lat: 51.9244, lon: 4.4777 })
    await expect(connected(page).getByRole("button", { name: /^Weather and sky/ })).toHaveAttribute(
      "aria-expanded",
      "true"
    )
  })

  test("a paste of both numbers is saved at once", async ({ page }) => {
    await open(page, "/sources/weather")
    await row(page, "weather")
      .getByLabel("Longitude")
      .evaluate((el) => {
        const clipboardData = new DataTransfer()
        clipboardData.setData("text", "51.9244, 4.4777")
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
      })
    await expect.poll(() => stored(page, "location")).toEqual({ lat: 51.9244, lon: 4.4777 })
  })

  test("half a key is not saved when another window is opened", async ({ page }) => {
    await open(page, "/sources/github")
    await row(page, "github")
      .getByRole("button", { name: /^Replace the/ })
      .click()
    const input = page.locator("#github-token input")
    await input.fill("half")
    // as a browser does it: the field stays the active one
    await input.evaluate((el) => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })))
    await expect(input).toHaveValue("half")
    expect(await secret(page, "github.token")).toBe("mock")
    await input.blur()
    await expect.poll(() => secret(page, "github.token")).toBe("half")
  })

  test("the browser gives the location where it can", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"])
    await context.setGeolocation({ latitude: 52.51631, longitude: 6.08299 })
    await open(page, "/sources/weather")
    await row(page, "weather").getByRole("button", { name: "Use my location" }).click()
    await expect.poll(() => stored(page, "location")).toEqual({ lat: 52.5163, lon: 6.083 })
  })

  test("a secret is replaced or cleared, and never shown", async ({ page }) => {
    await open(page, "/sources/github")
    const github = row(page, "github")
    await expect(github.getByText("Set", { exact: true })).toBeVisible()
    await github.getByRole("button", { name: /^Replace the/ }).click()
    const input = github.locator("#github-token input")
    await expect(input).toBeFocused()
    await expect(input).toHaveAttribute("type", "password")
    await input.fill("ghp-second")
    await input.press("Enter")
    await expect.poll(() => secret(page, "github.token")).toBe("ghp-second")
    await expect(github.getByText("Set", { exact: true })).toBeVisible()
    await expect(undo(page)).toHaveCount(0)
    expect(await page.content()).not.toContain("ghp-second")
    expect(page.url()).not.toContain("ghp-second")
    await github.getByRole("button", { name: /^Clear the/ }).click()
    await github.getByRole("button", { name: "Keep" }).click()
    expect(await secret(page, "github.token")).toBe("ghp-second")
    await github.getByRole("button", { name: /^Clear the/ }).click()
    await github.getByRole("button", { name: "Clear", exact: true }).click()
    await expect.poll(() => secret(page, "github.token")).toBe("")
    await expect(panel(page).getByText("The GitHub token is missing.")).toBeVisible()
  })
})

test("connecting asks for what is missing, and then connects", async ({ page }) => {
  await open(page, "/sources/jellyfin")
  const jellyfin = row(page, "jellyfin")
  await jellyfin.getByRole("button", { name: "Connect" }).click()
  const address = jellyfin.getByLabel("Server address")
  await expect(address).toBeFocused()
  await expect(address).toHaveAttribute("aria-invalid", "true")
  await address.fill("http://192.168.1.10:8096")
  await jellyfin.getByLabel("API key").fill("a-key")
  await page.keyboard.press("Enter")
  await expect.poll(async () => (await stored(page, "jellyfin")).enabled).toBe(true)
  await expect(connected(page).getByRole("button", { name: /^Jellyfin/ })).toBeVisible()
  await expect(jellyfin.getByRole("button", { name: "Disconnect" })).toBeVisible()
})

test.describe("Spotify", () => {
  const CALLBACK = "http://127.0.0.1:8888/callback"
  async function toLogin(page: Page) {
    await open(page, "/sources/spotify?mock=empty")
    await row(page, "spotify").getByLabel("Client ID").fill("4f1c9a2b7e0d4c3f8a6b5d2e1f0a9c8b")
    await page.keyboard.press("Enter")
    await expect(page.getByAltText("QR code of the Spotify login")).toBeVisible()
  }

  test("logs in with the address that comes back", async ({ page }) => {
    await toLogin(page)
    const spotify = row(page, "spotify")
    const address = spotify.getByLabel("Address from the browser")
    await address.fill("https://accounts.spotify.com/authorize?x=1")
    await address.press("Enter")
    await expect(spotify).toContainText("This is the address before you log in.")
    await address.fill(`${CALLBACK}?state=mockstate`)
    await address.press("Enter")
    await expect(spotify).toContainText("This address has no login code in it.")
    await address.fill(`${CALLBACK}?code=abc&state=mockstate`)
    await address.press("Enter")
    await expect(connected(page).getByRole("button", { name: /^Spotify/ })).toBeVisible()
    await expect(spotify).toContainText("Logged in as")
    await spotify.getByRole("button", { name: "Log out" }).click()
    await expect(panel(page).getByRole("article", { name: "Spotify" })).toContainText("not logged in", {
      timeout: 12_000,
    })
  })

  test("makes a new code when the old one is too old", async ({ page }) => {
    await page.clock.install()
    await toLogin(page)
    await page.clock.fastForward("10:05")
    const spotify = row(page, "spotify")
    await expect(spotify).toContainText("This code is older than 10 minutes")
    await spotify.getByRole("button", { name: "New code" }).click()
    await expect(spotify.getByRole("button", { name: "Open Spotify" })).toBeVisible()
  })

  test("knows how old a code is that was made before", async ({ page }) => {
    await page.clock.install()
    await toLogin(page)
    await page.clock.fastForward("09:00")
    const spotify = row(page, "spotify")
    await dock(page).getByRole("link", { name: "Home" }).click()
    await expect(spotify).toHaveCount(0)
    await page.goBack()
    await expect(page.getByAltText("QR code of the Spotify login")).toBeVisible()
    // the page asks the Pi for the login again
    await page.clock.runFor(3000)
    await page.clock.fastForward("01:05")
    await expect(spotify).toContainText("This code is older than 10 minutes")
  })

  test("makes a new link for another client ID", async ({ page }) => {
    await open(page, "/sources?mock=trouble")
    const spotify = panel(page).getByRole("article", { name: "Spotify" })
    await expect(spotify.getByAltText("QR code of the Spotify login")).toBeVisible()
    await spotify.getByRole("button", { name: "All settings" }).click()
    const before = await spotify.getByAltText("QR code of the Spotify login").getAttribute("src")
    await spotify.getByLabel("Client ID").fill("00000000000000000000000000000000")
    await page.keyboard.press("Enter")
    await expect(spotify.getByAltText("QR code of the Spotify login")).not.toHaveAttribute("src", before!)
  })

  test("asks a phone to open the page, not to scan itself", async ({ page }) => {
    await page.setViewportSize(PHONE)
    await open(page, "/sources?mock=trouble")
    const spotify = panel(page).getByRole("article", { name: "Spotify" })
    await expect(spotify.getByRole("button", { name: "Open Spotify" })).toBeVisible()
    await expect(page.getByAltText("QR code of the Spotify login")).toHaveCount(0)
  })
})

test.describe("Bambu Lab", () => {
  async function password(page: Page, account: string, secret: string) {
    await row(page, "bambu").getByLabel("Email address").fill(account)
    await row(page, "bambu").getByLabel("Password", { exact: true }).fill(secret)
    await page.keyboard.press("Enter")
  }
  const code = async (page: Page, digits: string) => {
    await page.getByLabel("Code from the email").fill(digits)
    await page.keyboard.press("Enter")
  }

  test.describe("refusals", () => {
    // the browser logs every answer of 400
    test("say what to do", async ({ page, errors }) => {
      await open(page, "/sources/bambu")
      const bambu = row(page, "bambu")
      await password(page, "me@example.com", "wrong")
      await expect(bambu).toContainText("The email address or the password is not right.")
      await password(page, "me@example.com", "fine")
      await code(page, "000000")
      await expect(page.getByLabel("Code from the email")).toHaveValue("")
      await expect(bambu).toContainText("That code was too old. A new one is on its way")
      for (let i = 0; i < 4; i++) {
        await code(page, "111111")
        await expect(page.getByLabel("Code from the email")).toHaveValue("")
        await expect(bambu).toContainText("That code is not right.")
      }
      await code(page, "111111")
      await expect(bambu).toContainText("Too many wrong codes.")
      await expect(bambu.getByLabel("Email address")).toHaveValue("me@example.com")
      expect(await page.content()).not.toContain("fine</")
      errors.length = 0
    })
  })

  test("connects the only printer by itself", async ({ page }) => {
    await open(page, "/sources/bambu")
    await password(page, "me@example.com", "fine")
    await code(page, "123 456")
    await expect(connected(page).getByRole("button", { name: /^Bambu Lab/ })).toBeVisible()
    expect(await stored(page, "bambu")).toMatchObject({
      enabled: true,
      mode: "cloud",
      serial: "01P00A391800123",
    })
    await expect(row(page, "bambu").getByRole("button", { name: /Workshop P1S/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    )
  })

  test("asks which printer when there are more", async ({ page }) => {
    await open(page, "/sources/bambu")
    await password(page, "two@example.com", "fine")
    await code(page, "123456")
    expect((await stored(page, "bambu")).enabled).toBe(false)
    await row(page, "bambu")
      .getByRole("button", { name: /A1 mini/ })
      .click()
    await expect.poll(async () => (await stored(page, "bambu")).serial).toBe("03919C461900456")
  })

  test("goes over the local network with the access code", async ({ page }) => {
    await open(page, "/sources/bambu")
    const bambu = row(page, "bambu")
    await bambu.getByRole("button", { name: "Local network" }).click()
    await bambu.getByLabel("Printer address").fill("192.168.1.51")
    await bambu.getByLabel("Serial number").fill("01P00A391800123")
    await bambu.getByRole("textbox", { name: "Access code" }).fill("12345678")
    await bambu.getByRole("button", { name: "Connect" }).click()
    await expect.poll(async () => stored(page, "bambu")).toMatchObject({ enabled: true, mode: "lan" })
    await expect(connected(page).getByRole("button", { name: /^Bambu Lab/ })).toBeVisible()
  })
})

test.describe("Home Assistant", () => {
  test("shows what an entity says before it is added", async ({ page }) => {
    await open(page, "/sources/homeassistant")
    const ha = row(page, "homeassistant")
    await ha.getByRole("button", { name: "Add an entity" }).click()
    await ha.getByLabel("Entity ID").fill("sensor.washing_machine_power")
    await expect(ha.getByText("412\u00a0W")).toBeVisible()
    await ha.getByRole("combobox", { name: "Put it on" }).click()
    await option(page, "Screen 2").click()
    await ha.getByRole("button", { name: "Add", exact: true }).click()
    await expect.poll(() => storedLoop(page, 1)).toContain("ha:washing-machine-power")
    await undo(page).click()
    await expect.poll(() => storedLoop(page, 1)).not.toContain("ha:washing-machine-power")
    expect((await stored(page, "homeassistant")).entities).toHaveLength(1)
  })

  test("a new name goes to the loops in the same change", async ({ page }) => {
    await open(page, "/sources/homeassistant?mock=trouble")
    const ha = panel(page).getByRole("article", { name: "Home Assistant" })
    await ha.getByRole("button", { name: "Change Old lamp" }).click()
    await ha
      .getByRole("listitem")
      .filter({ hasText: "light.old_lamp" })
      .getByRole("button", { name: "More" })
      .click()
    await ha.getByLabel("Name in the config").fill("hall")
    await page.keyboard.press("Enter")
    await expect.poll(() => storedLoop(page, 3)).toContain("ha:hall")
    expect(await storedLoop(page, 3)).not.toContain("ha:old-lamp")
    // the row is still the same one, with the keyboard in it
    await expect(ha.getByLabel("Name in the config")).toBeFocused()
  })

  test("the keyboard stays near what it did", async ({ page }) => {
    await open(page, "/sources/homeassistant?mock=trouble")
    const ha = panel(page).getByRole("article", { name: "Home Assistant" })
    const all = ha.getByRole("button", { name: "All settings" })
    if (await all.isVisible()) await all.click()
    const add = ha.getByRole("button", { name: "Add an entity" })
    await add.click()
    await expect(ha.getByLabel("Entity ID").last()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(add).toBeFocused()
    const remove = ha.getByRole("button", { name: "Remove Old lamp" })
    await remove.click()
    await page.keyboard.press("Escape")
    await expect(remove).toBeFocused()
  })

  test("a ring that is wrong is not left out in silence", async ({ page }) => {
    await open(page, "/sources/homeassistant")
    const ha = row(page, "homeassistant")
    await ha.getByRole("button", { name: "Add an entity" }).click()
    await ha.getByLabel("Entity ID").fill("sensor.washing_machine_power")
    const form = ha.locator("form")
    await form.getByRole("button", { name: "More" }).click()
    await form.getByLabel("Ring from").fill("40")
    await form.getByLabel("Ring to").fill("10")
    await form.getByRole("button", { name: "Add", exact: true }).click()
    await expect(form).toContainText("The end has to be more than the start.")
    expect((await stored(page, "homeassistant")).entities).toHaveLength(1)
    await form.getByLabel("Ring to").fill("90")
    await form.getByRole("button", { name: "Add", exact: true }).click()
    await expect.poll(async () => (await stored(page, "homeassistant")).entities).toHaveLength(2)
  })
})

test.describe("disconnecting", () => {
  test("says what stops, and keeps the settings", async ({ page }) => {
    await open(page, "/sources/electricity")
    await row(page, "electricity").getByRole("button", { name: "Disconnect" }).click()
    const dialog = page.getByRole("dialog", { name: "Disconnect Electricity Maps?" })
    await expect(dialog.getByRole("listitem").first()).toContainText("Screen")
    await dialog.getByRole("button", { name: "Disconnect" }).click()
    await expect(idle(page).getByRole("button", { name: /^Electricity Maps/ })).toBeVisible()
    expect(await secret(page, "electricity.token")).toBe("mock")
    await undo(page).click()
    await expect(connected(page).getByRole("button", { name: /^Electricity Maps/ })).toBeVisible()
  })

  test("clears them when asked", async ({ page }) => {
    await open(page, "/sources/electricity")
    await row(page, "electricity").getByRole("button", { name: "Disconnect" }).click()
    await page.getByRole("switch", { name: "Clear its settings too" }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click()
    await expect.poll(() => secret(page, "electricity.token")).toBe("")
    expect((await stored(page, "electricity")).enabled).toBe(false)
  })
})

test("a config that cannot be written can be looked at", async ({ page }) => {
  await open(page, "/sources/homeassistant?mock=readonly")
  const ha = row(page, "homeassistant")
  await expect(ha.getByLabel("Server address")).toBeDisabled()
  await expect(ha.getByRole("button", { name: "Add an entity" })).toBeDisabled()
  await expect(ha.getByRole("button", { name: "Disconnect" })).toBeDisabled()
})

test("the page stays while the Pi does not answer", async ({ page, errors }) => {
  await open(page, "/sources/weather")
  await offline(page, true)
  const lowest = row(page, "weather").getByLabel("Lowest ISS pass")
  await lowest.fill("30")
  await lowest.press("Enter")
  await expect(lowest).toHaveValue("30")
  await expect(connected(page).getByRole("button", { name: /^Kubernetes/ })).toBeVisible()
  await offline(page, false)
  errors.length = 0
})
