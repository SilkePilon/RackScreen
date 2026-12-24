import { useEffect, useMemo, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useLocation, useNavigate, useParams } from "react-router"

import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { AskDialog } from "@/components/Ask"
import { Page } from "@/components/Page/Page"
import { useSources } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { SourceId } from "@/data/types"
import { phaseOf, remember, stillTrying, type Memories, type Tries } from "./phases"
import { Problem } from "./Problem"
import { idle, Row } from "./Row"
import styles from "./Sources.module.css"

/** How long the page keeps asking after a change, for an answer sooner than the usual five seconds. */
const HURRY_MS = 30_000

/** Where the widgets get their data: what does not work first, then what does, then what could. */
export default function Sources() {
  const { id } = useParams()
  const { state: how } = useLocation()
  const navigate = useNavigate()
  const reduced = useReducedMotion()
  const { data, dataUpdatedAt, isError, isFetching, refetch } = useSources()

  const [seen, setSeen] = useState<{ at: number; memories: Memories }>({ at: 0, memories: {} })
  const [tries, setTries] = useState<Tries>({})
  if (data && dataUpdatedAt !== seen.at) {
    setSeen({ at: dataUpdatedAt, memories: remember(seen.memories, data, dataUpdatedAt) })
    setTries(stillTrying(tries, data))
  }
  const [tick, setTick] = useState(0)
  const now = Math.max(tick, dataUpdatedAt)

  const last = Math.max(0, ...Object.values(tries))
  const busy =
    (now - last < HURRY_MS && last > 0) || Object.values(seen.memories).some((m) => m.left !== null)
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => {
      setTick(Date.now())
      void queryClient.invalidateQueries({ queryKey: keys.sources }, { cancelRefetch: false })
    }, 1000)
    return () => clearInterval(timer)
  }, [busy])

  const { problems, on, off } = useMemo(() => {
    const placed = (data ?? []).map((s) => ({
      source: s,
      phase: phaseOf(s, seen.memories[s.id], tries[s.id], now),
    }))
    return {
      problems: placed.flatMap(({ source, phase }) =>
        phase === null
          ? []
          : [{ phase, source: source.state === "attention" ? source : seen.memories[source.id]!.was }]
      ),
      on: placed.filter((p) => p.phase === null && p.source.state !== "off").map((p) => p.source),
      off: placed.filter((p) => p.source.state === "off").map((p) => p.source),
    }
  }, [data, seen, tries, now])

  const toggle = (which: SourceId, open: boolean) =>
    void navigate(open ? `/sources/${which}` : "/sources", {
      replace: true,
      preventScrollReset: true,
      state: { ...(how as object | null), toggled: true },
    })
  const row = (which: SourceId) => ({
    open: id === which,
    onToggle: () => toggle(which, id !== which),
    onTry: () => {
      setTick(Date.now())
      setTries((t) => ({ ...t, [which]: Date.now() }))
      void queryClient.invalidateQueries({ queryKey: keys.sources })
    },
  })

  return (
    <Page title="Sources">
      {!data ? (
        <div className={styles.loading} aria-busy={!isError}>
          {isError ? (
            <>
              <p role="alert">The sources did not load.</p>
              <Button variant="secondary" loading={isFetching} onClick={() => void refetch()}>
                Try again
              </Button>
            </>
          ) : (
            <Skeleton lines={6} />
          )}
        </div>
      ) : (
        <>
          <section aria-label="Needs attention" className={styles.problems}>
            <AnimatePresence
              initial={false}
              onExitComplete={() => {
                if (id && idle()) document.querySelector<HTMLElement>(`#source-${id} button`)?.focus()
              }}
            >
              {problems.map(({ source, phase }) => (
                <motion.div
                  key={source.id}
                  className={styles.fold}
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
                >
                  <Problem source={source} phase={phase} {...row(source.id)} />
                </motion.div>
              ))}
            </AnimatePresence>
          </section>
          {on.length > 0 && (
            <section className={styles.section} aria-labelledby="sources-on">
              <div className={styles.heads}>
                <h2 id="sources-on">Connected</h2>
                <span aria-hidden="true">Widgets</span>
                <span aria-hidden="true">Screens</span>
              </div>
              <ul>
                {on.map((s) => (
                  <Row key={s.id} source={s} {...row(s.id)} />
                ))}
              </ul>
            </section>
          )}
          {off.length > 0 && (
            <section className={styles.section} aria-labelledby="sources-off">
              <h2 id="sources-off">Not set up yet</h2>
              <ul>
                {off.map((s) => (
                  <Row key={s.id} source={s} {...row(s.id)} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      <AskDialog />
    </Page>
  )
}
