import { dock, expect, offline, test } from "./app.ts"

test("a Pi that does not answer, until it does", async ({ page }) => {
  await page.goto("/?mock=offline")
  await expect(page.getByRole("heading", { name: "RackScreen does not answer" })).toBeVisible()
  await expect(dock(page)).toHaveCount(0)
  await offline(page, false)
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible()
})

test("a lost connection keeps the last state on the page", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator("[data-screen]")).toHaveCount(4)
  await offline(page, true)
  await expect(page.getByRole("status").getByText("Reconnecting")).toBeAttached({ timeout: 8000 })
  await expect(page.getByRole("main")).toHaveAttribute("data-lost", "true")
  await expect(page.locator("[data-screen]")).toHaveCount(4)
  await offline(page, false)
  await expect(page.getByRole("status").getByText("Reconnecting")).toHaveCount(0)
  await expect(page.getByRole("main")).not.toHaveAttribute("data-lost")
})

test("stopped panels can be started", async ({ page }) => {
  await page.goto("/?mock=stopped")
  await expect(page.getByText("The panels are stopped")).toBeVisible()
  await page.getByRole("button", { name: "Start the panels" }).click()
  await expect(page.getByText("The panels are stopped")).toHaveCount(0)
})

test("a config file that cannot be written says how to fix it", async ({ page }) => {
  await page.goto("/settings?mock=readonly")
  await expect(page.getByText("Changes cannot be saved")).toBeVisible()
  await expect(page.getByRole("button", { name: "Copy command" })).toBeVisible()
})

test("the login refuses a wrong password and opens the page that was asked for", async ({ page }) => {
  await page.goto("/power?mock=login")
  const field = page.getByLabel("Password", { exact: true })
  await field.fill("nope")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alert")).toHaveText("That is not the password. Try again.")
  await expect(field).toBeFocused()
  await page.keyboard.type("rackscreen")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("heading", { level: 1, name: "Power" })).toBeVisible()
})

test("a page that does not exist leads home", async ({ page }) => {
  await page.goto("/nothing-here")
  await page.getByRole("button", { name: "Go to Home" }).click()
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible()
})
