import { useState, type ReactNode } from "react"
import { CircleAlert, TriangleAlert } from "lucide-react"
import { Link, useNavigate } from "react-router"

import { Button } from "@/components/arc/button/button"
import { RadioCards } from "@/components/arc/radio-cards/radio-cards"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { ask } from "@/components/Ask"
import { Anchor, useEditable } from "@/components/Field/Field"
import { Roll } from "@/components/Roll/Roll"
import { api } from "@/data/api"
import { change, configNow, failure } from "@/data/changes"
import { usePowerSetup } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { PowerMode } from "@/data/types"
import { duration, list } from "@/data/words"
import { askMode, lacking } from "./ask"
import { agreed, quietly, refresh, useLive } from "./live"
import { nowOf, signalled } from "./say"
import styles from "./Power.module.css"

const R = 108
const ROUND = 2 * Math.PI * R

/** The battery as one of the round screens: how full it is, and how long that lasts. */
function Battery() {
  const { status, stale } = useLive()
  const ups = status?.ups
  const mood = stale || !ups ? "unknown" : !ups.on_battery ? "good" : ups.low_battery ? "bad" : "warn"
  const pct = ups?.charge_pct ?? null
  return (
    <div className={styles.disc} data-mood={mood}>
      <svg viewBox="0 0 240 240" aria-hidden="true">
        <circle cx="120" cy="120" r={R} />
        {pct !== null && (
          <circle
            className={styles.ring}
            cx="120"
            cy="120"
            r={R}
            strokeDasharray={`${(pct / 100) * ROUND} ${ROUND}`}
            transform="rotate(-90 120 120)"
          />
        )}
      </svg>
      <p>
        <strong>
          {pct === null ? "?" : <Roll value={Math.round(pct)} />}
          {pct !== null && <small>%</small>}
        </strong>
        <span>{ups?.runtime_secs == null ? "Not known" : duration(ups.runtime_secs)}</span>
      </p>
    </div>
  )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}

export function Hero() {
  const { cfg, status, course, error, loading } = useLive()
  if (!status)
    return (
      <section className={styles.hero} aria-label="The UPS now" aria-busy={loading}>
        <div className={styles.lead}>
          {loading ? (
            <Skeleton lines={4} />
          ) : (
            <>
              <h2>RackScreen does not know how the UPS is doing</h2>
              <p role="alert">{error}</p>
              <Button variant="secondary" onClick={() => void refresh()}>
                Try again
              </Button>
            </>
          )}
        </div>
        <Mode />
      </section>
    )
  const now = nowOf(status, course, cfg)
  const leaving = signalled(status, course)
  const { ups, hosts, recs, nut_ok, nut_error } = status
  const ready = hosts.filter((h) => h.connected).length
  const watt = ups && ups.nominal_w > 0 ? Math.round((ups.load_pct / 100) * ups.nominal_w) : null
  return (
    <section className={styles.hero} aria-label="The UPS now">
      <Battery />
      <div className={styles.lead}>
        <h2>{now.title}</h2>
        <p className="sr-only" role="status">
          {now.title}
        </p>
        <p>{now.text}</p>
        {!nut_ok && (
          <p className={styles.warning} data-tone="bad">
            <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
            <span>
              {ups ? "NUT stopped answering, so these are the last numbers. " : ""}
              {nut_error ? `NUT says: ${nut_error}. ` : ""}Check that the UPS is plugged into this Pi and that
              NUT runs, or <Link to="#power-nut-host">check its address</Link>.
            </span>
          </p>
        )}
        {ups && (
          <dl className={styles.facts}>
            <Fact name="Load">
              {watt === null
                ? `${Math.round(ups.load_pct)}%`
                : `${watt}\u00a0W, ${Math.round(ups.load_pct)}%`}
            </Fact>
            {/* a UPS that does not measure it is told as 0 */}
            {(ups.input_v > 0 || ups.on_battery) && (
              <Fact name="Input">{`${Math.round(ups.input_v)}\u00a0V`}</Fact>
            )}
            <Fact name="Full battery">
              {recs?.full_runtime_secs == null ? "Not known" : `About ${duration(recs.full_runtime_secs)}`}
            </Fact>
            <Fact name={leaving ? "Machines still on" : "Machines ready"}>
              {!nut_ok ? "Not known" : hosts.length ? `${ready} of ${hosts.length}` : "None"}
            </Fact>
            {ups.charging && <Fact name="Battery">Charging</Fact>}
          </dl>
        )}
      </div>
      <Mode />
    </section>
  )
}

const SAID: Record<PowerMode, string> = {
  off: "Automatic shutdown is off",
  dry: "Automatic shutdown is a dry run",
  armed: "Automatic shutdown is armed",
}

/** Off, dry run or armed. It is never undone with one press, so there is no undo for it. */
function Mode() {
  const { cfg, status, course } = useLive()
  const { data: setup } = usePowerSetup()
  const editable = useEditable()
  const navigate = useNavigate()
  const missing = lacking(status)
  /** What it was, while the Pi did not answer yet. */
  const [waiting, setWaiting] = useState<PowerMode | null>(null)

  /** Null: the Pi does not say. */
  const hasPassword = () =>
    queryClient
      .ensureQueryData({ queryKey: keys.powerSetup, queryFn: api.powerSetup })
      .then((s) => s.password_set)
      .catch(() => null)

  const choose = async (to: PowerMode) => {
    const password = to === "armed" ? await hasPassword() : true
    if (password === null)
      return failure("Not armed: the Pi did not say if this page has a password. Try again.")
    if (!password) {
      const go = await ask({
        title: "Set a password first",
        text: "An armed shutdown can be started from this page. Without a password, everyone in your network could power off your machines.",
        go: "Set a password",
      })
      if (go) void navigate("/settings#web-password")
      return
    }
    if (to === "armed" && (!status || missing.length)) {
      const go = await ask({
        title: "The shutdown is not ready to be armed",
        text: status
          ? `Still to set up: ${list(missing)}. Until then a machine could lose its power without shutting down.`
          : "RackScreen does not know how the UPS and the machines are doing.",
        go: "Go to Setup",
      })
      if (go) void navigate("#setup")
      return
    }
    if (!(await agreed((now) => askMode(to, now.cfg, now.status, now.course)))) return
    // armed is only shown when the Pi says so
    setWaiting(configNow().config.power.mode)
    quietly(
      change({ text: SAID[to], set: { "power.mode": to } }).finally(() => {
        setWaiting(null)
        return refresh()
      })
    )
  }
  return (
    <Anchor path="power.mode">
      <div className={styles.mode}>
        <h3 id="power-mode-name">Automatic shutdown</h3>
        <RadioCards
          aria-labelledby="power-mode-name"
          layout="list"
          value={waiting ?? cfg.mode}
          disabled={!editable}
          onValueChange={(to) => waiting === null && void choose(to as PowerMode)}
          options={[
            { value: "off", label: "Off", description: "RackScreen does nothing when the power fails." },
            { value: "dry", label: "Dry run", description: "Writes down every step, and stops nothing." },
            { value: "armed", label: "Armed", description: "Stops the apps and powers off the machines." },
          ]}
        />
        {waiting !== null && (
          <p className={styles.quiet} role="status">
            Waiting for the Pi
          </p>
        )}
        {cfg.mode === "armed" && status && course.phase !== "signal" && missing.length > 0 && (
          <p className={styles.warning} data-tone="bad" role="status">
            <TriangleAlert size={16} strokeWidth={2} aria-hidden="true" />
            <span>
              Armed, but not complete: {list(missing)}. <Link to="#setup">Go to Setup</Link>
            </span>
          </p>
        )}
        {setup?.password_set === false && cfg.mode !== "armed" && (
          <p className={styles.quiet}>
            Arming needs a password. <Link to="/settings#web-password">Set a password</Link>
          </p>
        )}
      </div>
    </Anchor>
  )
}
