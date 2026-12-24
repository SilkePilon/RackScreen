// How the Pi is doing, in words for people. Every number can be missing.

import type { SystemInfo } from "@/data/types"
import { count } from "@/data/words"

export interface Verdict {
  tone: "good" | "warn" | "bad" | "unknown"
  title: string
  text: string
}

const SUPPLY =
  "Use a power supply of 5.1 V that gives 2.5 A or more, with a short and thick cable. Screens and USB devices take their power from it too."

const shareOf = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0)
export const diskPct = (s: SystemInfo) => s.disk && shareOf(s.disk.used_gb, s.disk.total_gb)
/** What programs can still get counts as free, also when it holds a cache now. */
export const memoryPct = (s: SystemInfo) =>
  s.memory && shareOf(s.memory.total_mb - s.memory.available_mb, s.memory.total_mb)

export function verdictOf(s: SystemInfo): Verdict {
  const has = (flag: string) => s.throttled?.flags.includes(flag) ?? false
  const temp = s.cpu.temp_c
  const [disk, memory] = [diskPct(s), memoryPct(s)]
  if (has("under_voltage"))
    return {
      tone: "bad",
      title: "The Pi gets too little power",
      text: `It runs slower now, and it can stop or lose files. ${SUPPLY}`,
    }
  if (has("throttled") || has("soft_temp_limit") || (temp !== null && temp >= 80))
    return {
      tone: "bad",
      title: "The Pi is too hot",
      text: "It runs slower to cool down. Give it more air, or a heat sink.",
    }
  if (disk !== null && disk >= 90)
    return {
      tone: "warn",
      title: "The storage is almost full",
      text: "Without room the Pi cannot save settings or install an update. Remove what you do not need.",
    }
  if (memory !== null && memory >= 92)
    return {
      tone: "warn",
      title: "The memory is almost full",
      text: "RackScreen can be stopped by the Pi when nothing is left. Fewer saved GIFs help most.",
    }
  if (has("under_voltage_since_boot"))
    return {
      tone: "warn",
      title: "The Pi got too little power for a moment",
      text: `That was after its last start, and it is over now. ${SUPPLY}`,
    }
  if (has("freq_capped"))
    return {
      tone: "warn",
      title: "The Pi runs slower than it can",
      text: "It does that when it is warm or gets little power.",
    }
  if (temp === null && disk === null && memory === null)
    return {
      tone: "unknown",
      title: "Nothing is known about this Pi",
      text: "RackScreen could not read how warm it is, or how much memory and storage it uses.",
    }
  const hot = has("throttled_since_boot") || has("soft_temp_limit_since_boot")
  return {
    tone: "good",
    title: "The Pi is doing fine",
    text: hot
      ? "It was too hot for a while after its last start. That is over now."
      : "It is cool enough and gets enough power.",
  }
}

export const warmth = (c: number) =>
  c < 60 ? "Cool" : c < 70 ? "Warm, as it may be" : c < 80 ? "Hot" : "Too hot"

const gb = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10)
export const megabytes = (mb: number) => (mb >= 1000 ? `${gb(mb / 1024)} GB` : `${Math.round(mb)} MB`)
export const gigabytes = (n: number) => `${gb(n)} GB`

/** Days and hours; the minutes only in the first hours. */
export function upFor(secs: number): string {
  const days = Math.floor(secs / 86_400)
  const hours = Math.floor((secs % 86_400) / 3600)
  const min = Math.floor((secs % 3600) / 60)
  if (days) return hours ? `${count(days, "day")} and ${count(hours, "hour")}` : count(days, "day")
  if (hours) return min ? `${count(hours, "hour")} and ${min} min` : count(hours, "hour")
  return `${min} min`
}
