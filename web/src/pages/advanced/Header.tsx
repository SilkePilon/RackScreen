import { HEADER } from "./board"
import type { ScreenCfg } from "@/data/types"
import { list } from "@/data/words"
import { wiresOf, type Trouble } from "./wiring"
import styles from "./Header.module.css"

interface Use {
  screens: number[]
  name: string
}

/** What every used GPIO does, and for whom. */
function usesOf(screens: ScreenCfg[]): Map<number, Use> {
  const uses = new Map<number, Use>()
  screens.forEach((s, i) => {
    for (const { name, gpio } of wiresOf(s)) {
      if (gpio === null) continue
      const use = uses.get(gpio)
      if (use) use.screens.push(i)
      else uses.set(gpio, { screens: [i], name })
    }
  })
  return uses
}

/** The board of the Pi with its 40 pins, and the ones of each screen in its color. */
export function Header(props: { screens: ScreenCfg[]; troubles: Trouble[]; over: number | null }) {
  const { screens, troubles, over } = props
  const uses = usesOf(screens)
  const bad = new Set(
    troubles.flatMap((t) => (t.pin === "dc" || t.pin === "rst" ? [screens[t.screen][t.pin]] : []))
  )
  const pin = (at: number) => {
    const what = HEADER[at]
    const use = typeof what === "number" ? uses.get(what) : undefined
    const owner = use && new Set(use.screens).size === 1 ? use.screens[0] : undefined
    const wrong = typeof what === "number" && bad.has(what)
    return (
      <li
        key={at}
        data-screen={owner}
        data-shared={(use && owner === undefined) || undefined}
        data-wrong={wrong || undefined}
        data-dim={(over !== null && !use?.screens.includes(over)) || undefined}
        title={
          use
            ? `Pin ${at + 1}, GPIO ${what}: ${use.name.toLowerCase()} of Screen ${list([...new Set(use.screens)].map((s) => s + 1))}`
            : `Pin ${at + 1}, ${typeof what === "number" ? `GPIO ${what}, free` : what}`
        }
      >
        <i>{typeof what === "number" ? what : null}</i>
        <span>{use ? SHORT[use.name] : typeof what === "number" ? "" : what}</span>
      </li>
    )
  }
  const rows = [1, 0].map((side) => HEADER.map((_, at) => at).filter((at) => at % 2 === side))
  return (
    <figure className={styles.board} aria-label="The 40 pins of the Pi">
      <div tabIndex={0} role="group" aria-label="Pins">
        {rows.map((row, side) => (
          <ol key={side} data-side={side ? "odd" : "even"}>
            {row.map(pin)}
          </ol>
        ))}
      </div>
      <figcaption>
        Pin 1 is at the bottom left, next to the corner of the board. The numbers are GPIO numbers.
      </figcaption>
    </figure>
  )
}

const SHORT: Record<string, string> = {
  Clock: "Clock",
  Data: "Data",
  "Chip select": "Select",
  DC: "DC",
  Reset: "Reset",
}
