import { useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useNavigate } from "react-router"

import { useLost, useRackTick } from "@/app/lost"
import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Disc } from "@/components/Disc/Disc"
import { Library, preloadLibrary } from "@/components/Library/Library"
import { LoopLine } from "@/components/LoopLine/LoopLine"
import { Roll } from "@/components/Roll/Roll"
import { useWidgetOf } from "@/data/catalog"
import { useValue } from "@/data/changes"
import { sinceOf } from "@/data/clock"
import { showWidget, type Playing } from "@/data/play"
import { useStatus } from "@/data/queries"
import { courseOf, type RackScreen, type RackState } from "@/data/rack"
import type { Status } from "@/data/types"
import { StopButton } from "./Health"
import styles from "./Home.module.css"

const HOLD_SECS = 30

interface Props {
  screen: RackScreen
  state: RackState
  playing: Playing | null
  /** Why nothing can go on the screen now. */
  blocked: string | null
}

/** One screen as it is now, with what it shows and what comes. A click shows something else on it. */
export function Stage({ screen, state, playing, blocked }: Props) {
  const [picking, setPicking] = useState(false)
  const navigate = useNavigate()
  const { name, left, then, held, several } = useCaption(screen, state, playing)
  const reduced = useReducedMotion()
  return (
    <li className={styles.stage}>
      <button
        type="button"
        className={styles.disc}
        aria-haspopup="dialog"
        aria-label={`${screen.name}${name ? ` shows ${name}` : ""}. Show something else`}
        onClick={() => setPicking(true)}
        onPointerEnter={preloadLibrary}
        onFocus={preloadLibrary}
      >
        <Disc screen={screen.index} />
        <span className={styles.hint} aria-hidden="true">
          Show something else
        </span>
      </button>
      <div className={styles.caption}>
        <div className={styles.name}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.h3
              key={name}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? 0 : motionTokens.duration.standard }}
            >
              {name || "\u00a0"}
            </motion.h3>
          </AnimatePresence>
          {left !== null && (
            <span className={styles.left}>
              {typeof left === "number" ? <Roll value={left} unit="s" /> : left}
            </span>
          )}
        </div>
        <LoopLine screen={screen} idle={state !== "on" && state !== "show"} />
        <div className={styles.then}>
          <p>{then || "\u00a0"}</p>
          {held && <StopButton label={several ? "Stop all" : "Stop"} />}
        </div>
      </div>
      <Library
        open={picking}
        onClose={() => setPicking(false)}
        title={`Show on ${screen.name}`}
        description={`For ${HOLD_SECS} seconds, then its own loop goes on.`}
        purpose="now"
        blocked={blocked}
        onPick={(widget) => void showWidget(widget.id, screen.index, HOLD_SECS)}
        footer={(close) => (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              close()
              void navigate(`/screens#screen-${screen.index + 1}`)
            }}
          >
            Edit {screen.name}
          </Button>
        )}
      />
    </li>
  )
}

interface Caption {
  name: string
  /** Seconds, or a word in their place. */
  left: number | string | null
  then: string
  held: boolean
  /** More than this screen holds something, and Stop ends them all. */
  several: boolean
}

function useCaption(screen: RackScreen, state: RackState, playing: Playing | null): Caption {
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
