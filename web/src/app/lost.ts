// Whether the Pi still answers. One lost report is nothing; a few seconds of
// silence is.

import { useState, useSyncExternalStore } from "react"

import { useTick } from "@/data/clock"
import { keys, queryClient } from "@/data/query-client"

const SILENT_MS = 4500
/** Sooner when a request has failed since. */
const FAILING_MS = 2500

export interface Contact {
  /** When the last report came in. */
  heard: number
  /** Since when the page is on screen: a tab in the background asks nothing. */
  shown: number
  /** The newest request failed. */
  failing: boolean
}

export const isLost = ({ heard, shown, failing }: Contact, now: number) =>
  now - Math.max(heard, shown) > (failing ? FAILING_MS : SILENT_MS)

let shown = Date.now()
if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") shown = Date.now()
  })

function lost(): boolean {
  if (document.visibilityState === "hidden") return false
  const report = queryClient.getQueryState(keys.status)
  if (!report) return false
  return isLost({ heard: report.dataUpdatedAt, shown, failing: report.status === "error" }, Date.now())
}
function check(fn: () => void) {
  const timer = setInterval(fn, 500)
  const stop = queryClient.getQueryCache().subscribe(fn)
  return () => {
    clearInterval(timer)
    stop()
  }
}

/** True while the Pi does not answer. */
export const useLost = (): boolean => useSyncExternalStore(check, lost)

/** `useTick` for what the rack does. It stands still while the Pi does not answer: from there on it is a guess. */
export function useRackTick(): number {
  const tick = useTick()
  const lost = useLost()
  const [still, setStill] = useState<number | null>(null)
  if (lost !== (still !== null)) setStill(lost ? tick : null)
  return still ?? tick
}
