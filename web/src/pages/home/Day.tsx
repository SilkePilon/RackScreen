import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react"
import { Link } from "react-router"

import { Button } from "@/components/arc/button/button"
import { useWidgetOf } from "@/data/catalog"
import { useHistory, useInfo } from "@/data/queries"
import type { History } from "@/data/types"
import {
  clockAt,
  hoursIn,
  latest,
  rangeOf,
  say,
  shapeOf,
  ticksFor,
  timeAt,
  whenOf,
  type Unit,
  type Values,
} from "./day"
import styles from "./Day.module.css"

interface Chart {
  key: "cpu" | "mem" | "temp" | "power"
  name: string
  /** The widget whose colour it has. */
  widget: string
  unit: Unit
  limit?: number
  source: { name: string; to: string }
}
const KUBERNETES = { name: "Open Kubernetes", to: "/sources/kubernetes" }
const CHARTS: Chart[] = [
  { key: "cpu", name: "CPU", widget: "cpu", unit: "%", limit: 100, source: KUBERNETES },
  { key: "mem", name: "Memory", widget: "mem", unit: "%", limit: 100, source: KUBERNETES },
  { key: "temp", name: "Temperature", widget: "thermal", unit: "°C", source: KUBERNETES },
  {
    key: "power",
    name: "Rack power",
    widget: "watts",
    unit: "W",
    source: { name: "Open Power", to: "/power" },
  },
]
/** After this an empty chart is not one that has just begun. */
const COLLECTS_SECS = 20 * 60

/** The last day of the rack, four charts with one cursor: point, drag a finger, or use the arrow keys. */
export const Day = memo(function Day() {
  const { data, isError, refetch } = useHistory()
  const { data: info } = useInfo()
  const [at, setAt] = useState<number | null>(null)
  const grid = useRef<HTMLDivElement>(null)
  const count = data?.cpu.length ?? 0
  const cursor = at !== null && at < count ? at : null
  const some = data !== undefined && CHARTS.some((c) => data[c.key].some((v) => v !== null))

  // a finger leaves the cursor where it was, until it goes on with something else
  useEffect(() => {
    if (at === null) return
    const away = (e: globalThis.PointerEvent) => {
      if (!grid.current?.contains(e.target as Node)) setAt(null)
    }
    addEventListener("pointerdown", away)
    return () => removeEventListener("pointerdown", away)
  }, [at])

  const young = info === undefined || (data?.end_unix ?? 0) - info.started_unix < COLLECTS_SECS
  const point = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
    setAt(Math.round(x * (count - 1)))
  }
  const told = (i: number) =>
    data
      ? [
          whenOf(timeAt(data, count, i), data.end_unix),
          ...CHARTS.map((c) => {
            const v = data[c.key][i]
            return `${c.name} ${v === null ? "no data" : say(v, c.unit)}`
          }),
        ].join(", ")
      : ""

  return (
    <>
      <p className={styles.when} aria-hidden="true">
        {!some || !data
          ? ""
          : cursor === null
            ? "Latest"
            : whenOf(timeAt(data, count, cursor), data.end_unix)}
      </p>
      {isError && !data ? (
        <div className={styles.failed}>
          <p>The last 24 hours did not load.</p>
          <Button size="sm" variant="secondary" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : data && !some ? (
        <p className={styles.empty}>
          {young ? (
            "Collecting, the lines start in a few minutes."
          ) : (
            <>
              No data in the last 24 hours. <Link to={KUBERNETES.to}>{KUBERNETES.name}</Link>
            </>
          )}
        </p>
      ) : (
        <div className={styles.day}>
          {some && (
            <input
              type="range"
              className={`sr-only ${styles.time}`}
              aria-label="Time in the last 24 hours"
              min={0}
              max={count - 1}
              value={cursor ?? count - 1}
              aria-valuetext={told(cursor ?? count - 1)}
              onChange={(e) => setAt(Number(e.target.value))}
              onFocus={(e) => e.target.matches(":focus-visible") && setAt((i) => i ?? count - 1)}
              onKeyDown={(e) => e.key === "Escape" && setAt(null)}
              onBlur={() => setAt(null)}
            />
          )}
          <div ref={grid} className={styles.charts} aria-busy={!data || undefined}>
            {CHARTS.map((chart) => (
              <One
                key={chart.key}
                chart={chart}
                day={data}
                cursor={cursor}
                young={young}
                onPoint={point}
                onLeave={() => setAt(null)}
              />
            ))}
          </div>
        </div>
      )}
    </>
  )
})

interface OneProps {
  chart: Chart
  day: History | undefined
  cursor: number | null
  /** The rack has not run for long. */
  young: boolean
  onPoint: (e: PointerEvent<HTMLElement>) => void
  onLeave: () => void
}
function One({
  chart: { key, name, widget, unit, limit, source },
  day,
  cursor,
  young,
  onPoint,
  onLeave,
}: OneProps) {
  const widgetOf = useWidgetOf()
  const values: Values = useMemo(() => day?.[key] ?? [], [day, key])
  const known = values.filter((v) => v !== null)
  const ticks = useMemo(() => ticksFor(Math.max(0, ...values.map((v) => v ?? 0)), limit), [values, limit])
  const top = ticks[ticks.length - 1]
  const enough = known.length > 1
  const collects = young || known.length === 1
  const shown = cursor ?? latest(values)
  const value = shown === null ? null : values[shown]
  const range = rangeOf(values, unit)
  const left = (i: number) => `${(i / Math.max(1, values.length - 1)) * 100}%`

  return (
    <article
      className={styles.chart}
      style={{ "--c": widgetOf(widget).color } as CSSProperties}
      aria-label={`${name}, ${value === null ? "no data" : say(value, unit)}${range ? `, ${range}` : ""}`}
    >
      <header className={styles.head}>
        <div>
          <h3>{name}</h3>
          <p>{range ?? "\u00a0"}</p>
        </div>
        {enough && (
          <strong className={styles.value} data-none={value === null || undefined}>
            {value === null ? "No data" : say(value, unit)}
          </strong>
        )}
      </header>
      <div className={styles.frame}>
        <div
          className={styles.plot}
          onPointerMove={enough ? onPoint : undefined}
          onPointerDown={enough ? onPoint : undefined}
          onPointerLeave={(e) => e.pointerType !== "touch" && onLeave()}
        >
          {ticks.map((t) => (
            <span key={t} className={styles.rule} style={{ top: `${(1 - t / top) * 100}%` }}>
              {enough && <small>{t}</small>}
            </span>
          ))}
          {enough && day && (
            <>
              <Line values={values} top={top} />
              {shown !== null && value !== null && (
                <span
                  className={styles.dot}
                  style={{ left: left(shown), top: `${(1 - Math.min(1, value / top)) * 100}%` }}
                />
              )}
              {cursor !== null && <span className={styles.cursor} style={{ left: left(cursor) }} />}
            </>
          )}
          {day && !enough && (
            <p className={styles.none}>
              {collects ? (
                "Collecting, the line starts in a few minutes"
              ) : (
                <>
                  No data in the last 24 hours. <Link to={source.to}>{source.name}</Link>
                </>
              )}
            </p>
          )}
        </div>
        {enough && day && (
          <div className={styles.hours} aria-hidden="true">
            {hoursIn(day, values.length).map(
              (i) =>
                // the time at the cursor takes the place of a mark next to it
                (cursor === null || Math.abs(cursor - i) > values.length / 8) && (
                  <span key={i} style={{ left: left(i) }}>
                    {clockAt(timeAt(day, values.length, i))}
                  </span>
                )
            )}
            {cursor !== null && (
              <span
                className={styles.now}
                style={{ left: `clamp(24px, ${left(cursor)}, calc(100% - 24px))` }}
              >
                {clockAt(timeAt(day, values.length, cursor))}
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  )
}

const Line = memo(function Line({ values, top }: { values: Values; top: number }) {
  const { line, area } = shapeOf(values, top)
  return (
    <svg viewBox={`0 0 ${values.length - 1} 1`} preserveAspectRatio="none" aria-hidden="true">
      <path className={styles.area} d={area} />
      <path className={styles.line} d={line} />
    </svg>
  )
})
