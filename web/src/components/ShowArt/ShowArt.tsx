import { useEffect, useState } from "react"
import { useReducedMotion } from "motion/react"

import { CARD, MOMENTS, showArt } from "@/data/show-art"
import styles from "./ShowArt.module.css"

const STEP_MS = 700

interface Props {
  id: string
  /** Which of its moments; the first is the best one. */
  moment?: number
  className?: string
}

/** A still of a show. It scales freely and its pixels stay sharp. */
export function ShowArt({ id, moment = 0, className }: Props) {
  return (
    <img
      className={className ? `${styles.art} ${className}` : styles.art}
      src={showArt(id, moment)}
      alt=""
      width={CARD.width}
      height={CARD.height}
      loading="lazy"
      draggable={false}
    />
  )
}

/** The best still of a show, and one moment after the other while `on`. It fills its box. */
export function Moments({ id, on }: { id: string; on: boolean }) {
  const reduced = useReducedMotion()
  const runs = on && !reduced
  const [moment, setMoment] = useState(0)
  if (!runs && moment !== 0) setMoment(0)
  useEffect(() => {
    if (!runs) return
    const timer = setInterval(() => setMoment((m) => (m + 1) % MOMENTS), STEP_MS)
    return () => clearInterval(timer)
  }, [runs])
  /** The others are only fetched for someone who looks. */
  const [wanted, setWanted] = useState(false)
  if (runs && !wanted) setWanted(true)
  return (
    <span className={styles.moments}>
      <ShowArt id={id} />
      {wanted &&
        Array.from({ length: MOMENTS - 1 }, (_, i) => (
          <span key={i} data-on={moment === i + 1 || undefined}>
            <ShowArt id={id} moment={i + 1} />
          </span>
        ))}
    </span>
  )
}

/** Whether someone points at it, or has the keyboard on it. */
export function usePointed() {
  const [pointed, setPointed] = useState(false)
  return {
    pointed,
    handlers: {
      onPointerEnter: (e: React.PointerEvent) => e.pointerType !== "touch" && setPointed(true),
      onPointerLeave: () => setPointed(false),
      onFocus: (e: React.FocusEvent) => e.target.matches(":focus-visible") && setPointed(true),
      onBlur: () => setPointed(false),
    },
  }
}
