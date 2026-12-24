import { describe, expect, it } from "vitest"

import { widgets } from "@/data/catalog"
import type { RackScreen } from "@/data/rack"
import type { PowerStatus, RoleInfo, SourceStatus, Status } from "@/data/types"
import { duration } from "@/data/words"
import { healthOf, type Input } from "./health"

const role = (name: string, source: RoleInfo["source"], needs: string | null = null): RoleInfo => ({
  name,
  title: name,
  group: "",
  description: "",
  needs,
  source,
  color: "#fff",
  available: true,
  reason: null,
})
const ROLES = [
  role("cpu", "kubernetes"),
  role("mem", "kubernetes"),
  role("pods", "kubernetes"),
  role("deploys", "kubernetes"),
  role("printer", "bambu"),
  role("weather", "weather"),
  role("rain", "weather"),
  role("music", "spotify", "Spotify or Jellyfin"),
]
const widgetOf = (id: string) => widgets(ROLES.filter((r) => r.name === id))[0]
const screen = (index: number, ...roles: string[]): RackScreen => ({
  index,
  name: `Screen ${index + 1}`,
  entries: roles.map((r) => ({ role: r, secs: 15 })),
  status: null,
})
const source = (id: SourceStatus["id"], name: string, bad: Partial<SourceStatus> | null = null) =>
  ({
    id,
    name,
    state: "connected",
    detail: "",
    problem: null,
    fix: null,
    field: null,
    ...bad,
  }) as SourceStatus
const down = (problem: string, fix: string, field: string | null = null) =>
  ({ state: "attention", detail: "Last answer 4 min ago", problem, fix, field }) as const

const input = (over: Partial<Input>): Input => ({
  sources: [source("kubernetes", "Kubernetes")],
  screens: [screen(0, "cpu", "mem"), screen(1, "pods", "printer")],
  widgetOf,
  status: { links: [], tiles: [], gifs: [] } as unknown as Status,
  power: undefined,
  ...over,
})
const PRINTER = down(
  "The printer does not answer at 192.168.1.50.",
  "Check that the printer is on.",
  "bambu.host"
)

describe("healthOf", () => {
  it("has one calm sentence when all is well", () => {
    expect(healthOf(input({}))).toEqual({ troubles: [], aside: [], line: "Everything is running" })
  })

  it("names the widget without data, why, and the setting that fixes it", () => {
    const { troubles } = healthOf(input({ sources: [source("bambu", "Bambu Lab", PRINTER)] }))
    expect(troubles).toEqual([
      {
        id: "bambu",
        title: "3D printer on Screen 2 has no data",
        text: "The printer does not answer at 192.168.1.50. Check that the printer is on.",
        action: { label: "Fix Bambu Lab", to: "/sources/bambu#bambu-host" },
      },
    ])
  })

  it("keeps a source that is on no screen out of the way", () => {
    const { troubles, aside, line } = healthOf(
      input({ screens: [screen(0, "cpu")], sources: [source("bambu", "Bambu Lab", PRINTER)] })
    )
    expect(troubles).toEqual([])
    expect(aside).toHaveLength(1)
    expect(line).toBe("Everything on the rack is running, Bambu Lab is offline")
  })

  it("blames only the widgets of the link that is down", () => {
    const links = [
      { name: "Kubernetes", state: "ok", detail: "" },
      { name: "Argo CD", state: "down", detail: "" },
    ]
    const status = { links, tiles: [], gifs: [] } as unknown as Status
    const sources = [source("kubernetes", "Kubernetes", down("Argo CD does not answer.", "Check it."))]
    expect(healthOf(input({ sources, status })).troubles).toEqual([])
    const screens = [screen(0, "cpu", "deploys")]
    expect(healthOf(input({ sources, status, screens })).troubles[0].title).toBe(
      "Deploys on Screen 1 has no data"
    )
  })

  it("counts the widgets when there are many", () => {
    const sources = [source("kubernetes", "Kubernetes", down("The cluster does not answer.", "Check it."))]
    expect(healthOf(input({ sources })).troubles[0].title).toBe("3 widgets have no data")
    const screens = [screen(0, "cpu", "mem"), screen(1, "printer")]
    expect(healthOf(input({ sources, screens })).troubles[0].title).toBe(
      "CPU and Memory on Screen 1 have no data"
    )
    const twice = [screen(0, "cpu"), screen(2, "cpu")]
    expect(healthOf(input({ sources, screens: twice })).troubles[0].title).toBe(
      "CPU on Screens 1 and 3 has no data"
    )
  })

  it("says what is not set up", () => {
    const sources = [source("spotify", "Spotify", { state: "off" })]
    const { troubles } = healthOf(input({ sources, screens: [screen(2, "music")] }))
    expect(troubles[0]).toMatchObject({
      title: "Music on Screen 3 is not set up",
      text: "It needs Spotify, which is not set up yet.",
      action: { label: "Set up Spotify", to: "/sources/spotify" },
    })
  })

  it("puts a power cut before everything else", () => {
    const power = {
      mode: "dry",
      state: { state: "on_battery", since: 0 },
      ups: { on_battery: true, runtime_secs: 940, charge_pct: 64 },
    } as unknown as PowerStatus
    const { troubles } = healthOf(input({ power, sources: [source("bambu", "Bambu Lab", PRINTER)] }))
    expect(troubles.map((t) => t.id)).toEqual(["power", "bambu"])
    expect(troubles[0].text).toBe(
      "The battery lasts about 16 min and is at 64%. The rack does not shut down by itself: automatic shutdown is not armed."
    )
  })

  it("does not call a cluster with a lost node all right", () => {
    const tiles = [
      { key: "nodes", value: "6/7", tone: "bad" },
      { key: "alerts", value: "2", tone: "warn" },
    ]
    const status = { links: [], gifs: [], tiles } as unknown as Status
    expect(healthOf(input({ status })).line).toBe(
      "The screens are running, 1 node is not ready and 2 alerts are firing"
    )
  })
})

it("tells a time in the unit that fits", () => {
  expect([45, 720, 3600, 4800].map(duration)).toEqual(["45 s", "12 min", "1 h", "1 h 20 min"])
})
