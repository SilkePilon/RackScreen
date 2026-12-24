// The outage as a line in time: the battery that drains, what the shutdown
// does meanwhile, and the triggers, which can be moved along it.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"

import { useEditable } from "@/components/Field/Field"
import { useWidgetOf } from "@/data/catalog"
import type { PowerCfg } from "@/data/types"
import { duration, exact } from "@/data/words"
import { useLive, useSave } from "./live"
import {
  clampLimit,
  isRun,
  limitAt,
  limitOf,
  LIMITS,
  planOf,
  rowsOf,
  ticksOf,
  withLimit,
  type Label,
  type Plan,
  type Step,
  type TriggerId,
} from "./plan"
import { about, limitText, TRIGGER_NAMES } from "./say"
import styles from "./Track.module.css"

const DEEP = 132
/** A line of text, when there is no battery to draw. */
const FLAT = 48
const ROW = 38
const LANE = 48
/** After the last key press; every step of the way would be a change of its own. */
const KEYS_MS = 700

/** What the tray says about another limit. */
export const saidOf = (id: TriggerId, cfg: PowerCfg) =>
  ({
    runtime_left: `Shuts down when less than ${limitText(id, cfg)} is left`,
    on_battery: `Shuts down after ${limitText(id, cfg)} on battery`,
    charge: `Shuts down below ${limitText(id, cfg)}`,
  })[id]
export const pathOf = (id: TriggerId) => `power.triggers.${id}.${id === "charge" ? "pct" : "secs"}`

/** Later on the line is a longer wait, but less runtime or charge left. */
const LATER: Record<TriggerId, 1 | -1> = { on_battery: 1, runtime_left: -1, charge: -1 }

interface Draft {
  id: TriggerId
  value: number
  /** The drawing keeps its scale while a trigger moves. */
  span: number
}

export function Track() {
  const { cfg: saved, status, course, plan: planned, stale } = useLive()
  const save = useSave()
  const editable = useEditable()
  const color = useWidgetOf()("ups").color
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    observer.observe(el)
    setWidth(Math.round(el.getBoundingClientRect().width))
    return () => observer.disconnect()
  }, [])

  const [draft, setDraft] = useState<Draft | null>(null)
  /** The same for the events, which can be ahead of what is drawn. */
  const held = useRef<Draft | null>(null)
  const sent = useRef<Draft | null>(null)
  const hold = (next: Draft | null) => {
    held.current = next
    setDraft(next)
  }
  const cfg = draft ? withLimit(saved, draft.id, draft.value) : saved
  const plan = draft ? planOf(cfg, status, course) : planned
  const span = draft?.span ?? plan.span
  const x = (secs: number) => (secs / span) * width

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const commit = () => {
    clearTimeout(timer.current)
    const now = held.current
    if (!now || sent.current === now) return
    if (now.value === limitOf(saved, now.id)) return hold(null)
    sent.current = now
    const path = pathOf(now.id)
    save({ text: saidOf(now.id, withLimit(saved, now.id, now.value)), set: { [path]: now.value }, key: path })
      .catch(() => {})
      .finally(() => {
        if (sent.current === now) sent.current = null
        if (held.current === now) hold(null)
      })
  }
  const cancel = () => {
    clearTimeout(timer.current)
    hold(null)
  }

  const { ups } = status ?? {}
  const live = course.phase !== "calm" && (course.out || isRun(course.phase)) ? course : null
  const now = live?.now ?? null
  const charge = ups?.charge_pct ?? null
  const mode = course.kind ? { real: "armed", dry: "dry", app_stop_test: "test" }[course.kind] : saved.mode

  const flags: (Label & { text: string; at: number })[] = []
  const flag = (id: string, text: string, at: number, extra: number) =>
    flags.push({ id, text, at: Math.min(x(at), width), width: text.length * 6.9 + extra })
  for (const t of plan.triggers)
    if (t.at !== null) flag(t.id, `${TRIGGER_NAMES[t.id]} ${limitText(t.id, cfg)}`, t.at, 44)
  if (plan.failsafe !== null) flag("failsafe", "Low battery", plan.failsafe, 26)
  const placed = rowsOf(flags, width)
  const rows = Math.max(1, ...Object.values(placed).map((p) => p.row + 1))
  const drains = plan.empty !== null && charge !== null
  const onMains = isRun(course.phase) && !course.out
  const AREA = drains ? DEEP : onMains ? 0 : FLAT
  const areaTop = flags.length ? rows * ROW + 6 : 26
  const laneTop = areaTop + AREA + 10

  const from = now ?? 0
  const height = (secs: number) =>
    drains ? (Math.max(0, plan.empty! - secs) / Math.max(1, plan.empty! - from)) * (charge / 100) * AREA : 0
  const end = drains ? Math.min(plan.empty!, span) : 0
  const curve = drains
    ? `M${x(from)} ${AREA - height(from)} L${x(end)} ${AREA - height(end)} L${x(end)} ${AREA} L${x(from)} ${AREA}Z`
    : ""
  const low = plan.failsafe !== null && drains ? Math.max(plan.failsafe, from) : null
  const ticks = ticksOf(span, width)
  // what is free for words before the next line comes down
  const room = Math.min(width, ...flags.flatMap((f) => (f.at > x(from) + 20 ? [f.at] : []))) - x(from) - 16

  return (
    <div
      ref={box}
      className={styles.track}
      style={{ height: laneTop + LANE + 30, ["--ups" as string]: color }}
      data-mode={mode}
      data-stale={stale || undefined}
      role="group"
      aria-label="The power failure on a line in time"
    >
      {width > 0 && (
        <>
          <svg
            className={styles.area}
            width={width}
            height={AREA}
            style={{ top: areaTop }}
            aria-hidden="true"
          >
            <defs>
              <pattern
                id="power-low"
                width="7"
                height="7"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line x1="0" y1="0" x2="0" y2="7" />
              </pattern>
            </defs>
            <line className={styles.floor} x1={0} x2={width} y1={AREA - 0.5} y2={AREA - 0.5} />
            {drains && (
              <>
                <path className={styles.charge} d={curve} />
                {low !== null && low < end && (
                  <path
                    className={styles.low}
                    d={`M${x(low)} ${AREA - height(low)} L${x(end)} ${AREA - height(end)} L${x(end)} ${AREA} L${x(low)} ${AREA}Z`}
                  />
                )}
                <line
                  className={styles.level}
                  x1={x(from)}
                  y1={AREA - height(from)}
                  x2={x(end)}
                  y2={AREA - height(end)}
                />
              </>
            )}
          </svg>
          {drains ? (
            <p
              className={styles.battery}
              style={{
                left: x(from) + 12,
                top: areaTop + AREA - 26,
                maxWidth: Math.max(0, width - x(from) - 20),
              }}
              aria-hidden="true"
            >
              {room < 160
                ? `${duration(plan.empty! - from)}, estimated`
                : `Battery ${Math.round(charge)}%, ${about(plan.empty! - from)}${room < 290 ? "" : " by the UPS’s estimate"}`}
            </p>
          ) : (
            !onMains && (
              <p className={styles.unknown} style={{ top: areaTop, height: AREA }}>
                <span>How long the battery lasts is not known</span>
              </p>
            )
          )}

          {flags.map(({ id, at }) => (
            <i
              key={id}
              className={styles.stem}
              data-first={plan.start?.by === id || undefined}
              data-low={id === "failsafe" || undefined}
              style={{
                left: at,
                top: placed[id].row * ROW + 30,
                height: laneTop + LANE - placed[id].row * ROW - 30,
              }}
            />
          ))}
          {flags.map((f) =>
            f.id === "failsafe" ? (
              <span
                key={f.id}
                className={styles.flag}
                data-low=""
                style={{ left: placed[f.id].x, top: placed[f.id].row * ROW, width: f.width }}
                aria-hidden="true"
              >
                {f.text}
              </span>
            ) : (
              <Handle
                key={f.id}
                id={f.id as TriggerId}
                text={f.text}
                cfg={cfg}
                plan={plan}
                place={{ left: placed[f.id].x, top: placed[f.id].row * ROW, width: f.width }}
                disabled={!editable}
                first={plan.start?.by === f.id}
                scale={width / span}
                onMove={(at) => {
                  const id = f.id as TriggerId
                  hold({ id, value: limitAt(saved, status, id, at, live?.out ? (now ?? 0) : 0), span })
                }}
                onStep={(steps) => {
                  const id = f.id as TriggerId
                  const value = clampLimit(cfg, id, limitOf(cfg, id) + steps * LATER[id] * LIMITS[id].step)
                  hold({ id, value, span })
                  clearTimeout(timer.current)
                  timer.current = setTimeout(commit, KEYS_MS)
                }}
                onDone={commit}
                onCancel={cancel}
              />
            )
          )}

          {plan.steps.map((step, i) => (
            <Block
              key={step.id}
              step={step}
              number={i + 1}
              left={x(step.from)}
              width={(step.basis === null ? width : x(step.to)) - x(step.from)}
              top={laneTop}
              byLow={plan.start?.by === "failsafe"}
              past={now !== null && step.to < now}
              current={now !== null && step.from <= now && now <= step.to}
            />
          ))}
          {plan.steps.length === 0 && (
            <p className={styles.nothing} style={{ top: laneTop }}>
              Nothing is planned
            </p>
          )}

          {now !== null && (
            <div className={styles.now} style={{ left: x(now), top: areaTop - 4, height: AREA + LANE + 18 }}>
              <span data-left={x(now) > width - 80 || undefined}>{stale ? "Last seen" : "Now"}</span>
            </div>
          )}
          {!plan.relative &&
            ticks.map((t) => (
              <span
                key={t}
                className={styles.tick}
                style={{ left: x(t), top: laneTop + LANE + 8 }}
                data-edge={t === 0 ? "start" : x(t) > width - 24 ? "end" : undefined}
                aria-hidden="true"
              >
                {t === 0 ? (live && !course.out ? "Start" : "Power fails") : tickText(t)}
              </span>
            ))}
          {plan.relative && (
            <span className={styles.tick} data-edge="start" style={{ left: 0, top: laneTop + LANE + 8 }}>
              Power fails, and the time until the shutdown is not known
            </span>
          )}
        </>
      )}
    </div>
  )
}

const tickText = (secs: number) =>
  secs % 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : exact(secs)

const SHORT: Record<Step["id"], string> = {
  wait: "On battery",
  apps: "Apps stop",
  volumes: "Volumes",
  stop: "Apps stop",
  machines: "Machines off",
  end: "Pi, UPS",
  return: "Apps back",
}

function Block(props: {
  step: Step
  number: number
  left: number
  width: number
  top: number
  byLow: boolean
  past: boolean
  current: boolean
}) {
  const { step, number, left, top, byLow, past, current } = props
  const width = Math.max(3, props.width - 2)
  const text = SHORT[step.id]
  return (
    <div
      className={styles.block}
      style={{ left, top, width, height: LANE }}
      data-step={step.id}
      data-low={(byLow && step.id !== "wait") || undefined}
      data-guess={(step.basis !== "took" && step.basis !== "measured" && step.basis !== "set") || undefined}
      data-past={past || undefined}
      data-current={current || undefined}
      data-open={step.basis === null || undefined}
      aria-hidden="true"
    >
      {width > 18 && <b>{number}</b>}
      {width > text.length * 7.2 + 44 && <span>{text}</span>}
    </div>
  )
}

function Handle(props: {
  id: TriggerId
  text: string
  cfg: PowerCfg
  plan: Plan
  place: { left: number; top: number; width: number }
  first: boolean
  disabled: boolean
  /** Pixels per second. */
  scale: number
  onMove: (at: number) => void
  onStep: (steps: number) => void
  onDone: () => void
  onCancel: () => void
}) {
  const { id, text, cfg, plan, place, first, disabled, scale, onMove, onStep, onDone, onCancel } = props
  const at = plan.triggers.find((t) => t.id === id)!.at!
  const grip = useRef<{ x: number; at: number; moved: boolean } | null>(null)

  const down = (e: PointerEvent<HTMLElement>) => {
    if (disabled || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    grip.current = { x: e.clientX, at, moved: false }
  }
  const move = (e: PointerEvent<HTMLElement>) => {
    const from = grip.current
    if (!from || (!from.moved && Math.abs(e.clientX - from.x) < 4)) return
    from.moved = true
    onMove(Math.max(0, from.at + (e.clientX - from.x) / scale))
  }
  const up = () => {
    if (grip.current?.moved) onDone()
    grip.current = null
  }
  const key = (e: KeyboardEvent) => {
    if (disabled) return
    const steps = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: 5,
      PageDown: -5,
      Home: -Infinity,
      End: Infinity,
    }[e.key]
    if (e.key === "Escape") {
      grip.current = null
      onCancel()
    } else if (e.key === "Enter") onDone()
    else if (steps !== undefined) onStep(steps)
    else return
    e.preventDefault()
  }
  const limit = limitText(id, cfg)
  const said = {
    runtime_left: `Less than ${limit} left`,
    on_battery: `${limit} on battery`,
    charge: `Below ${limit}`,
  }[id]
  return (
    <button
      type="button"
      role="slider"
      className={styles.flag}
      style={place}
      data-first={first || undefined}
      aria-label={`${TRIGGER_NAMES[id]}, trigger`}
      aria-valuemin={0}
      aria-valuemax={Math.max(Math.round(at), Math.round(plan.empty ?? plan.span))}
      aria-valuenow={Math.round(at)}
      aria-valuetext={id === "on_battery" ? said : `${said}, ${about(at)} after the power fails`}
      aria-disabled={disabled || undefined}
      title={disabled ? undefined : `${exact(Math.round(at))} after the power fails. Drag to move it.`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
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
      {text}
    </button>
  )
}
