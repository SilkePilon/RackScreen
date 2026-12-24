import { expect, test as base, type Page } from "@playwright/test"

export type { Page }

/** Every test fails when the page logs an error, unless it says that it expects one. */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = []
      page.on("pageerror", (e) => errors.push(e.message))
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text())
      })
      await use(errors)
      expect(errors).toEqual([])
    },
    { auto: true },
  ],
})
export { expect }

export const PHONE = { width: 390, height: 844 }

interface Mock {
  state: { config: { screens: { roles: unknown[] }[] } }
  offline: (off: boolean) => void
}

/** Turns the network to the fake Pi off or on. */
export const offline = (page: Page, off: boolean) =>
  page.evaluate((off) => (window as unknown as { __mock: Mock }).__mock.offline(off), off)

/** The loop of a screen as the fake Pi has it stored. */
export const storedLoop = (page: Page, screen: number) =>
  page.evaluate(
    (screen) =>
      (window as unknown as { __mock: Mock }).__mock.state.config.screens[screen].roles.map((r) =>
        typeof r === "string" ? r : (r as { role: string }).role
      ),
    screen
  )

export const dock = (page: Page) => page.getByRole("navigation", { name: "Main" })
export const searchBox = (page: Page) => page.getByRole("combobox", { name: "Search" })
export const option = (page: Page, name: string | RegExp) => page.getByRole("option", { name })

export async function search(page: Page, text: string) {
  await expect(dock(page)).toBeVisible()
  await page.keyboard.press("Control+k")
  await searchBox(page).fill(text)
}

/** Puts a widget at the end of a loop (0-based), through search. */
export async function addWidget(page: Page, name: string, screen: number) {
  await search(page, name)
  await option(page, new RegExp(`^${name}`))
    .first()
    .click()
  await option(page, new RegExp(`^Add to Screen ${screen + 1}`)).click()
}
