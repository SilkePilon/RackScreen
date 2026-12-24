import { useState } from "react"
import { Play, Square } from "lucide-react"

import { Roll } from "@/components/Roll/Roll"
import { ShowArt } from "@/components/ShowArt/ShowArt"
import { playShow, stop } from "@/data/play"
import styles from "./ShowTile.module.css"

export interface ShowTileProps {
  id: string
  title: string
  /** Seconds left while it is on the rack, else null. */
  left: number | null
  /** Why it cannot play now. */
  blocked?: string | null
}

/** A show that plays on the rack at a click, and stops at the next one. Its picture moves while pointed at. */
export function ShowTile({ id, title, left, blocked = null }: ShowTileProps) {
  const [near, setNear] = useState(false)
  const [asked, setAsked] = useState(false)
  const on = left !== null
  const off = !on && blocked !== null
  const press = () => {
    if (off || asked) return
    setAsked(true)
    void (on ? stop() : playShow(id)).catch(() => {}).finally(() => setTimeout(() => setAsked(false), 800))
  }
  return (
    <button
      type="button"
      className={styles.tile}
      data-on={on || undefined}
      aria-disabled={off || asked || undefined}
      data-off={off || undefined}
      title={off ? blocked : undefined}
      aria-label={`${on ? "Stop" : "Play"} ${title}`}
      onPointerEnter={(e) => e.pointerType !== "touch" && setNear(true)}
      onPointerLeave={() => setNear(false)}
      onFocus={(e) => e.currentTarget.matches(":focus-visible") && setNear(true)}
      onBlur={() => setNear(false)}
      onClick={press}
    >
      <span className={styles.art}>
        <ShowArt id={id} playing={(near && !off) || on} />
        <span className={styles.badge} aria-hidden="true">
          {on ? (
            <Square size={16} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={18} fill="currentColor" strokeWidth={0} />
          )}
        </span>
      </span>
      <span className={styles.meta}>
        <span className={styles.title}>{title}</span>
        {on && (
          <span className={styles.left}>
            <Roll value={left} unit="s" />
          </span>
        )}
      </span>
    </button>
  )
}
