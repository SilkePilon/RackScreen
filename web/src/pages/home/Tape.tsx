import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useReducedMotion } from "motion/react"
import { Link } from "react-router"

import { useLost, useRackTick } from "@/app/lost"
import { useMedia } from "@/app/media"
import { ShowArt } from "@/components/ShowArt/ShowArt"
import { useWidgetOf } from "@/data/catalog"
import { sinceOf, useNow, useTick } from "@/data/clock"
import { useConfig } from "@/data/changes"
import type { RackScreen, RackState } from "@/data/rack"
import { useRoles, useStatus } from "@/data/queries"
import type { ScreenStatus } from "@/data/types"
import { Names, spotOf, stripOf, type Named, type Piece, type Strip } from "./tape"
import styles from "./Tape.module.css"

/** How fast a piece that is not in its place gets there. */
const SETTLE_SECS = 0.12
const LABEL_AT = 52

interface Scale {
  /** Seconds from the left edge to the right one. */
  ahead: number
  /** Pixels in a second. */
  pps: number
}

/** The next two minutes of the rack in real time. Every screen has its own loop, so the rows are not in step. */
export function Tape({ screens, state }: { screens: RackScreen[]; state: RackState }) {
  const { night } = useConfig()
  const { data: status } = useStatus()
  // which widgets are passed is in the roles; without them the pieces would move up after a moment
  const roles = useRoles()
  const ready = roles.data !== undefined || roles.isError
  const phone = useMedia("(max-width: 640px)")
  const view = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const quiet = QUIET[state]

  useLayoutEffect(() => {
    const el = view.current
    if (!el) return
    const seen = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    seen.observe(el)
    setWidth(el.clientWidth)
    return () => seen.disconnect()
  }, [quiet])

  if (quiet)
    return (
      <div className={styles.quiet}>
        <h3>{quiet.title}</h3>
        <p>
          {state === "asleep" && status?.night.mode === "auto"
            ? `The loops go on when the panels wake at ${night.end}.`
            : quiet.text}
        </p>
      </div>
    )

  const ahead = phone ? 50 : 120
  const scale = { ahead, pps: width / ahead }
  const show = status?.play?.kind === "show" ? status.play : null
  return (
    <div className={styles.tape} style={{ "--rows": screens.length } as CSSProperties}>
      <div className={styles.names}>
        {screens.map((s) => (
          <Link key={s.index} to={`/screens#screen-${s.index + 1}`} aria-label={`Edit ${s.name}`}>
            <span>Screen&nbsp;</span>
            {s.index + 1}
          </Link>
        ))}
      </div>
      <div ref={view} className={styles.window}>
        <span className={styles.mark} data-now="">
          Now
        </span>
        {(phone ? [15, 30] : [30, 60, 90]).map((s) => (
          <span key={s} className={styles.mark} style={{ left: s * scale.pps }}>
            {`In ${s < 60 ? "" : "1 min "}${s % 60 ? `${s % 60} s` : ""}`.trim()}
          </span>
        ))}
        {status && ready && width > 0 && (
          <>
            {screens.map(
              (s) =>
                s.status && (
                  <Row key={s.index} screen={s} report={s.status} show={show?.left_secs ?? 0} scale={scale} />
                )
            )}
            {show && screens[0]?.status && (
              <Moving
                className={styles.show}
                strip={showStrip(show.id, show.left_secs)}
                screen={screens[0].index}
                scale={scale}
              >
                {({ role }) => <ShowPiece id={role} />}
              </Moving>
            )}
            {status.next_show_secs !== null && !show && (
              <NextShow in={status.next_show_secs} screen={screens[0]?.index ?? 0} scale={scale} />
            )}
          </>
        )}
      </div>
    </div>
  )
}

const QUIET: Partial<Record<RackState, { title: string; text: string }>> = {
  stopped: { title: "Nothing comes next", text: "The loops go on when the panels are started." },
  starting: { title: "Nothing comes next yet", text: "The loops begin in a few seconds." },
  asleep: { title: "Nothing comes next", text: "The loops go on when night mode is switched off." },
  test: { title: "The test pattern is on the screens", text: "The loops go on when it is switched off." },
  outage: { title: "The screens show the power outage", text: "The loops go on when the power is back." },
}

function Row({
  screen,
  report,
  show,
  scale,
}: {
  screen: RackScreen
  report: ScreenStatus
  show: number
  scale: Scale
}) {
  const widgetOf = useWidgetOf()
  const strip = (at: number, sinceMs: number) =>
    stripOf(report, screen.entries, sinceMs, at, scale.ahead + 2, show && Math.max(0, show - sinceMs / 1000))
  return (
    <Moving
      className={styles.row}
      style={{ "--row": screen.index } as CSSProperties}
      strip={strip}
      screen={screen.index}
      scale={scale}
      label={(pieces) =>
        `${screen.name}: ${pieces
          .slice(0, 4)
          .map((p) => widgetOf(p.role).name)
          .join(", then ")}`
      }
    >
      {(piece) => {
        const { name, color, picture } = widgetOf(piece.role)
        return <Face name={name} color={color} picture={picture} held={piece.held} />
      }}
    </Moving>
  )
}

const Face = memo(function Face(props: { name: string; color: string; picture: string; held: boolean }) {
  return (
    <span
      className={styles.piece}
      data-held={props.held || undefined}
      style={{ "--c": props.color } as CSSProperties}
    >
      <img src={props.picture} alt="" width={38} height={38} draggable={false} />
      <b data-label="">{props.name}</b>
    </span>
  )
})

const showStrip =
  (id: string, left: number) =>
  (at: number, sinceMs: number): Strip => ({
    pieces: [{ role: id, held: true, from: at, to: at + left - sinceMs / 1000, endless: false }],
    at,
    still: false,
  })
const ShowPiece = memo(function ShowPiece({ id }: { id: string }) {
  return <ShowArt id={id} playing className={styles.art} />
})

/** A show from the schedule that comes while the tape is in view. */
function NextShow({ in: secs, screen, scale }: { in: number; screen: number; scale: Scale }) {
  const near = secs - sinceOf(screen, useTick()) / 1000
  if (near > scale.ahead || near < 0) return null
  const strip = (at: number, sinceMs: number): Strip => {
    const from = at + secs - sinceMs / 1000
    return { pieces: [{ role: "", held: false, from, to: from + 60, endless: true }], at, still: false }
  }
  return (
    <Moving className={styles.coming} strip={strip} screen={screen} scale={scale}>
      {() => <span>Show</span>}
    </Moving>
  )
}

interface Moved {
  el: HTMLElement
  label: HTMLElement | null
  piece: Piece
  lag: number
  /** What is needed to read its name. */
  room: number
  /** What was last written, so a piece at rest costs nothing. */
  wrote: string
}

/**
 * Pieces that move with the clock without a render: the strip says five times a
 * second what there is, and every frame puts it in its place. A piece that a
 * report or an edit puts elsewhere glides there.
 */
function Moving({
  strip,
  screen,
  scale,
  children,
  label,
  className,
  style,
}: {
  strip: (at: number, sinceMs: number) => Strip
  screen: number
  scale: Scale
  children: (piece: Named) => ReactNode
  label?: (pieces: Named[]) => string
  className: string
  style?: CSSProperties
}) {
  const tick = useRackTick()
  const lost = useLost()
  const [names] = useState(() => new Names())
  const now = strip(tick, sinceOf(screen, tick))
  const pieces = names.follow(now.pieces)
  const still = now.still || lost
  const reduced = useReducedMotion()
  const clock = useNow()
  const box = useRef<HTMLDivElement>(null)
  const moved = useRef(new Map<number, Moved>())
  const pace = useRef({ at: tick, still, pps: scale.pps, frame: tick })

  useLayoutEffect(() => {
    const before = pace.current
    const t = before.still ? before.at : before.frame
    const next = new Map<number, Moved>()
    for (const el of box.current?.querySelectorAll<HTMLElement>("[data-piece]") ?? []) {
      const id = Number(el.dataset.piece)
      const piece = pieces.find((p) => p.id === id)
      if (!piece) continue
      const old = moved.current.get(id)
      const time = still ? tick : Math.max(tick, clock.get())
      const lag = old && !reduced ? old.piece.from - t + old.lag - (piece.from - time) : 0
      const text = el.querySelector<HTMLElement>("[data-label]")
      next.set(id, {
        el,
        label: text,
        piece,
        // what is over on the left cannot be seen to move
        lag: Math.abs(lag) < 0.02 ? 0 : lag,
        room: old?.room ?? (text ? LABEL_AT + text.scrollWidth + 12 : 0),
        wrote: old?.wrote ?? "",
      })
    }
    moved.current = next
    pace.current = { at: tick, still, pps: scale.pps, frame: Math.max(tick, clock.get()) }
    put(next, still ? tick : pace.current.frame, scale.pps)
  })

  useLayoutEffect(
    () =>
      clock.on("change", (t) => {
        const p = pace.current
        const fade = Math.exp(-Math.max(0, t - p.frame) / SETTLE_SECS)
        p.frame = t
        for (const m of moved.current.values()) m.lag = Math.abs(m.lag) < 0.01 ? 0 : m.lag * fade
        put(moved.current, p.still ? p.at : t, p.pps)
      }),
    [clock]
  )

  return (
    <div ref={box} className={className} style={style}>
      {label && <p className="sr-only">{label(pieces)}</p>}
      {pieces.map((p) => (
        <div
          key={p.id}
          data-piece={p.id}
          className={styles.moving}
          data-now={p.from <= tick || undefined}
          aria-hidden="true"
          style={{ width: Math.round(spotOf(p, tick, 0, scale.pps).width) }}
        >
          {children(p)}
        </div>
      ))}
    </div>
  )
}

function put(all: Map<number, Moved>, t: number, pps: number) {
  for (const m of all.values()) {
    const { x, width, cut } = spotOf(m.piece, t, m.lag, pps)
    const wrote = `${x.toFixed(1)} ${cut.toFixed(1)}`
    if (wrote === m.wrote) continue
    m.wrote = wrote
    const { style } = m.el
    style.transform = `translateX(${x.toFixed(2)}px)`
    style.clipPath = cut > 0 ? `inset(0 ${cut.toFixed(2)}px 0 0 round 26px)` : ""
    style.visibility = width - cut < 3 ? "hidden" : ""
    if (m.label)
      m.label.style.opacity = cut > 0 ? String(Math.min(1, Math.max(0, (width - cut - m.room) / 14 + 1))) : ""
  }
}
