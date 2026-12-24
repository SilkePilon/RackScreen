import { useState } from "react"
import { Play, Square } from "lucide-react"

import { Roll } from "@/components/Roll/Roll"
import { Moments, usePointed } from "@/components/ShowArt/ShowArt"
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

/** A show that plays on the rack at a click, and stops at the next one. */
export function ShowTile({ id, title, left, blocked = null }: ShowTileProps) {
  const [asked, setAsked] = useState(false)
  const { pointed, handlers } = usePointed()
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
      onClick={press}
      {...handlers}
    >
      <span className={styles.art}>
        <Moments id={id} on={pointed} />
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
