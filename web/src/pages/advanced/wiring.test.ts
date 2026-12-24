import { describe, expect, it } from "vitest"

import { defaultConfig } from "@/data/mock/config"
import { chunkOn, pictureMs, troubleIn, wiresOf } from "./wiring"

const rack = () => defaultConfig().screens
const wired = (screen: number, edit: Partial<ReturnType<typeof rack>[number]>) =>
  rack().map((s, i) => (i === screen ? { ...s, ...edit } : s))
const said = (screens: ReturnType<typeof rack>) => troubleIn(screens).map((t) => [t.screen, t.pin, t.text])

describe("wires that cannot work", () => {
  it("finds nothing wrong with a rack that runs", () => {
    expect(troubleIn(rack())).toEqual([])
  })
  it("tells both screens about a pin that is used twice", () => {
    expect(said(wired(2, { dc: 6 }))).toEqual([
      [0, "dc", "GPIO 6 is also the DC pin of Screen 3."],
      [2, "dc", "GPIO 6 is also the DC pin of Screen 1."],
    ])
    expect(said(wired(0, { rst: 6 }))).toEqual([
      [0, "dc", "GPIO 6 is also the Reset pin of this screen."],
      [0, "rst", "GPIO 6 is also the DC pin of this screen."],
    ])
  })
  it("knows that two screens on one line show the same", () => {
    expect(said(wired(1, { cs: 0 })).map((t) => t.slice(0, 2))).toEqual([
      [0, "cs"],
      [1, "cs"],
    ])
  })
  it("knows the pins that the bus needs itself", () => {
    expect(said(wired(0, { dc: 10 }))).toEqual([[0, "dc", "GPIO 10 carries the picture of SPI 0."]])
    expect(said(wired(0, { rst: 21 }))).toEqual([[0, "rst", "GPIO 21 carries the clock of SPI 1."]])
    expect(said(wired(0, { dc: 17 }))).toEqual([[0, "dc", "GPIO 17 is the chip select of Screen 4."]])
    // nothing is on that line
    expect(said(wired(0, { dc: 16 }))).toEqual([])
  })
  it("knows what there is", () => {
    expect(said(wired(0, { spi: 2 }))).toEqual([[0, "spi", "Screens go on SPI 0 or 1."]])
    expect(said(wired(0, { cs: 2 }))).toEqual([[0, "cs", "SPI 0 has chip select 0 and 1."]])
    expect(said(wired(0, { dc: 28 }))).toEqual([[0, "dc", "GPIO pins go from 0 to 27."]])
    expect(said(wired(3, { cs: 2 }))).toEqual([])
  })
})

it("names the pins to connect", () => {
  expect(wiresOf(rack()[3]).map((w) => w.gpio)).toEqual([21, 20, 17, 4, 27])
})

it("knows how long a picture takes", () => {
  expect(pictureMs(50_000_000)).toBeCloseTo(18.4, 1)
  expect(chunkOn(0, 65536)).toBe(65536)
  expect(chunkOn(1, 65536)).toBe(16384)
})
