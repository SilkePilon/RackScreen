import { useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { ChevronDown, Square, TriangleAlert } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { Link, useNavigate } from "react-router"

import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Coded } from "@/components/Coded/Coded"
import { Roll } from "@/components/Roll/Roll"
import { useWidgetOf } from "@/data/catalog"
import { useValue } from "@/data/changes"
import { startPanels, stop, type Playing } from "@/data/play"
import { usePower, useSources, useStatus } from "@/data/queries"
import type { RackScreen, RackState } from "@/data/rack"
import type { HaEntityCfg, PowerStatus, Status, Tone } from "@/data/types"
import { duration } from "@/data/words"
import { healthOf, type Trouble } from "./health"
import styles from "./Health.module.css"

interface Props {
  screens: RackScreen[]
  state: RackState
  playing: Playing | null
}

/** How the rack is, in one sentence. The rest unfolds; what is wrong takes its place. */
export function Health({ screens, state, playing }: Props) {
  const { data: status } = useStatus()
  const { data: sources } = useSources()
  const { data: power } = usePower()
  const widgetOf = useWidgetOf()
  const wake = useValue<string>("night.end")
  const entities = useValue<HaEntityCfg[] | null>("homeassistant.entities") ?? undefined
  const [open, setOpen] = useState(false)
  const reduced = useReducedMotion()

  const health = useMemo(
    () => (sources && status ? healthOf({ sources, screens, widgetOf, status, power, entities }) : null),
    [sources, screens, widgetOf, status, power, entities]
  )
  const around = lineFor(state, status, wake)
  const dark = state === "stopped" && status ? stopped(status) : null
  // a dark or sleeping rack says that first; what fails is then in the details
  const first = dark ?? (around === null ? (health?.troubles[0] ?? null) : null)
  const others = [...(health?.troubles.filter((t) => t !== first) ?? []), ...(health?.aside ?? [])]
  const line = around ?? first?.title ?? health?.line ?? ""
  const show = state === "show" && playing?.kind === "show" && !first ? playing : null
  const facts = factsOf(status, power)
  const top = useRef<HTMLButtonElement>(null)
  useFocusAfter(show !== null, top)

  return (
    <div className={styles.health}>
      <div className={styles.top} role="status">
        {show ? (
          <>
            <h2 className={styles.line}>
              {show.title} is playing
              <span className={styles.left} aria-hidden="true">
                <Roll value={show.left} unit="s" />
              </span>
            </h2>
            <StopButton />
          </>
        ) : (
          <h2 className={styles.line} data-first={first ? "" : undefined}>
            <button
              ref={top}
              type="button"
              aria-expanded={open}
              disabled={!line}
              onClick={() => setOpen(!open)}
            >
              {first && (
                <TriangleAlert className={styles.alert} size={20} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>{line}</span>
              {line && (
                <ChevronDown className={styles.more} size={18} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          </h2>
        )}
      </div>
      {first && (
        <div className={styles.first}>
          <p>
            <Coded text={first.text} />
          </p>
          <div>
            {first === dark ? <StartButton /> : <Act trouble={first} />}
            {others.length > 0 && !open && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOpen(true)
                  top.current?.focus()
                }}
              >
                {others.length} more {others.length === 1 ? "problem" : "problems"}
              </Button>
            )}
          </div>
        </div>
      )}
      <AnimatePresence initial={false}>
        {open && !show && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
            style={{ overflow: "hidden" }}
          >
            {facts.length > 0 && (
              <dl className={styles.facts}>
                {facts.map(({ name, value, tone }) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd data-tone={tone}>{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {others.length > 0 && (
              <ul className={styles.others}>
                {others.map((t) => (
                  <li key={t.id}>
                    <p>
                      <strong>{t.title}</strong> <Coded text={t.text} />
                    </p>
                    {t.action && <Link to={t.action.to}>{t.action.label}</Link>}
                  </li>
                ))}
              </ul>
            )}
            {state === "asleep" && (
              <p className={styles.note}>
                <Link to="/settings#night-enabled">Change the night</Link>
              </p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function Act({ trouble: { action } }: { trouble: Trouble }) {
  const navigate = useNavigate()
  if (!action) return null
  return (
    <Button size="sm" onClick={() => void navigate(action.to)}>
      {action.label}
    </Button>
  )
}

function StartButton() {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      size="sm"
      loading={busy}
      onClick={() => {
        setBusy(true)
        void startPanels()
          .catch(() => {})
          .finally(() => setBusy(false))
      }}
    >
      Start the panels
    </Button>
  )
}

/** Gives the focus to `next` when what had it, such as a stop button, goes away by itself. */
export function useFocusAfter(there: boolean, next: RefObject<HTMLElement | null>) {
  const was = useRef(there)
  useEffect(() => {
    if (was.current && !there && document.activeElement === document.body)
      next.current?.focus({ preventScroll: true })
    was.current = there
  }, [there, next])
}

/** Ends what plays over the loops. */
export function StopButton({ label = "Stop" }: { label?: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={busy}
      onClick={() => {
        setBusy(true)
        void stop().catch(() => setBusy(false))
      }}
    >
      <Square size={10} fill="currentColor" strokeWidth={0} aria-hidden="true" />
      {label}
    </Button>
  )
}

const stopped = ({ monitor: { state, error } }: Status): Trouble => ({
  id: "stopped",
  title: state === "error" ? "The panels could not start" : "The panels are stopped",
  text: error ? `The Pi says: ${error}` : "The screens stay dark until they are started.",
  action: null,
})

/** What the rack as a whole does, when that is not running its loops. */
function lineFor(state: RackState, status: Status | undefined, wake: string): string | null {
  switch (state) {
    case "starting":
      return "The panels are starting"
    case "asleep":
      return status?.night.mode === "auto" ? `The panels are asleep until ${wake}` : "The panels are asleep"
    case "test":
      return "The test pattern is on the screens"
    default:
      return null
  }
}

interface Fact {
  name: string
  value: string
  tone?: Tone
}
function factsOf(status: Status | undefined, power: PowerStatus | undefined): Fact[] {
  const tile = (key: string) => status?.tiles.find((t) => t.key === key)
  const of = (value: string) => value.replace("/", " of ")
  const facts: Fact[] = []
  const [nodes, pods, alerts, battery] = ["nodes", "pods", "alerts", "ups"].map(tile)
  if (nodes) facts.push({ name: "Nodes ready", value: of(nodes.value), tone: nodes.tone })
  if (pods) facts.push({ name: "Pods running", value: of(pods.value), tone: pods.tone })
  if (alerts)
    facts.push({ name: "Alerts", value: alerts.value === "0" ? "None" : alerts.value, tone: alerts.tone })
  const ups = power?.ups
  if (ups && ups.nominal_w > 0)
    facts.push({ name: "Rack power", value: `${Math.round((ups.load_pct * ups.nominal_w) / 100)}\u00a0W` })
  const charge = ups?.charge_pct ?? (battery ? Number(battery.value) : null)
  if (charge !== null)
    facts.push({
      name: "UPS",
      value: [`${Math.round(charge)}%`, ups?.runtime_secs ? `${duration(ups.runtime_secs)} left` : ""]
        .filter(Boolean)
        .join(", "),
      tone: ups?.on_battery ? "warn" : battery?.tone,
    })
  const temp = status?.host.cpu_temp_c
  if (temp != null) facts.push({ name: "Pi temperature", value: `${Math.round(temp)}\u00a0°C` })
  return facts
}
