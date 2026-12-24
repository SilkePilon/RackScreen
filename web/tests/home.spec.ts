import { dock, expect, offline, PHONE, test, type Page } from "./app.ts"

const slider = (page: Page) => page.getByRole("slider", { name: "Time in the last 24 hours" })
const tapePieces = (page: Page) =>
  page.locator("section", { hasText: "Now and next" }).locator("[data-piece]")

test("one line when all is well, with the details behind it", async ({ page }) => {
  await page.goto("/")
  const line = page.getByRole("button", { name: "Everything is running" })
  await expect(line).toHaveAttribute("aria-expanded", "false")
  await line.click()
  for (const name of ["Nodes ready", "Pods running", "Alerts", "Rack power", "UPS", "Pi temperature"])
    await expect(page.getByRole("term").filter({ hasText: name })).toBeVisible()
  await line.click()
  await expect(page.getByRole("term")).toHaveCount(0)
})

test("a widget without data is in the line, with the way to its source", async ({ page }) => {
  await page.goto("/?mock=attention")
  await expect(page.getByRole("status").getByText("3D printer on Screen 2 has no data")).toBeVisible()
  await expect(page.getByText("The printer does not answer at 192.168.1.50")).toBeVisible()
  await page.getByRole("button", { name: "Fix Bambu Lab" }).click()
  await expect(page).toHaveURL(/\/sources\/bambu#bambu-host$/)
})

test("a power cut comes first and leads to Power", async ({ page }) => {
  await page.goto("/?mock=battery,attention")
  await expect(page.getByRole("status").getByText("The power is out")).toBeVisible()
  await expect(page.getByRole("button", { name: "1 more problem" })).toBeVisible()
  await page.getByRole("button", { name: "Open Power" }).click()
  await expect(page).toHaveURL(/\/power$/)
})

test("a show plays from Home and stops there", async ({ page }) => {
  await page.goto("/")
  const show = page.getByRole("button", { name: /^Play / }).first()
  const name = (await show.getAttribute("aria-label"))!.replace("Play ", "")
  await show.click()
  await expect(page.getByRole("heading", { name: `${name} is playing` })).toBeVisible()
  await expect(page.getByRole("listitem").getByRole("heading", { name })).toHaveCount(4)
  await expect(page.getByRole("button", { name: /^Play / }).first()).toHaveAttribute("aria-disabled", "true")
  await page.getByRole("status").getByRole("button", { name: "Stop", exact: true }).click()
  await expect(page.getByRole("button", { name: "Everything is running" })).toBeVisible()
  await expect(page.getByRole("button", { name: `Play ${name}` })).toBeVisible()
})

for (const [width, height] of [
  [1440, 900],
  [1440, 700],
  [820, 1100],
  [820, 700],
  [390, 844],
  [390, 700],
])
  test(`what comes next starts in view at ${width} by ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto("/")
    const bar = (await dock(page).boundingBox())!
    const head = (await page.getByRole("heading", { name: "Now and next" }).boundingBox())!
    expect(head.y + head.height).toBeLessThan(bar.y)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  })

test("the tape runs on without a jump, whatever comes in", async ({ page }) => {
  await page.goto("/")
  await expect(tapePieces(page).first()).toBeVisible()
  const steps = await page.evaluate(
    () =>
      new Promise<{ back: number; most: number; moved: number }>((resolve) => {
        const last = new Map<Element, { x: number; t: number }>()
        const seen = { back: 0, most: 0, moved: 0 }
        const start = performance.now()
        const look = (t: number) => {
          for (const el of document.querySelectorAll<HTMLElement>("[data-piece]")) {
            const x = new DOMMatrix(getComputedStyle(el).transform).m41
            const old = last.get(el)
            // a frame that came late says nothing about how smooth it is
            if (old && t - old.t < 40) {
              const step = old.x - x
              seen.back = Math.max(seen.back, -step)
              // over what the clock asks for, 10 px in a second
              seen.most = Math.max(seen.most, step - ((t - old.t) / 1000) * 10.2)
              seen.moved += step
            }
            last.set(el, { x, t })
          }
          if (t - start < 6000) requestAnimationFrame(look)
          else resolve(seen)
        }
        requestAnimationFrame(look)
      })
  )
  expect(steps.moved).toBeGreaterThan(100)
  expect(steps.back).toBeLessThan(1.5)
  expect(steps.most).toBeLessThan(3)
})

test("the tape stands still when the Pi is silent", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("button", { name: "Everything is running" })).toBeVisible()
  await offline(page, true)
  await expect(page.getByRole("main")).toHaveAttribute("data-lost", "true", { timeout: 8000 })
  const at = () =>
    tapePieces(page).evaluateAll((all) => all.map((e) => (e as HTMLElement).style.transform).join())
  await expect
    .poll(async () => {
      const before = await at()
      await page.waitForTimeout(400)
      return before === (await at())
    })
    .toBe(true)
})

test("one cursor over the four charts, by mouse and by keyboard", async ({ page }) => {
  await page.goto("/")
  const cpu = page.getByRole("article", { name: /^CPU/ })
  const power = page.getByRole("article", { name: /^Rack power/ })
  await expect(cpu.getByRole("strong")).toHaveText(/^\d+%$/)
  await cpu.scrollIntoViewIfNeeded()
  const plot = (await cpu.locator("svg").boundingBox())!
  await page.mouse.move(plot.x + plot.width * 0.7, plot.y + 60)
  const time = cpu.getByText(/^\d\d:\d\d$/)
  const marks = await time.allTextContents()
  expect(await power.getByText(/^\d\d:\d\d$/).allTextContents()).toEqual(marks)
  // the hour that it was off
  await page.mouse.move(plot.x + plot.width * (106 / 287), plot.y + 60)
  await expect(cpu.getByRole("strong")).toHaveText("No data")
  await expect(power.getByRole("strong")).toHaveText("No data")
  await page.mouse.move(5, 5)
  await expect(cpu.getByRole("strong")).toHaveText(/^\d+%$/)

  await slider(page).focus()
  await page.keyboard.press("Home")
  await expect(slider(page)).toHaveAttribute(
    "aria-valuetext",
    /^Yesterday, \d\d:\d\d, CPU \d+%, Memory \d+%, Temperature \d+\s°C, Rack power \d+\sW$/
  )
  await page.keyboard.press("Escape")
  await expect(slider(page)).toHaveValue("287")
})

test("a rack that has just started says when the lines come", async ({ page }) => {
  await page.goto("/?mock=empty")
  await expect(page.getByText("Collecting, the lines start in a few minutes.")).toBeVisible()
  await expect(page.getByText("Always on")).toHaveCount(4)
  await expect(slider(page)).toHaveCount(0)
})

test("a finger leaves the cursor where it was", async ({ browser }) => {
  const page = await browser.newPage({ viewport: PHONE, hasTouch: true, isMobile: true })
  await page.goto("/")
  const cpu = page.getByRole("article", { name: /^CPU/ })
  const { width } = (await cpu.locator("svg").boundingBox())!
  await cpu.locator("svg").tap({ position: { x: (106 / 287) * width, y: 60 } })
  await expect(cpu.getByRole("strong")).toHaveText("No data")
  await page.getByRole("heading", { name: "Last 24 hours" }).tap()
  await expect(cpu.getByRole("strong")).toHaveText(/^\d+%$/)
  await page.close()
})
