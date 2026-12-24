import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react"
import { Reorder, useReducedMotion } from "motion/react"

import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Disc } from "@/components/Disc/Disc"
import { Anchor, TextField, useEditable } from "@/components/Field/Field"
import { change, configNow, useValue } from "@/data/changes"
import { showNumbers } from "@/data/play"
import type { ShowsCfg } from "@/data/types"
import { orderOf, readGap, shifted, storedOrder } from "./rotation"
import { usePress } from "./usePress"
import styles from "./Shows.module.css"

/** The round picture of a panel is this wide. */
const PANEL_MM = 32.4

const save = (order: number[]) =>
  change({
    text: `The screens hang in the order ${order.map((s) => s + 1).join(", ")}`,
    set: { "shows.order": storedOrder(order) },
    key: "shows.order",
  })

/** How the screens hang in the rack, so that a show runs from one into the next. */
export function Arrangement({ screens, why }: { screens: number; why: string | null }) {
  const shows = useValue<ShowsCfg>("shows")
  const editable = useEditable()
  const reduced = useReducedMotion()
  const press = usePress()
  const stored = orderOf(screens, shows.order)
  /** The row while a screen is in hand. */
  const [held, setHeld] = useState<number[] | null>(null)
  const row = held ?? stored
  const list = useRef<HTMLOListElement>(null)
  /** A screen that moved by a key keeps the keyboard. */
  const moved = useRef<number | null>(null)
  useEffect(() => {
    if (moved.current === null) return
    list.current?.querySelector<HTMLElement>(`[data-panel="${moved.current}"]`)?.focus()
    moved.current = null
  })

  const drop = () => {
    if (held === null) return
    setHeld(null)
    if (held.some((s, i) => s !== stored[i])) void save(held)
  }
  const onKeyDown = (e: KeyboardEvent, screen: number) => {
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0
    if (!by || !editable || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    const now = orderOf(screens, configNow().config.shows.order)
    const next = shifted(now, screen, by)
    if (next === now) return
    moved.current = screen
    void save(next)
  }
  const gap = Math.min(shows.gap_mm, 200) / PANEL_MM
  return (
    <section className={styles.section} aria-labelledby="arrangement">
      <div className={styles.head}>
        <div>
          <h2 id="arrangement">Arrangement</h2>
          <p>
            How the screens hang in the rack, from left to right. A show runs from one into the next, also
            behind the gap between them.
          </p>
        </div>
        <Button
          variant="secondary"
          aria-disabled={why !== null || undefined}
          data-off={why !== null || undefined}
          title={why ?? undefined}
          onClick={() => {
            if (why === null) press("numbers", showNumbers)
          }}
        >
          Show the numbers
        </Button>
      </div>
      <Anchor path="shows.order">
        <Reorder.Group
          ref={list}
          as="ol"
          axis="x"
          values={row}
          onReorder={setHeld}
          className={styles.panels}
          aria-label="Screens from left to right"
          style={{ "--count": screens, "--gap": gap } as CSSProperties}
        >
          {row.map((screen, i) => (
            <Reorder.Item
              key={screen}
              value={screen}
              drag={editable ? "x" : false}
              dragMomentum={false}
              transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
              onDragEnd={drop}
              data-held={held !== null || undefined}
            >
              <button
                type="button"
                data-panel={screen}
                aria-disabled={!editable || undefined}
                aria-label={`Screen ${screen + 1}, place ${i + 1} of ${screens}. Move it with the arrow keys.`}
                onKeyDown={(e) => onKeyDown(e, screen)}
              >
                <Disc screen={screen} size={PANEL_PX} />
                <span>{screen + 1}</span>
              </button>
            </Reorder.Item>
          ))}
        </Reorder.Group>
      </Anchor>
      <fieldset className={styles.gap} disabled={!editable} aria-label="Gap">
        <Anchor path="shows.gap_mm">
          <TextField
            label="Gap between the screens"
            hint="From the edge of one picture to the edge of the next."
            value={String(shows.gap_mm)}
            unit="mm"
            numeric
            read={readGap}
            save={(mm) => change({ text: `The gap is ${mm} mm`, set: { "shows.gap_mm": mm } })}
          />
        </Anchor>
      </fieldset>
    </section>
  )
}
/** Small enough to be a thumbnail; the row makes them smaller on a phone. */
const PANEL_PX = 96
