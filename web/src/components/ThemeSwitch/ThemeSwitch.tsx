import { Moon, Sun } from "lucide-react"

import { useTheme } from "@/app/theme"
import { Button } from "@/components/arc/button/button"
import styles from "./ThemeSwitch.module.css"

/** Light or dark, at the top right of a page. Settings has the third choice, as the device says. */
export function ThemeSwitch() {
  const { shown, setTheme } = useTheme()
  const next = shown === "dark" ? "light" : "dark"
  return (
    <Button
      variant="ghost"
      iconOnly
      className={styles.theme}
      aria-label={`Use ${next} theme`}
      onClick={() => setTheme(next)}
    >
      {shown === "dark" ? (
        <Sun size={20} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Moon size={20} strokeWidth={1.75} aria-hidden="true" />
      )}
    </Button>
  )
}
