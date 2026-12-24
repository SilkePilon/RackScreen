import type { CSSProperties } from "react"
import { Link } from "react-router"

import { ReadOnly } from "@/components/States/States"
import { inTheWay, usePlaying } from "@/data/play"
import { usePower, useStatus } from "@/data/queries"
import { useRack } from "@/data/rack"
import { Day } from "./Day"
import { Health } from "./Health"
import { QuickPlay } from "./QuickPlay"
import { Stage } from "./Stage"
import { Tape } from "./Tape"
import styles from "./Home.module.css"

/** What the rack does now, what comes next, and how it has been. */
export default function Home() {
  const { screens, state } = useRack()
  const { data: status } = useStatus()
  const { data: power } = usePower()
  const playing = usePlaying()
  const blocked = inTheWay(status, power?.view?.takeover)
  return (
    <div className={styles.page}>
      <title>Home · RackScreen</title>
      <h1 className="sr-only">Home</h1>
      <div className={styles.hero}>
        <Health screens={screens} state={state} playing={playing} />
        <div className={styles.notice}>
          <ReadOnly />
        </div>
        <ol className={styles.rack} style={{ "--screens": screens.length } as CSSProperties}>
          {screens.map((s) => (
            <Stage key={s.index} screen={s} state={state} playing={playing} blocked={blocked} />
          ))}
        </ol>
      </div>
      <section aria-labelledby="next">
        <div className={styles.head}>
          <h2 id="next">Now and next</h2>
          <Link to="/screens">Edit screens</Link>
        </div>
        <Tape screens={screens} state={state} />
      </section>
      {screens.length > 1 && (
        <section className={styles.section} aria-labelledby="quick">
          <div className={styles.head}>
            <h2 id="quick">Quick play</h2>
            <Link to="/shows">See all shows</Link>
          </div>
          <QuickPlay playing={playing} blocked={blocked} />
        </section>
      )}
      <section className={styles.section} aria-labelledby="day">
        <div className={styles.head}>
          <h2 id="day">Last 24 hours</h2>
        </div>
        <Day />
      </section>
    </div>
  )
}
