import { EyeOff, TriangleAlert } from "lucide-react"
import { Link } from "react-router"

import { Button } from "@/components/arc/button/button"
import { NumberField } from "@/components/arc/number-field/number-field"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import { Disc } from "@/components/Disc/Disc"
import { SourceLogo } from "@/components/SourceLogo/SourceLogo"
import { sourceInfo, type Widget } from "@/data/catalog"
import type { Lack } from "@/data/trouble"
import { MAX_SECS, MIN_SECS } from "./layout"
import styles from "./Inspector.module.css"

export interface InspectorProps {
  widget: Widget
  lack: Lack | null
  secs: number
  /** The time of its screen; `own` when it has another one written with it. */
  screenSecs: number
  own: boolean
  screen: number
  /** How many screens there are to put it on. */
  screens: number
  /** The only one on its screen, so it stays there. */
  alone: boolean
  editable: boolean
  /** Why nothing can go on a screen now. */
  blocked: string | null
  onSecs: (secs: number) => void
  /** Follow the time of the screen again. */
  onFollow: () => void
  onScreen: (screen: number) => void
  onShow: () => void
  onRemove: () => void
}

/** All there is to one widget in a loop: what it shows, how long, where, and what is wrong with it. */
export function Inspector(p: InspectorProps) {
  const { widget, lack } = p
  const name = `Screen ${p.screen + 1}`
  const gif = widget.id.startsWith("gif:")
  const source = sourceInfo(widget.source)
  const Mark = lack?.passed ? EyeOff : TriangleAlert
  return (
    <div className={styles.inspector}>
      <div className={styles.head}>
        <Disc widget={widget.id} size={88} />
        <div>
          <h2>{widget.name}</h2>
          <p>{widget.about}</p>
          <Link to={gif ? "/shows#gifs" : `/sources/${source.id}`}>
            <SourceLogo id={source.id} size={16} />
            {gif ? "Saved GIFs" : source.name}
          </Link>
        </div>
      </div>
      {lack && (
        <div className={styles.lack} data-passed={lack.passed || undefined}>
          <Mark size={16} strokeWidth={1.75} aria-hidden="true" />
          <p>
            {lack.text} {lack.passed ? "The rack passes it until then." : "Until then it stays empty."}{" "}
            <Link to={lack.action.to}>{lack.action.label}</Link>
          </p>
        </div>
      )}
      <div className={styles.fields}>
        <div>
          <NumberField
            label="Time on the screen"
            suffix=" s"
            min={MIN_SECS}
            max={MAX_SECS}
            largeStep={5}
            value={p.secs}
            onValueChange={p.onSecs}
            disabled={!p.editable}
          />
          {p.own && p.editable ? (
            <button
              type="button"
              className={styles.follow}
              onClick={(e) => {
                // the button goes; a finger must not get the keyboard of the phone
                if (e.detail === 0)
                  e.currentTarget.parentElement?.querySelector<HTMLElement>("[role=spinbutton]")?.focus()
                p.onFollow()
              }}
            >
              Use the time of {name}, {p.screenSecs}&nbsp;s
            </button>
          ) : (
            <p className={styles.follow}>{p.own ? "A time of its own" : `Follows the time of ${name}`}</p>
          )}
        </div>
        {p.screens > 1 && !p.alone && p.editable && (
          <div className={styles.field}>
            <span>Screen</span>
            <SegmentedControl
              fullWidth
              label="Screen"
              options={Array.from({ length: p.screens }, (_, i) => ({
                value: String(i),
                label: String(i + 1),
              }))}
              value={String(p.screen)}
              onValueChange={(to) => Number(to) !== p.screen && p.onScreen(Number(to))}
            />
          </div>
        )}
      </div>
      {p.alone && p.editable && (
        <p className={styles.note}>
          {name} needs one widget. Add another one first to move or remove this one.
        </p>
      )}
      <div className={styles.actions}>
        {!lack?.passed && (
          <Button variant="secondary" onClick={p.onShow} disabled={p.blocked !== null}>
            Show now
          </Button>
        )}
        {!p.alone && p.editable && (
          <Button variant="ghost" onClick={p.onRemove}>
            Remove widget
          </Button>
        )}
      </div>
      {p.blocked !== null && !lack?.passed && <p className={styles.note}>{p.blocked}</p>}
    </div>
  )
}
