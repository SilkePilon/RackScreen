import { Check, Dices, Play, Square } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { Anchor, useEditable } from "@/components/Field/Field"
import { Moments, usePointed } from "@/components/ShowArt/ShowArt"
import { change, configNow, notice, useValue } from "@/data/changes"
import { playRandom, playShow, stop, type Playing } from "@/data/play"
import type { ShowInfo } from "@/data/types"
import { count } from "@/data/words"
import { rotationOf, toggled } from "./rotation"
import { usePress } from "./usePress"
import styles from "./Shows.module.css"

interface GalleryProps {
  shows: ShowInfo[]
  staged: string | null
  playing: Playing | null
  why: string | null
  onStage: (id: string) => void
}

/** Every show: a click on the picture puts it on the stage, the check takes it in or out of the rotation. */
export function Gallery({ shows, staged, playing, why, onStage }: GalleryProps) {
  const list = useValue<string[] | undefined>("shows.list")
  const editable = useEditable()
  const all = shows.map((s) => s.id)
  const rotation = new Set(rotationOf(all, list))
  const busy = playing?.kind === "show"
  const press = usePress()

  const toggle = ({ id, title }: ShowInfo) => {
    const now = configNow().config.shows.list
    const next = toggled(all, now, id)
    if (next === null) {
      notice(`${title} is the only one left in the rotation. To stop them all, switch the schedule off.`)
      return
    }
    const text = next.includes(id) ? `${title} is in the rotation` : `${title} is out of the rotation`
    void change({ text, set: { "shows.list": next } })
  }
  return (
    <section className={styles.section} aria-labelledby="all">
      <div className={styles.head}>
        <Anchor path="shows.list">
          <h2 id="all">All shows</h2>
          <p>
            {rotation.size === shows.length
              ? `All ${shows.length} are in the rotation, the ones that play by themselves. The check takes one out.`
              : `${rotation.size} of ${shows.length} are in the rotation, the ones that play by themselves.`}
          </p>
        </Anchor>
        <Button
          variant="secondary"
          aria-disabled={why !== null || busy || undefined}
          data-off={why !== null || busy || undefined}
          title={why ?? undefined}
          onClick={() => {
            if (why === null && !busy) press("random", playRandom)
          }}
        >
          <Dices size={16} strokeWidth={1.75} aria-hidden="true" />
          Play a random one
        </Button>
      </div>
      <ul className={styles.gallery} aria-label={count(shows.length, "show")}>
        {shows.map((show) => (
          <Tile
            key={show.id}
            show={show}
            staged={show.id === staged}
            on={busy && playing.id === show.id}
            off={why ?? (busy && playing.id !== show.id ? `${playing.title} plays now.` : null)}
            inRotation={rotation.has(show.id)}
            onStage={() => onStage(show.id)}
            onToggle={editable ? () => toggle(show) : null}
          />
        ))}
      </ul>
    </section>
  )
}

interface TileProps {
  show: ShowInfo
  staged: boolean
  on: boolean
  /** Why it cannot play now. */
  off: string | null
  inRotation: boolean
  onStage: () => void
  onToggle: (() => void) | null
}
function Tile({ show: { id, title }, staged, on, off, inRotation, onStage, onToggle }: TileProps) {
  const { pointed, handlers } = usePointed()
  const blocked = !on && off !== null
  const press = usePress()
  return (
    <li className={styles.tile} data-staged={staged || undefined} data-out={!inRotation || undefined}>
      <div {...handlers}>
        <button
          type="button"
          className={styles.art}
          aria-label={`Look at ${title}`}
          aria-current={staged || undefined}
          onClick={onStage}
        >
          <Moments id={id} on={pointed} />
        </button>
        <button
          type="button"
          role="switch"
          className={styles.check}
          aria-checked={inRotation}
          aria-label={`${title} in the rotation`}
          title={inRotation ? "In the rotation" : "Not in the rotation"}
          disabled={onToggle === null}
          onClick={() => onToggle?.()}
        >
          <span>{inRotation && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}</span>
        </button>
      </div>
      <div className={styles.meta}>
        <h3>{title}</h3>
        <Button
          size="sm"
          variant="ghost"
          aria-label={`${on ? "Stop" : "Play"} ${title}`}
          aria-disabled={blocked || undefined}
          data-off={blocked || undefined}
          title={blocked ? off : undefined}
          onClick={() => {
            if (!blocked) press(on ? "stop" : "play", on ? stop : () => playShow(id))
          }}
        >
          {on ? (
            <Square size={12} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Play size={16} strokeWidth={1.75} aria-hidden="true" />
          )}
          <span className={styles.word}>{on ? "Stop" : "Play"}</span>
        </Button>
      </div>
    </li>
  )
}
