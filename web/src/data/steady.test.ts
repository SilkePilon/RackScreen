import { describe, expect, it } from "vitest"

import { statusOf, UPS } from "@/pages/power/power.fixture"
import { askSteady, risksOf } from "./steady"

const out = { ups: { ...UPS, on_battery: true } }

describe("what gets in the way of a shutdown", () => {
  it("is a restart of the service, and another cluster", () => {
    expect(risksOf(["web.password"])).toEqual(["restart"])
    expect(risksOf(["k8s.kubeconfig", "web.port"])).toEqual(["restart", "cluster"])
    expect(risksOf(["display.fps", "power.mode"])).toEqual([])
  })
  it("is not asked about on mains, or when the Pi does not say", () => {
    for (const risk of ["restart", "cluster"] as const) {
      expect(askSteady(risk, statusOf())).toBeNull()
      expect(askSteady(risk, null)).toBeNull()
    }
  })
  it("is asked about while the power is out or a run is going on", () => {
    expect(askSteady("restart", statusOf(out))!.text).toContain("from zero again")
    expect(askSteady("cluster", statusOf(out))!.text).toContain("The power is out")
    const real = statusOf({
      ...out,
      state: { state: "stopping_apps", kind: "real", trigger: "manual", started: 0 },
    } as Parameters<typeof statusOf>[0])
    expect(askSteady("restart", real)!.text).toContain("The restart stops it")
    expect(askSteady("cluster", real)!.text).toContain("A shutdown is going on")
  })
})
