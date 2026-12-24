import { useReducedMotion } from "motion/react"

import { RollingTextDigits, useRollDirection } from "@/components/arc/animated-counter/animated-counter"
import styles from "./Roll.module.css"

/** A number whose digits roll to the next value, in the type around it. */
export function Roll({ value, unit }: { value: number; unit?: string }) {
  const direction = useRollDirection(value)
  const reduced = useReducedMotion() ?? false
  const text = unit ? `${value}\u00a0${unit}` : String(value)
  return (
    <span className={styles.roll}>
      <span aria-hidden="true">
        <RollingTextDigits text={text} direction={direction} reduced={reduced} />
      </span>
      <span className="sr-only">{text}</span>
    </span>
  )
}
