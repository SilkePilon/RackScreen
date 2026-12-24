import { useRef, type KeyboardEvent } from "react"

import { THEMES, useTheme, type Theme } from "@/app/theme"
import { Section } from "./Section"
import styles from "./Settings.module.css"

const NAMES: Record<Theme, string> = { light: "Light", dark: "Dark", system: "Like this device" }

/** Kept in this browser, not on the Pi. */
export function Appearance() {
  const { theme, setTheme } = useTheme()
  const box = useRef<HTMLDivElement>(null)
  const key = (e: KeyboardEvent, i: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (step === undefined) return
    e.preventDefault()
    const to = (i + step + THEMES.length) % THEMES.length
    box.current?.querySelectorAll<HTMLElement>("[role=radio]")[to].focus()
    setTheme(THEMES[to])
  }
  return (
    <Section id="appearance" title="Appearance" about="Only for this browser.">
      <div ref={box} className={styles.themes} role="radiogroup" aria-label="Appearance">
        {THEMES.map((t, i) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={t === theme}
            tabIndex={t === theme ? 0 : -1}
            className={styles.theme}
            onClick={() => setTheme(t)}
            onKeyDown={(e) => key(e, i)}
          >
            <span className={styles.window} aria-hidden="true">
              {(t === "system" ? (["light", "dark"] as const) : [t]).map((shown) => (
                <span key={shown} data-shown={shown}>
                  <i />
                  <b />
                  <b />
                  <b />
                  <b />
                </span>
              ))}
            </span>
            {NAMES[t]}
          </button>
        ))}
      </div>
    </Section>
  )
}
