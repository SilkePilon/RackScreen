// An update as the page tells it. The Pi runs `rackscreen update`, which prints
// a line for each step (crates/ops/src/update.rs) and restarts the service in
// the middle of it; how it ended is only known after that.

import type { UpdateState } from "@/data/types"

export const STAGES = ["Check", "Download", "Install", "Restart"] as const

const STAGE_OF: [start: string, stage: number][] = [
  ["Check", 0],
  ["Download", 1],
  ["Verify", 1],
  ["Install", 2],
  ["Poll SPI1", 2],
  ["Restart", 3],
]

export interface Progress {
  stage: number
  /** Of the download, 0 to 100. */
  pct: number | null
}

export function progressOf(log: string[]): Progress {
  let stage = 0
  let pct: number | null = null
  for (const line of log) {
    const begun = /^\.\. (.+)$/.exec(line)
    if (begun) {
      stage = Math.max(stage, STAGE_OF.find(([start]) => begun[1].startsWith(start))?.[1] ?? stage)
      pct = null
    }
    const part = /^\s+(\d+) %$/.exec(line)
    if (part) pct = Number(part[1])
  }
  return { stage, pct }
}

/** What this browser asked for, kept over the restart and the login after it. */
export interface Asked {
  from: string
  to: string | null
  /** The page has loaded itself again since, so it is the new one. */
  fresh?: boolean
}

export type Outcome =
  | { state: "running"; progress: Progress }
  | { state: "updated"; version: string }
  /** There was nothing to install. */
  | { state: "same"; version: string }
  | { state: "failed"; version: string; why: string }

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/([^.!?])$/, "$1.")
const whyOf = (log: string[]) => {
  const failed = log.findLast((l) => l.startsWith("FAIL "))?.slice(5)
  const last = log.findLast((l) => !l.startsWith("$") && l !== "update failed")
  return sentence((failed ?? last ?? "the Pi did not say why").replace(/^error: /, ""))
}

/** Null when there is nothing to tell. A failed job is told to everyone, a good end to who asked for it. */
export function outcomeOf({ current, job }: UpdateState, asked: Asked | null): Outcome | null {
  switch (job.state) {
    case "running":
      return { state: "running", progress: progressOf(job.log) }
    case "failed":
      return { state: "failed", version: current, why: whyOf(job.log) }
    default:
      if (!asked) return null
      if (asked.from !== current) return { state: "updated", version: current }
      return job.state === "done" ? { state: "same", version: current } : null
  }
}
