// Light, dark, or as the device says. index.html applies the stored choice
// before the first paint; this keeps it right from then on, in every tab.

import { useSyncExternalStore } from "react"

export const THEMES = ["light", "dark", "system"] as const
export type Theme = (typeof THEMES)[number]
export type Shown = "light" | "dark"

const KEY = "rackscreen-theme"
/** `--background` of each theme, for the browser's own bars. */
const BAR: Record<Shown, string> = { light: "#fcfcfc", dark: "#0f0f10" }

const device = matchMedia("(prefers-color-scheme: dark)")
const listeners = new Set<() => void>()

function read(): Theme {
  try {
    const stored = localStorage.getItem(KEY)
    return THEMES.find((t) => t === stored) ?? "system"
  } catch {
    return "system"
  }
}

let theme = read()
const shownNow = (): Shown => (theme === "system" ? (device.matches ? "dark" : "light") : theme)

function apply() {
  const root = document.documentElement
  const shown = shownNow()
  if (root.dataset.theme !== shown) {
    // everything changes in one frame, instead of each element in its own time
    const still = document.createElement("style")
    still.textContent = "*,*::before,*::after{transition:none!important}"
    document.head.append(still)
    root.dataset.theme = shown
    void getComputedStyle(document.body).color
    requestAnimationFrame(() => still.remove())
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", BAR[shown])
  listeners.forEach((fn) => fn())
}

export function setTheme(next: Theme) {
  theme = next
  try {
    localStorage.setItem(KEY, next)
  } catch {
    // private windows may refuse; the choice then lasts as long as the page
  }
  apply()
}

device.addEventListener("change", apply)
addEventListener("storage", (e) => {
  if (e.key !== KEY && e.key !== null) return
  theme = read()
  apply()
})

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const current = () => theme

/** The choice, and what it comes down to on this device. */
export function useTheme(): { theme: Theme; shown: Shown; setTheme: (theme: Theme) => void } {
  return {
    theme: useSyncExternalStore(subscribe, current),
    shown: useSyncExternalStore(subscribe, shownNow),
    setTheme,
  }
}
