import type { ReactNode } from "react"

import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { Roll } from "@/components/Roll/Roll"
import { errorMessage } from "@/data/api"
import { useInfo, useSystem } from "@/data/queries"
import type { SystemInfo } from "@/data/types"
import { diskPct, gigabytes, megabytes, memoryPct, upFor, verdictOf, warmth } from "./pi"
import { Section } from "./Section"
import styles from "./Settings.module.css"
import own from "./ThisPi.module.css"

const R = 108
const ROUND = 2 * Math.PI * R

type Mood = "good" | "warn" | "bad"
const moodAt = (v: number, warn: number, bad: number): Mood =>
  v >= bad ? "bad" : v >= warn ? "warn" : "good"

/** One thing that is measured, as one of the round screens. */
function Gauge(props: {
  name: string
  value: number | null
  unit: string
  /** How far round it is, 0 to 100. */
  pct?: number
  mood: Mood
  text: string
}) {
  const { name, value, unit, mood, text } = props
  const pct = Math.min(100, Math.max(0, props.pct ?? value ?? 0))
  return (
    <li>
      <div className={own.gauge} data-mood={value === null ? "unknown" : mood}>
        <svg viewBox="0 0 240 240" aria-hidden="true">
          <circle cx="120" cy="120" r={R} />
          {value !== null && (
            <circle
              className={own.ring}
              cx="120"
              cy="120"
              r={R}
              strokeDasharray={`${(pct / 100) * ROUND} ${ROUND}`}
              transform="rotate(-90 120 120)"
            />
          )}
        </svg>
        <strong>
          {value === null ? "?" : <Roll value={Math.round(value)} />}
          {value !== null && <small>{unit}</small>}
        </strong>
      </div>
      <div>
        <h4>{name}</h4>
        <p>{value === null ? "Not known" : text}</p>
      </div>
    </li>
  )
}

export function ThisPi() {
  const { data: s, error, refetch } = useSystem()
  const { data: info } = useInfo()
  return (
    <Section id="this-pi" title="This Pi" about={s?.model ?? undefined}>
      {!s ? (
        error ? (
          <div className={styles.failed}>
            <p>The Pi did not say how it is. {errorMessage(error)}</p>
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <div className={own.wait}>
            <Skeleton lines={4} />
          </div>
        )
      ) : (
        <Body s={s} sim={info?.sim ?? false} />
      )}
    </Section>
  )
}

function Body({ s, sim }: { s: SystemInfo; sim: boolean }) {
  const verdict = verdictOf(s)
  const [memory, disk] = [memoryPct(s), diskPct(s)]
  const { cpu, process: own_ } = s
  return (
    <>
      <div className={own.pi}>
        <div className={own.verdict} data-tone={verdict.tone}>
          <h3>{verdict.title}</h3>
          <p>{verdict.text}</p>
          {s.uptime_secs !== null && <p>It has been on for {upFor(s.uptime_secs)}.</p>}
          {sim && <p>This is the simulator, so these are the numbers of the computer it runs on.</p>}
        </div>
        <ul className={own.gauges}>
          <Gauge
            name="Temperature"
            value={cpu.temp_c}
            unit="°"
            mood={moodAt(cpu.temp_c ?? 0, 70, 80)}
            text={warmth(cpu.temp_c ?? 0)}
          />
          <Gauge
            name="Processor"
            value={cpu.usage_pct}
            unit="%"
            mood="good"
            text={own_.cpu_pct === null ? "In use" : `RackScreen takes ${Math.round(own_.cpu_pct)}%`}
          />
          <Gauge
            name="Memory"
            value={memory}
            unit="%"
            mood={moodAt(memory ?? 0, 85, 92)}
            text={s.memory ? `${megabytes(s.memory.available_mb)} free` : ""}
          />
          <Gauge
            name="Storage"
            value={disk}
            unit="%"
            mood={moodAt(disk ?? 0, 80, 90)}
            text={s.disk ? `${gigabytes(s.disk.total_gb - s.disk.used_gb)} free` : ""}
          />
        </ul>
      </div>
      <details className={styles.details}>
        <summary>Everything about this Pi</summary>
        <dl className={`${styles.facts} ${own.all}`}>
          <Fact name="Name">{s.hostname}</Fact>
          {s.model && <Fact name="Model">{s.model}</Fact>}
          {s.os && <Fact name="System">{s.os}</Fact>}
          <Fact name="Kernel">{[s.kernel, s.arch].filter(Boolean).join(", ")}</Fact>
          {s.network.map((n) => (
            <Fact key={n.iface + n.ipv4} name={n.iface} copy={n.ipv4}>
              {n.ipv4}
            </Fact>
          ))}
          {cpu.load && <Fact name="Load">{cpu.load.map((l) => l.toFixed(2)).join(", ")}</Fact>}
          {cpu.freq_mhz !== null && (
            <Fact name="Processor speed">
              {cpu.freq_mhz} MHz{cpu.cores !== null && `, ${cpu.cores} cores`}
            </Fact>
          )}
          {s.memory && (
            <Fact name="Memory">
              {megabytes(s.memory.used_mb)} of {megabytes(s.memory.total_mb)}
            </Fact>
          )}
          {s.memory && s.memory.swap_total_mb > 0 && (
            <Fact name="Swap">
              {megabytes(s.memory.swap_used_mb)} of {megabytes(s.memory.swap_total_mb)}
            </Fact>
          )}
          {s.disk && (
            <Fact name="Storage">
              {gigabytes(s.disk.used_gb)} of {gigabytes(s.disk.total_gb)} at {s.disk.path}
            </Fact>
          )}
          <Fact name="RackScreen">
            On for {upFor(own_.uptime_secs)}
            {own_.rss_mb !== null && `, ${megabytes(own_.rss_mb)} of memory`}
            {own_.threads !== null && `, ${own_.threads} threads`}
          </Fact>
        </dl>
      </details>
    </>
  )
}

function Fact({ name, copy, children }: { name: string; copy?: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
      {copy && <CopyButton iconOnly variant="plain" value={copy} label={`Copy ${copy}`} />}
    </div>
  )
}
