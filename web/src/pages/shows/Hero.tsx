import { useEffect, useState, type CSSProperties, type Ref } from "react"
import { ChevronLeft, ChevronRight, Play, Square } from "lucide-react"
import { motion, useReducedMotion, useTransform } from "motion/react"

import { Button } from "@/components/arc/button/button"
import { Disc } from "@/components/Disc/Disc"
import { Roll } from "@/components/Roll/Roll"
import { useValue } from "@/data/changes"
import { sinceOf, useNow } from "@/data/clock"
import { playShow, stop, type Playing } from "@/data/play"
import { useStatus } from "@/data/queries"
import { MOMENTS } from "@/data/show-art"
import type { ShowInfo } from "@/data/types"
import { orderOf } from "./rotation"
import styles from "./Shows.module.css"

const STEP_MS = 6000
/** A request that shows no effect by then was dropped by the rack. */
const PATIENCE_MS = 4000

const WORDS = ["no", "one", "two", "three", "four", "five", "six"]
const across = (screens: number) => `${WORDS[screens] ?? screens} ${screens === 1 ? "screen" : "screens"}`

interface HeroProps {
  show: ShowInfo
  shows: ShowInfo[]
  screens: number
  playing: Playing | null
  /** Why nothing can start now. */
  why: string | null
  button: Ref<HTMLButtonElement>
  onChoose: (id: string) => void
}

/** One show in the four discs: live while it plays, else its stills. */
export function Hero({ show, shows, screens, playing, why, button, onChoose }: HeroProps) {
  const order = orderOf(screens, useValue<number[] | null | undefined>("shows.order"))
  const other = playing?.kind === "show" && playing.id !== show.id ? playing : null
  const on = playing?.kind === "show" && playing.id === show.id ? playing : null
  const step = useMoments(on === null, show.id)
  const reason = on ? null : (why ?? (other && `${other.title} plays now. Only one show can play at a time.`))

  const at = shows.findIndex((s) => s.id === show.id)
  const go = (by: number) => onChoose(shows[(at + by + shows.length) % shows.length].id)
  return (
    <section className={styles.hero} aria-label="Stage">
      <ol className={styles.rack} style={{ "--screens": Math.max(4, screens) } as CSSProperties}>
        {order.map((screen, i) => {
          const still = { show: show.id, moment: (i + step) % MOMENTS }
          return (
            <li key={screen}>
              {on ? (
                <Disc screen={screen} until={still} label={`${show.title} on Screen ${screen + 1}, live`} />
              ) : (
                <Disc still={still} label={`Still ${i + 1} of ${show.title}`} />
              )}
            </li>
          )
        })}
      </ol>
      <div className={styles.info}>
        <div role="status">
          <h2>{show.title}</h2>
          <p>
            {on ? (
              <>
                On the rack
                <span aria-hidden="true">
                  , <Roll value={on.left} unit="s left" />
                </span>
              </>
            ) : (
              `${show.secs} s across ${across(screens)}`
            )}
          </p>
          {reason && <p className={styles.why}>{reason}</p>}
        </div>
        <div className={styles.acts}>
          <Button variant="ghost" size="lg" iconOnly aria-label="Previous show" onClick={() => go(-1)}>
            <ChevronLeft size={20} strokeWidth={1.75} aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="lg" iconOnly aria-label="Next show" onClick={() => go(1)}>
            <ChevronRight size={20} strokeWidth={1.75} aria-hidden="true" />
          </Button>
          <PlayButton id={show.id} on={on !== null} off={reason !== null} button={button} />
        </div>
      </div>
      <Track show={show} on={on !== null} />
    </section>
  )
}

/** Goes a moment further every few seconds, while the stills are on view. */
function useMoments(run: boolean, show: string): number {
  const reduced = useReducedMotion()
  const [step, setStep] = useState(0)
  const [of, setOf] = useState(show)
  if (of !== show) {
    setOf(show)
    setStep(0)
  }
  useEffect(() => {
    if (!run || reduced) return
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") setStep((s) => s + 1)
    }, STEP_MS)
    return () => clearInterval(timer)
  }, [run, reduced, show])
  return step
}

interface PlayProps {
  id: string
  on: boolean
  off: boolean
  button: Ref<HTMLButtonElement>
}
function PlayButton({ id, on, off, button }: PlayProps) {
  /** What was asked of which show, until the rack does it or something else comes up. */
  const [asked, setAsked] = useState<{ id: string; on: boolean } | null>(null)
  if (asked !== null && (asked.id !== id || asked.on === on || off)) setAsked(null)
  useEffect(() => {
    if (asked === null) return
    const timer = setTimeout(() => setAsked(null), PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [asked])
  const press = () => {
    if (off || asked !== null) return
    setAsked({ id, on: !on })
    void (on ? stop() : playShow(id)).catch(() => setAsked(null))
  }
  return (
    <Button
      ref={button}
      size="lg"
      loading={asked !== null}
      aria-disabled={off || undefined}
      data-off={off || undefined}
      onClick={press}
    >
      {on ? (
        <Square size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
      ) : (
        <Play size={16} fill="currentColor" strokeWidth={0} aria-hidden="true" />
      )}
      {on ? "Stop show" : "Play on the rack"}
    </Button>
  )
}

function Track({ show, on }: { show: ShowInfo; on: boolean }) {
  const now = useNow()
  const { data: status } = useStatus()
  const left = status?.play?.left_secs ?? 0
  const scaleX = useTransform(now, (t) =>
    on ? Math.min(1, Math.max(0, 1 - (left - sinceOf(0, t) / 1000) / show.secs)) : 0
  )
  return (
    <div className={styles.track} data-on={on || undefined} aria-hidden="true">
      <motion.i style={{ scaleX }} />
    </div>
  )
}
