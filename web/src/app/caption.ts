import { useWidgetOf } from "@/data/catalog"
import { useValue } from "@/data/changes"
import { sinceOf } from "@/data/clock"
import type { Playing } from "@/data/play"
import { useStatus } from "@/data/queries"
import { courseOf, type RackScreen, type RackState } from "@/data/rack"
import type { Status } from "@/data/types"
import { useLost, useRackTick } from "./lost"

export interface Caption {
  name: string
  /** Seconds, or a word in their place. */
  left: number | string | null
  then: string
  held: boolean
  /** More than this screen holds something, and Stop ends them all. */
  several: boolean
}

/** What a screen shows, in words, for under its disc. It changes with the seconds. */
export function useCaption(screen: RackScreen, state: RackState, playing: Playing | null): Caption {
  const { data: status } = useStatus()
  const widgetOf = useWidgetOf()
  const now = useRackTick()
  const lost = useLost()
  const wake = useValue<string>("night.end")
  const report = screen.status
  const plain = { left: null, held: false, several: false }
  if (!report) return { ...plain, name: "", then: "" }

  const course = courseOf(report, now)
  const own = widgetOf(course.entry === null ? report.role : screen.entries[course.entry].role).name
  // it stays on through the night and the regular shows
  const covered = state === "show" && status?.play?.id === report.pinned
  if (report.pinned && !report.hold && !covered && ["on", "asleep", "show"].includes(state))
    return { ...plain, name: widgetOf(report.pinned).name, then: "Until midnight" }
  switch (state) {
    case "stopped":
      return { ...plain, name: "Off", then: `It showed ${own}` }
    case "starting":
      return { ...plain, name: "Starting", then: "" }
    case "asleep":
      return { ...plain, name: "Asleep", then: status?.night.mode === "auto" ? `Wakes at ${wake}` : "" }
    case "outage":
      return { ...plain, name: "Power outage", then: `Then ${own}` }
    case "test":
      return { ...plain, name: "Test pattern", then: `Then ${own}` }
  }
  if (state === "show" && status?.play) {
    const left = playing?.kind === "show" && !lost ? playing.left : null
    const name = playing?.title ?? status.play.title
    return { ...plain, name, left, then: `Then ${own}` }
  }
  if (report.hold) {
    const left = Math.ceil(report.hold.left_secs - sinceOf(screen.index, now) / 1000)
    if (left > 0)
      return {
        name: widgetOf(report.hold.role).name,
        left: lost ? null : left,
        then: `Then ${own}`,
        held: true,
        several: holdsOf(status) > 1,
      }
  }
  if (course.left === Infinity) {
    const alone = screen.entries.length === 1
    return { ...plain, name: own, then: alone ? "Always on" : "Nothing else can show now" }
  }
  const next = report.next === null ? "" : `Then ${widgetOf(screen.entries[report.next].role).name}`
  const left = report.waiting ? "Next up" : Math.max(1, Math.ceil(course.left))
  return { ...plain, name: own, left: lost ? null : left, then: next }
}

const holdsOf = (status: Status | undefined) => status?.screens.filter((s) => s.hold).length ?? 0
