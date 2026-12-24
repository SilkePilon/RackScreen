import { useReducedMotion } from "motion/react"

import { showArt, STRIP } from "@/data/show-art"
import styles from "./ShowArt.module.css"

export interface ShowArtProps {
  id: string
  /** Moving instead of still; never for people who asked for less motion. */
  playing?: boolean
  className?: string
}

/** The wide pixel picture of a show. It scales freely and its pixels stay sharp. */
export function ShowArt({ id, playing = false, className }: ShowArtProps) {
  const reduced = useReducedMotion()
  return (
    <img
      className={className ? `${styles.art} ${className}` : styles.art}
      src={showArt(id, playing && !reduced)}
      alt=""
      width={STRIP.width}
      height={STRIP.height}
      loading="lazy"
      draggable={false}
    />
  )
}
