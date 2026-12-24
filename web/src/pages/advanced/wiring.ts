// How the panels are wired, and what cannot work. The Pi saves any pins and
// finds out when it opens the panels, which then stay dark. These are the rules
// of the driver (crates/display/src/gc9a01.rs) and of the GPIO header.

import type { ScreenCfg } from "@/data/types"
import { list } from "@/data/words"

export type Pin = "spi" | "cs" | "dc" | "rst"
export type Wires = Pick<ScreenCfg, Pin>

export const PIN_NAMES: Record<Pin, string> = {
  spi: "SPI bus",
  cs: "Chip select",
  dc: "DC pin",
  rst: "Reset pin",
}
const MAX_GPIO = 27
/** What each bus uses itself: the clock, the data, and a line for each chip select. */
const BUS = [
  { clock: 11, data: 10, select: [8, 7] },
  { clock: 21, data: 20, select: [18, 17, 16] },
]

export interface Trouble {
  screen: number
  pin: Pin
  text: string
}

export function troubleIn(screens: Wires[]): Trouble[] {
  const out: Trouble[] = []
  const say = (screen: number, pin: Pin, text: string) => {
    if (!out.some((t) => t.screen === screen && t.pin === pin)) out.push({ screen, pin, text })
  }
  screens.forEach((s, i) => {
    const bus = BUS[s.spi]
    if (!bus) say(i, "spi", "Screens go on SPI 0 or 1.")
    else if (!Number.isInteger(s.cs) || s.cs < 0 || s.cs >= bus.select.length)
      say(i, "cs", `SPI ${s.spi} has chip select ${list(bus.select.map((_, cs) => cs))}.`)
    screens.forEach((other, j) => {
      if (j !== i && other.spi === s.spi && other.cs === s.cs)
        say(i, "cs", `Screen ${j + 1} is on the same line. Each screen needs its own.`)
    })
    for (const pin of ["dc", "rst"] as const) {
      const gpio = s[pin]
      if (!Number.isInteger(gpio) || gpio < 0 || gpio > MAX_GPIO) {
        say(i, pin, `GPIO pins go from 0 to ${MAX_GPIO}.`)
        continue
      }
      screens.forEach((other, j) => {
        for (const taken of ["dc", "rst"] as const)
          if (other[taken] === gpio && (j !== i || taken !== pin))
            say(
              i,
              pin,
              `GPIO ${gpio} is also the ${PIN_NAMES[taken]} of ${j === i ? "this screen" : `Screen ${j + 1}`}.`
            )
        const used = BUS[other.spi]
        if (!used) return
        if (gpio === used.clock || gpio === used.data)
          say(
            i,
            pin,
            `GPIO ${gpio} carries the ${gpio === used.clock ? "clock" : "picture"} of SPI ${other.spi}.`
          )
        if (gpio === used.select[other.cs]) say(i, pin, `GPIO ${gpio} is the chip select of Screen ${j + 1}.`)
      })
    }
  })
  return out
}

/** The pins to connect a panel to, by their GPIO number. */
export function wiresOf({ spi, cs, dc, rst }: Wires): { name: string; gpio: number | null }[] {
  const bus = BUS[spi]
  return [
    { name: "Clock", gpio: bus?.clock ?? null },
    { name: "Data", gpio: bus?.data ?? null },
    { name: "Chip select", gpio: bus?.select[cs] ?? null },
    { name: "DC", gpio: dc },
    { name: "Reset", gpio: rst },
  ]
}

const PIXELS = 240 * 240
/** How long one whole picture takes on the wire, in ms: 16 bits for each pixel. */
export const pictureMs = (hz: number) => ((PIXELS * 16) / hz) * 1000

/** SPI 1 sends at most 16 KB at a time, whatever is set (`AUX_CHUNK`). */
export const chunkOn = (bus: number, chunk: number) => (bus === 1 ? Math.min(chunk, 16384) : chunk)
