import { motion, useTransform } from "motion/react"

import { useLost, useRackTick } from "@/app/lost"
import { useNow } from "@/data/clock"
import { courseOf } from "@/data/rack"
import type { ScreenStatus } from "@/data/types"
import styles from "./Timeline.module.css"

interface Props {
  status: ScreenStatus
  /** The block as it is drawn now, which can be another than the rack has while its edge is pulled. */
  secs: number
  length: number
  tall: boolean
  /** Something else covers the loop. */
  paused: boolean
}

/**
 * Where a screen is in its own loop: a place in the block that is on. It rests
 * at the end while the screen waits for its turn to change, and is not there when
 * there is nothing to change to.
 */
export function Marker({ status, secs, length, tall, paused }: Props) {
  const tick = useRackTick()
  const lost = useLost()
  const now = useNow()
  const { since, elapsed, left } = courseOf(status, tick)
  const at = useTransform(now, (t) => {
    const ran = since === null || lost ? elapsed : t - since
    return Math.min(1, Math.max(0, ran / secs)) * length
  })
  if (left === Infinity) return null
  return (
    <motion.i
      className={styles.marker}
      data-marker={status.index}
      data-paused={paused || undefined}
      style={tall ? { y: at } : { x: at }}
      aria-hidden="true"
    />
  )
}
