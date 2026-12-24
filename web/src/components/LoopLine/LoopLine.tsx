import { motion, useTransform } from "motion/react"

import { useLost, useRackTick } from "@/app/lost"
import { useNow, type Entry } from "@/data/clock"
import { courseOf, type Course, type RackScreen } from "@/data/rack"
import styles from "./LoopLine.module.css"

/** The loop of a screen as one thin line: a part per widget, filled up to now. */
export function LoopLine({ screen, idle = false }: { screen: RackScreen; idle?: boolean }) {
  const now = useRackTick()
  const lost = useLost()
  const course = screen.status && !idle ? courseOf(screen.status, now) : null
  if (course && lost) course.since = null
  return (
    <span className={styles.line} aria-hidden="true">
      {screen.entries.map((entry, i) => (
        <Part key={`${i}-${entry.role}`} entry={entry} place={i} course={course} />
      ))}
    </span>
  )
}

function Part({ entry, place, course }: { entry: Entry; place: number; course: Course | null }) {
  const now = useNow()
  const scaleX = useTransform(now, (t) => {
    if (!course || course.entry === null || place > course.entry) return 0
    if (place < course.entry || course.left === Infinity) return 1
    const elapsed = course.since === null ? course.elapsed : t - course.since
    return Math.min(1, Math.max(0, elapsed / course.dwell))
  })
  return (
    <span className={styles.part} data-skip={entry.skip || undefined} style={{ flexGrow: entry.secs }}>
      <motion.i style={{ scaleX }} />
    </span>
  )
}
