// One day on a track, from noon to noon, with the night as a dark piece whose
// two edges can be dragged.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"
import { Moon } from "lucide-react"

import { Anchor, SwitchRow, TextField, useEditable } from "@/components/Field/Field"
import { change, useValue } from "@/data/changes"
import type { NightCfg } from "@/data/types"
import { duration } from "@/data/words"
import { lengthOf, minutesOf, pieces, placeOn, readTime, STEP, timeAt, timeOf } from "./night"
import page from "./Settings.module.css"
import styles from "./Night.module.css"

type Edge = "start" | "end"
/** After the last key press; every step of the way would be a change of its own. */
const KEYS_MS = 700
const FLAG = 122
const NAMES: Record<Edge, string> = { start: "Asleep at", end: "Awake at" }
const said = (edge: Edge, time: string) =>
  edge === "start" ? `The screens go to sleep at ${time}` : `The screens wake at ${time}`

const save = (edge: Edge, time: string) =>
  change({ text: said(edge, time), set: { [`night.${edge}`]: time }, key: `night.${edge}` })

/** The edge that moves, until it is let go of. */
function useDraft(saved: NightCfg) {
  const [draft, setDraft] = useState<{ edge: Edge; min: number } | null>(null)
  const held = useRef(draft)
  const hold = (next: typeof draft) => {
    held.current = next
    setDraft(next)
  }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const commit = () => {
    clearTimeout(timer.current)
    const now = held.current
    if (!now) return
    const time = timeOf(now.min)
    if (time === saved[now.edge]) return hold(null)
    save(now.edge, time)
      .catch(() => {})
      .finally(() => held.current === now && hold(null))
  }
  const cancel = () => {
    clearTimeout(timer.current)
    hold(null)
  }
  /** The keys: after the last one it is saved. */
  const soon = (next: { edge: Edge; min: number }) => {
    hold(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(commit, KEYS_MS)
  }
  return { draft, hold, soon, commit, cancel }
}

export function Night({ now }: { now: number }) {
  const saved = useValue<NightCfg>("night")
  const editable = useEditable()
  const { draft, hold, soon, commit, cancel } = useDraft(saved)
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    observer.observe(el)
    setWidth(Math.round(el.getBoundingClientRect().width))
    return () => observer.disconnect()
  }, [])

  const at = (edge: Edge) => (draft?.edge === edge ? draft.min : (minutesOf(saved[edge]) ?? 0))
  const [start, end] = [at("start"), at("end")]
  const parts = pieces(start, end)
  const x = (place: number) => place * width
  const long = lengthOf(start, end)
  const widest = parts.reduce(
    (a, b) => (b.to - b.from > a.to - a.from ? b : a),
    parts[0] ?? { from: 0, to: 0 }
  )
  const off = !saved.enabled
  const hours = width > 640 ? 3 : 6

  // the flag of the start is on the left of its line, the one of the end on the right
  const flags = {
    start: Math.max(0, x(placeOn(start)) - FLAG),
    end: Math.min(Math.max(0, width - FLAG), x(placeOn(end))),
  }
  const apart = flags.end >= flags.start + FLAG || flags.start >= flags.end + FLAG

  return (
    <div className={styles.night}>
      <div
        ref={box}
        className={styles.track}
        data-off={off || undefined}
        role="group"
        aria-label="The night on a line of one day"
      >
        {width > 0 && (
          <>
            <div className={styles.day}>
              {!off &&
                parts.map((p) => (
                  <div
                    key={p.from ? "last" : "first"}
                    className={styles.dark}
                    style={{ left: `${p.from * 100}%`, width: `${(p.to - p.from) * 100}%` }}
                    data-from={p.from > 0 || undefined}
                    data-to={p.to < 1 || undefined}
                  />
                ))}
              {!off && x(widest.to - widest.from) > 60 && (
                <p
                  className={styles.sleep}
                  style={{ left: x(widest.from), width: x(widest.to - widest.from) }}
                  aria-hidden="true"
                >
                  <Moon size={22} strokeWidth={0} fill="currentColor" />
                  {x(widest.to - widest.from) > 190 && <span>Asleep for {duration(long * 60)}</span>}
                </p>
              )}
              {(off || parts.length === 0) && <p className={styles.none}>The screens stay on all night</p>}
            </div>
            {!off &&
              (["start", "end"] as const).map((edge) => (
                <Handle
                  key={edge}
                  edge={edge}
                  min={at(edge)}
                  left={flags[edge]}
                  line={x(placeOn(at(edge)))}
                  low={edge === "end" && !apart}
                  disabled={!editable || off}
                  width={width}
                  onMove={(min) => hold({ edge, min })}
                  onStep={(steps) => soon({ edge, min: at(edge) + steps * STEP })}
                  onDone={commit}
                  onCancel={cancel}
                />
              ))}
            <i className={styles.now} style={{ left: x(placeOn(now)) }} aria-hidden="true">
              <span data-left={placeOn(now) > 0.9 || undefined}>{timeOf(now)}</span>
            </i>
            {Array.from({ length: 24 / hours + 1 }, (_, i) => (
              <span
                key={i}
                className={styles.tick}
                style={{ left: `${((i * hours) / 24) * 100}%` }}
                data-edge={i === 0 ? "start" : i === 24 / hours ? "end" : undefined}
                aria-hidden="true"
              >
                {timeOf(720 + i * hours * 60)}
              </span>
            ))}
          </>
        )}
      </div>
      <fieldset className={styles.fields} disabled={!editable}>
        <Anchor path="night.enabled">
          <SwitchRow
            label="Sleep at night"
            hint="The screens show a dim moon, and no shows start."
            checked={saved.enabled}
            onChange={(on) =>
              void change({
                text: on ? "The screens sleep at night" : "The screens stay on at night",
                set: { "night.enabled": on },
              }).catch(() => {})
            }
          />
        </Anchor>
        {(["start", "end"] as const).map((edge) => (
          <Anchor key={edge} path={`night.${edge}`}>
            <fieldset className={page.plain} disabled={off}>
              <TextField
                label={NAMES[edge]}
                value={saved[edge]}
                read={readTime}
                numeric
                bare
                save={(time) => save(edge, String(time))}
              />
            </fieldset>
          </Anchor>
        ))}
      </fieldset>
    </div>
  )
}

function Handle(props: {
  edge: Edge
  min: number
  left: number
  line: number
  low: boolean
  disabled: boolean
  width: number
  onMove: (min: number) => void
  onStep: (steps: number) => void
  onDone: () => void
  onCancel: () => void
}) {
  const { edge, min, left, line, low, disabled, width, onMove, onStep, onDone, onCancel } = props
  const grip = useRef<{ x: number; at: number; moved: boolean } | null>(null)
  const down = (e: PointerEvent<HTMLElement>) => {
    if (disabled || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    grip.current = { x: e.clientX, at: line, moved: false }
  }
  const move = (e: PointerEvent<HTMLElement>) => {
    const from = grip.current
    if (!from || (!from.moved && Math.abs(e.clientX - from.x) < 4)) return
    from.moved = true
    // over the end of the track it goes on at the other side
    const place = (from.at + e.clientX - from.x) / width
    onMove(timeAt(place - Math.floor(place)))
  }
  const key = (e: KeyboardEvent) => {
    if (disabled) return
    const steps = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 12, PageDown: -12 }[
      e.key
    ]
    if (e.key === "Escape") {
      grip.current = null
      onCancel()
    } else if (e.key === "Enter") onDone()
    else if (steps !== undefined) onStep(steps)
    else return
    e.preventDefault()
  }
  return (
    <>
      <i className={styles.stem} style={{ left: line, top: low ? 40 : 8 }} />
      <button
        type="button"
        role="slider"
        className={styles.flag}
        style={{ left, width: FLAG, top: low ? 34 : 0 }}
        data-edge={edge}
        aria-label={edge === "start" ? "The screens go to sleep" : "The screens wake"}
        aria-valuemin={0}
        aria-valuemax={1439}
        aria-valuenow={((min % 1440) + 1440) % 1440}
        aria-valuetext={timeOf(min)}
        aria-disabled={disabled || undefined}
        title={disabled ? undefined : "Drag to move it"}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={() => {
          if (grip.current?.moved) onDone()
          grip.current = null
        }}
        onPointerCancel={() => {
          grip.current = null
          onCancel()
        }}
        onKeyDown={key}
        onBlur={onDone}
      >
        <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true">
          <path d="M2 2v8M6 2v8" />
        </svg>
        {edge === "start" ? "Asleep" : "Awake"} {timeOf(min)}
      </button>
    </>
  )
}
