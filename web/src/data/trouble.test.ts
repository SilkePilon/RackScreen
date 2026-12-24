import { describe, expect, it } from "vitest"

import { widgets } from "./catalog"
import { lackOf } from "./trouble"
import type { RoleInfo, SourceStatus } from "./types"

const widget = (over: Partial<RoleInfo> = {}) =>
  widgets([
    {
      name: "cpu",
      title: "CPU",
      group: "",
      description: "",
      needs: null,
      source: "kubernetes",
      color: "",
      available: true,
      reason: null,
      ...over,
    },
  ])[0]
const source = (over: Partial<SourceStatus> = {}): SourceStatus => ({
  id: "kubernetes",
  name: "Kubernetes",
  state: "connected",
  detail: "",
  age_secs: 1,
  problem: null,
  fix: null,
  field: null,
  widgets: ["cpu", "pods"],
  ...over,
})
const link = (name: string) => ({ name, state: "down" as const, detail: "" })

describe("lackOf", () => {
  it("is nothing for a widget that has data", () => {
    expect(lackOf(widget(), [source()], { links: [], gifs: [] })).toBeNull()
    expect(lackOf(widget(), undefined, undefined)).toBeNull()
  })

  it("says why the rack passes one, and where to look", () => {
    const sen = widget({ name: "sen", source: "sen", available: false, reason: "It is night there." })
    expect(lackOf(sen, [], undefined)).toEqual({
      passed: true,
      text: "It is night there.",
      action: { label: "Open Sen", to: "/sources/sen" },
    })
  })

  it("names the source that is not set up", () => {
    const music = widget({ name: "music", source: "spotify", needs: "Spotify or Jellyfin" })
    expect(lackOf(music, [], undefined)).toMatchObject({
      passed: false,
      action: { label: "Set up Spotify", to: "/sources/spotify" },
    })
  })

  it("only blames the part of a source that the widget needs", () => {
    const down = [source({ state: "attention", problem: "Prometheus does not answer." })]
    const status = { links: [link("Prometheus")], gifs: [] }
    expect(lackOf(widget(), down, status)?.text).toBe("Prometheus does not answer.")
    expect(lackOf(widget({ name: "pods" }), down, status)).toBeNull()
  })

  it("knows a GIF that does not load", () => {
    const gif = {
      name: "nod",
      used: true,
      state: "error" as const,
      frames: null,
      bytes: null,
      error: "HTTP 404",
    }
    const lack = lackOf(widget({ name: "gif:nod", source: "gif-search" }), [], { links: [], gifs: [gif] })
    expect(lack?.text).toMatch(/^HTTP 404\. Remove the GIF/)
  })
})
