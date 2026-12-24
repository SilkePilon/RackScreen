import { useState } from "react"

import { Button } from "@/components/arc/button/button"
import Slider from "@/components/arc/slider/slider"
import { Anchor, useEditable } from "@/components/Field/Field"
import { Roll } from "@/components/Roll/Roll"
import { change, useValue } from "@/data/changes"
import { useStatus } from "@/data/queries"
import { SETTINGS } from "@/data/settings"
import type { ThresholdsCfg } from "@/data/types"
import styles from "./Thresholds.module.css"
import page from "./Advanced.module.css"

type Key = keyof ThresholdsCfg

interface Limit {
  key: Key
  name: string
  /** The tile of the status with the value now. */
  tile: string
  unit: string
  min: number
  max: number
  /** What the ring goes from and to, on the glass. */
  ring: [number, number]
  /** From where on it changes, and into what. */
  steps: (hot: number) => { from: number; tone: "warn" | "bad" }[]
  says: (hot: number) => string
  saved: string
}

const LIMITS: Limit[] = [
  {
    key: "hot_cpu",
    name: "Processor",
    tile: "cpu",
    unit: "%",
    min: 1,
    max: 100,
    ring: [0, 100],
    steps: (hot) => [{ from: hot, tone: "warn" }],
    says: (hot) => `From ${hot}% the CPU widget turns amber and says High load.`,
    saved: "The CPU is busy from",
  },
  {
    key: "hot_mem",
    name: "Memory",
    tile: "mem",
    unit: "%",
    min: 1,
    max: 100,
    ring: [0, 100],
    steps: (hot) => [{ from: hot, tone: "warn" }],
    says: (hot) => `From ${hot}% the Memory widget turns amber and says High memory.`,
    saved: "The memory is full from",
  },
  {
    key: "hot_temp",
    name: "Temperature",
    tile: "temp",
    unit: "°",
    min: 20,
    max: 120,
    ring: [30, 85],
    steps: (hot) => [
      { from: hot - 5, tone: "warn" },
      { from: hot + 5, tone: "bad" },
    ],
    says: (hot) => `The Thermal widget turns amber from ${hot - 5}° and red from ${hot + 5}°.`,
    saved: "It is hot from",
  },
]

export function Thresholds() {
  const saved = useValue<ThresholdsCfg>("thresholds")
  const { data: status } = useStatus()
  const editable = useEditable()
  const [drag, setDrag] = useState<{ key: Key; value: number } | null>(null)
  const defaults = Object.fromEntries(
    LIMITS.map(({ key }) => [`thresholds.${key}`, SETTINGS[`thresholds.${key}`].def])
  )
  const changed = LIMITS.some(({ key }) => saved[key] !== defaults[`thresholds.${key}`])
  return (
    <>
      <div className={page.intro}>
        <p>The inner ring is your cluster now. The outer ring shows from where a widget warns.</p>
        {changed && (
          <Button
            variant="secondary"
            disabled={!editable}
            onClick={() =>
              void change({ text: "The thresholds are the default ones", set: defaults }).catch(() => {})
            }
          >
            Use the defaults
          </Button>
        )}
      </div>
      <ul className={styles.limits}>
        {LIMITS.map((limit) => {
          const { key, unit, tile } = limit
          const hot = drag?.key === key ? drag.value : saved[key]
          const said = status?.tiles.find((t) => t.key === tile)
          const now = said && Number.isFinite(Number(said.value)) ? Number(said.value) : null
          return (
            <li key={key}>
              <Dial limit={limit} hot={hot} now={now} />
              <div>
                <h2>{limit.name}</h2>
                <p>{limit.says(hot)}</p>
                <Anchor path={`thresholds.${key}`}>
                  <Slider
                    label="Hot from"
                    value={hot}
                    min={limit.min}
                    max={limit.max}
                    step={1}
                    format={(v) => `${Math.round(v)}${unit}`}
                    disabled={!editable}
                    onValueChange={(value) => setDrag({ key, value })}
                    onValueCommit={(value) =>
                      void change({
                        text: `${limit.saved} ${value}${unit}`,
                        set: { [`thresholds.${key}`]: value },
                        key: `thresholds.${key}`,
                      })
                        .catch(() => {})
                        .finally(() => setDrag(null))
                    }
                  />
                </Anchor>
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}

const R = 104
const ROUND = 2 * Math.PI * R

function Dial({ limit, hot, now }: { limit: Limit; hot: number; now: number | null }) {
  const [from, to] = limit.ring
  const at = (v: number) => Math.min(1, Math.max(0, (v - from) / (to - from)))
  const steps = limit.steps(hot)
  const tone = now === null ? "none" : (steps.findLast((s) => now >= s.from)?.tone ?? "good")
  const arc = (a: number, b: number) => ({
    strokeDasharray: `${Math.max(0, b - a) * ROUND} ${ROUND}`,
    transform: `rotate(${a * 360 - 90} 120 120)`,
  })
  return (
    <div className={styles.dial} data-tone={tone}>
      <svg viewBox="0 0 240 240" aria-hidden="true">
        <circle cx="120" cy="120" r={R} />
        {steps.map((s, i) => (
          <circle
            key={s.tone}
            className={styles.zone}
            data-tone={s.tone}
            cx="120"
            cy="120"
            r={R}
            {...arc(at(s.from), i + 1 < steps.length ? at(steps[i + 1].from) : 1)}
          />
        ))}
        {now !== null && (
          <circle className={styles.value} cx="120" cy="120" r={R - 13} {...valueArc(at(now))} />
        )}
      </svg>
      <p>
        <strong>
          {now === null ? "?" : <Roll value={now} />}
          {now !== null && <small>{limit.unit}</small>}
        </strong>
        <span>{now === null ? "Not known" : limit.key === "hot_temp" ? "Hottest node" : "Now"}</span>
      </p>
    </div>
  )
}
const INNER = 2 * Math.PI * (R - 13)
const valueArc = (part: number) => ({
  strokeDasharray: `${part * INNER} ${INNER}`,
  transform: "rotate(-90 120 120)",
})
