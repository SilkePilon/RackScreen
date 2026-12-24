import { useMemo, useState } from "react"

import { Button } from "@/components/arc/button/button"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { usePowerHistory } from "@/data/queries"
import { count } from "@/data/words"
import { linesOf } from "./history"
import styles from "./Power.module.css"

const FEW = 8
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" })
const CLOCK = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })

export function Log() {
  const { data, isPending, refetch } = usePowerHistory()
  const [all, setAll] = useState(false)
  const lines = useMemo(() => linesOf(data?.entries ?? []), [data])
  return (
    <section className={styles.section} aria-labelledby="power-history">
      <h2 id="power-history">History</h2>
      {!data ? (
        isPending ? (
          <Skeleton lines={3} />
        ) : (
          <p className={styles.about}>
            The history did not load.{" "}
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Try again
            </Button>
          </p>
        )
      ) : lines.length === 0 ? (
        <p className={styles.about}>Nothing yet. Power failures, tests and shutdowns show here.</p>
      ) : (
        <>
          <ol className={styles.log}>
            {lines.slice(0, all ? undefined : FEW).map((l, i) => (
              <li key={`${l.unix}-${lines.length - i}`} data-tone={l.tone}>
                <time dateTime={new Date(l.unix * 1000).toISOString()}>
                  {DAY.format(l.unix * 1000)}, {CLOCK.format(l.unix * 1000)}
                </time>
                {l.steps.length ? (
                  <details>
                    <summary>{l.text}</summary>
                    <ul>
                      {l.steps.map((s, n) => (
                        <li key={n}>{s}</li>
                      ))}
                    </ul>
                  </details>
                ) : (
                  <p>{l.text}</p>
                )}
              </li>
            ))}
          </ol>
          {lines.length > FEW && (
            <Button size="sm" variant="secondary" onClick={() => setAll(!all)}>
              {all ? "Show less" : `Show all ${count(lines.length, "line")}`}
            </Button>
          )}
        </>
      )}
    </section>
  )
}
