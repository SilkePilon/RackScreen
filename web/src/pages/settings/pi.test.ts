import { describe, expect, it } from "vitest"

import type { SystemInfo } from "@/data/types"
import { megabytes, memoryPct, upFor, verdictOf } from "./pi"

const fine: SystemInfo = {
  model: "Raspberry Pi 5",
  os: "Debian",
  kernel: "6.6",
  arch: "aarch64",
  hostname: "rack",
  uptime_secs: 100,
  cpu: { cores: 4, usage_pct: 10, temp_c: 50, freq_mhz: 1500, load: [0, 0, 0] },
  memory: { total_mb: 1000, available_mb: 600, used_mb: 400, swap_total_mb: 0, swap_used_mb: 0 },
  disk: { path: "/", total_gb: 30, used_gb: 10 },
  process: { rss_mb: 40, cpu_pct: 5, threads: 10, uptime_secs: 90 },
  throttled: { now: false, since_boot: false, flags: [], raw: 0 },
  network: [],
}
const flags = (...flags: string[]) =>
  verdictOf({ ...fine, throttled: { now: true, since_boot: true, flags, raw: 1 } })

describe("how the Pi is doing", () => {
  it("is fine", () => {
    expect(verdictOf(fine).tone).toBe("good")
    expect(verdictOf({ ...fine, throttled: null }).tone).toBe("good")
  })
  it("tells the power before the heat that comes with it", () => {
    expect(flags("under_voltage", "throttled").title).toBe("The Pi gets too little power")
    expect(flags("throttled").title).toBe("The Pi is too hot")
    expect(flags("under_voltage_since_boot")).toMatchObject({ tone: "warn" })
    expect(flags("throttled_since_boot")).toMatchObject({ tone: "good" })
  })
  it("sees a full disk and a full memory", () => {
    expect(verdictOf({ ...fine, disk: { path: "/", total_gb: 30, used_gb: 28 } }).title).toMatch(/storage/)
    expect(verdictOf({ ...fine, memory: { ...fine.memory!, available_mb: 50 } }).title).toMatch(/memory/)
    expect(memoryPct(fine)).toBe(40)
  })
  it("says so when nothing is known", () => {
    const cpu = { cores: null, usage_pct: null, temp_c: null, freq_mhz: null, load: null }
    expect(verdictOf({ ...fine, cpu, memory: null, disk: null, throttled: null }).tone).toBe("unknown")
  })
})

it("writes sizes and times", () => {
  expect(megabytes(906)).toBe("906 MB")
  expect(megabytes(7900)).toBe("7.7 GB")
  expect(upFor(12 * 86_400 + 5 * 3600)).toBe("12 days and 5 hours")
  expect(upFor(86_400 + 60)).toBe("1 day")
  expect(upFor(3660)).toBe("1 hour and 1 min")
  expect(upFor(59)).toBe("0 min")
})
