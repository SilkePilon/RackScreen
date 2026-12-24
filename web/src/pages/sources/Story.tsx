import { useState } from "react"
import { Plus } from "lucide-react"
import { motion, useReducedMotion } from "motion/react"
import { useNavigate } from "react-router"

import { useMedia } from "@/app/media"
import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover"
import { useEditable } from "@/components/Field/Field"
import { Disc } from "@/components/Disc/Disc"
import { useWidgetOf, useWidgets, type Widget } from "@/data/catalog"
import { change, useConfig } from "@/data/changes"
import { useStatus } from "@/data/queries"
import { entryRole } from "@/data/roles"
import type { SourceId } from "@/data/types"
import { screenNames } from "@/data/words"
import { onScreens } from "./disconnect"
import styles from "./Story.module.css"

/** The widgets of a source, and the ones that a screen shows with the screens they are on. */
export function useFeeds(source: SourceId) {
  const config = useConfig()
  const all = useWidgets().filter((w) => w.source === source)
  const on = new Map(
    onScreens(
      all.map((w) => w.id),
      config
    ).map((x) => [x.role, x.screens])
  )
  return { all, on, screens: config.screens.length }
}

/** For each screen the widget of the source that stands for it: the one it shows now, else the first. */
export function useFaces(on: Map<string, number[]>, screens: number): (string | null)[] {
  const { data: status } = useStatus()
  return Array.from({ length: screens }, (_, i) => {
    const mine = [...on].filter(([, where]) => where.includes(i)).map(([role]) => role)
    const now = status?.screens[i]?.role
    return mine.find((role) => role === now) ?? mine[0] ?? null
  })
}

/** From the source to the rack: a line from each widget to the screens that show it. */
export function Story({ source }: { source: SourceId }) {
  const { all, on, screens } = useFeeds(source)
  const running = all.filter((w) => on.has(w.id))
  const idle = all.filter((w) => !on.has(w.id))
  /** Room for a good look at each. */
  const large = running.length === 0 && idle.length <= 3
  return (
    <div className={styles.story}>
      {running.length > 0 && (
        <section aria-label="On the rack">
          <h4>On the rack</h4>
          <Lines running={running} on={on} screens={screens} />
        </section>
      )}
      {idle.length > 0 && (
        <section aria-label="Put on a screen">
          <h4>Put on a screen</h4>
          <ul className={styles.tiles} data-large={large || undefined}>
            {idle.map((w) => (
              <li key={w.id}>
                <Give widget={w} size={large ? 128 : 72} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {all.length === 0 && source === "homeassistant" && (
        <p className={styles.quiet}>Add an entity, and it is a widget that you can put on a screen.</p>
      )}
      {source === "gif-search" && <Gifs any={all.length > 0} />}
    </div>
  )
}

interface LinesProps {
  running: Widget[]
  on: Map<string, number[]>
  screens: number
}
function Lines({ running, on, screens }: LinesProps) {
  const reduced = useReducedMotion()
  const phone = useMedia("(max-width: 640px)")
  const navigate = useNavigate()
  const faces = useFaces(on, screens)
  /** The widget that the pointer or the keyboard is on. */
  const [near, setNear] = useState<string | null>(null)
  const row = phone ? 72 : 88
  const width = phone ? 72 : 240
  const height = Math.max(running.length, screens) * row
  const from = (i: number) => (height - running.length * row) / 2 + (i + 0.5) * row
  const to = (i: number) => (height - screens * row) / 2 + (i + 0.5) * row
  return (
    <div className={styles.map} style={{ "--row": `${row}px` } as React.CSSProperties}>
      <ul>
        {running.map((w) => {
          const where = on.get(w.id)!
          return (
            <li key={w.id}>
              <button
                type="button"
                aria-label={`${w.name}, on ${screenNames(where)}. Open Screens`}
                onClick={() => void navigate(`/screens#screen-${where[0] + 1}`)}
                onPointerEnter={() => setNear(w.id)}
                onPointerLeave={() => setNear(null)}
                onFocus={() => setNear(w.id)}
                onBlur={() => setNear(null)}
              >
                <Disc widget={w.id} size={phone ? 52 : 68} />
                <span>
                  <b>{w.name}</b>
                  <small>{screenNames(where)}</small>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ height }}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {running.flatMap((w, i) =>
          on.get(w.id)!.map((screen) => {
            const d = `M10 ${from(i)} C${width / 2} ${from(i)} ${width / 2} ${to(screen)} ${width - 10} ${to(screen)}`
            return (
              <motion.path
                key={`${w.id}-${screen}`}
                vectorEffect="non-scaling-stroke"
                style={{ stroke: `color-mix(in oklab, ${w.color} var(--mark-mix), var(--foreground))` }}
                initial={{ pathLength: reduced ? 1 : 0, opacity: 0, d }}
                animate={{ pathLength: 1, opacity: near && near !== w.id ? 0.18 : 1, d }}
                transition={
                  reduced
                    ? { duration: 0 }
                    : { ...motionTokens.spring.smooth, duration: 0.6, opacity: { duration: 0.12 } }
                }
              />
            )
          })
        )}
      </svg>
      <ol aria-hidden="true">
        {faces.map((face, i) => (
          <li key={i} data-off={near && !on.get(near)?.includes(i) ? "" : undefined}>
            {face ? (
              <Disc widget={near && on.get(near)?.includes(i) ? near : face} size={phone ? 52 : 68} />
            ) : (
              <i>{i + 1}</i>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

/** A widget that waits for a place: it asks for which screen. */
function Give({ widget, size }: { widget: Widget; size: number }) {
  const { screens } = useConfig()
  const widgetOf = useWidgetOf()
  const editable = useEditable()
  const loop = (i: number) => {
    const names = screens[i].roles.map((r) => widgetOf(entryRole(r)).name)
    return names.length > 2
      ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
      : names.join(", ")
  }
  return (
    <Popover>
      <PopoverTrigger className={styles.tile} disabled={!editable} title={widget.about}>
        <Disc widget={widget.id} size={size} />
        <span>{widget.name}</span>
      </PopoverTrigger>
      <PopoverContent className={styles.screens} align="center" aria-label={`Put ${widget.name} on a screen`}>
        {screens.map((s, i) => (
          <PopoverClose
            key={i}
            onClick={() =>
              void change({
                text: `${widget.name} added to Screen ${i + 1}`,
                set: { [`screens.${i}.roles`]: [...s.roles, widget.id] },
              })
            }
          >
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>
              <b>Screen {i + 1}</b>
              <small>After {loop(i)}</small>
            </span>
          </PopoverClose>
        ))}
      </PopoverContent>
    </Popover>
  )
}

function Gifs({ any }: { any: boolean }) {
  const navigate = useNavigate()
  return (
    <div className={styles.gifs}>
      <p className={styles.quiet}>
        {any
          ? "These are the GIFs you saved. You search for more, and play them, on Shows."
          : "You search for GIFs and save them on Shows. Each one you save is a widget too."}
      </p>
      <Button variant="secondary" onClick={() => void navigate("/shows#gifs")}>
        Open Shows
      </Button>
    </div>
  )
}
