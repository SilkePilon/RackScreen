import type { ReactNode } from "react"
import { Link } from "react-router"

import { Anchor, SwitchRow } from "@/components/Field/Field"
import { SETTINGS, type SettingPath } from "@/data/settings"
import type { PowerCfg } from "@/data/types"
import { duration, exact } from "@/data/words"
import { Advice, PercentField, TimeField } from "./fields"
import { quietly, useLive, save } from "./live"
import { withLimit, type TriggerId } from "./plan"
import { Remark } from "./PlanSection"
import { saidOf } from "./Track"
import { TRIGGER_NAMES } from "./say"
import styles from "./Power.module.css"

/** The three triggers and what comes when none of them did, as exact fields. */
export function Triggers() {
  const { cfg, status } = useLive()
  const { recs, measured, ups } = status ?? {}
  const { runtime_left, on_battery, charge } = cfg.triggers
  const charged = recs ? Math.ceil(recs.charge_pct) : null
  const guess = ups?.runtime_secs && ups.charge_pct ? ups.runtime_secs / (ups.charge_pct / 100) : null
  const fromOutage =
    recs?.full_runtime_secs != null &&
    measured!.discharge.some((d) => Math.round(6000 / d.pct_per_min) === recs.full_runtime_secs) &&
    Math.round(guess ?? 0) !== recs.full_runtime_secs
  const basis = !recs
    ? null
    : [
        measured?.app_stop_secs != null
          ? `the apps took ${exact(measured.app_stop_secs)} to stop`
          : "the apps take 2 min to stop, which is a guess until the app stop test",
        measured?.hosts_off_secs != null
          ? `the machines took ${exact(measured.hosts_off_secs)} to power off`
          : "the machines take 90 s to power off, which is a guess until the first shutdown",
        ...(recs.full_runtime_secs !== null
          ? [
              `a full battery lasts ${duration(recs.full_runtime_secs)}, ${fromOutage ? "as in an earlier power failure" : "by the UPS’s estimate"}`,
            ]
          : []),
      ]
  return (
    <>
      <div className={styles.triggers}>
        <Trigger id="runtime_left">
          <TimeField
            path="power.triggers.runtime_left.secs"
            unit="min"
            label="Shut down below"
            bare
            min={60}
            max={3600}
            check={(secs) =>
              runtime_left.enabled && secs < cfg.failsafe.runtime_secs
                ? `At least ${exact(cfg.failsafe.runtime_secs)}, or low battery comes first.`
                : null
            }
            said={(t) => `Shuts down when less than ${t} is left`}
          />
          {recs && runtime_left.enabled && (
            <Advice
              text={`Recommended: ${exact(recs.runtime_left_secs)} or more`}
              same={
                runtime_left.secs >= recs.runtime_left_secs ||
                recs.runtime_left_secs < cfg.failsafe.runtime_secs
              }
              set={{ "power.triggers.runtime_left.secs": recs.runtime_left_secs }}
              said={`Shuts down when less than ${exact(recs.runtime_left_secs)} is left`}
            />
          )}
        </Trigger>
        <Trigger id="on_battery">
          <TimeField
            path="power.triggers.on_battery.secs"
            unit="min"
            label="Shut down after"
            bare
            min={30}
            max={7200}
            said={(t) => `Shuts down after ${t} on battery`}
          />
          {recs && on_battery.enabled && (
            <Advice
              text={`Recommended: ${exact(recs.on_battery_secs)} or less`}
              same={on_battery.secs <= recs.on_battery_secs}
              set={{ "power.triggers.on_battery.secs": recs.on_battery_secs }}
              said={`Shuts down after ${exact(recs.on_battery_secs)} on battery`}
            />
          )}
        </Trigger>
        <Trigger id="charge">
          <PercentField
            path="power.triggers.charge.pct"
            label="Shut down below"
            bare
            min={5}
            max={95}
            said={(pct) => `Shuts down below ${pct}%`}
          />
          {charged !== null && charge.enabled && (
            <Advice
              text={`Recommended: ${charged}% or more`}
              same={charge.pct >= charged}
              set={{ "power.triggers.charge.pct": charged }}
              said={`Shuts down below ${charged}%`}
            />
          )}
        </Trigger>
        <Failsafe />
      </div>
      {basis && ups && <p className={styles.quiet}>The recommendations count on this: {basis.join("; ")}.</p>}
    </>
  )
}

function Trigger({ id, children }: { id: TriggerId; children: ReactNode }) {
  const { cfg } = useLive()
  const path = `power.triggers.${id}.enabled` as SettingPath
  const { enabled } = cfg.triggers[id]
  const toggle = (on: boolean) => {
    const set: Record<string, unknown> = { [path]: on }
    let next: PowerCfg = cfg
    // the Pi does not take a trigger below the failsafe
    if (on && id === "runtime_left" && cfg.triggers.runtime_left.secs < cfg.failsafe.runtime_secs) {
      set["power.triggers.runtime_left.secs"] = cfg.failsafe.runtime_secs
      next = withLimit(cfg, id, cfg.failsafe.runtime_secs)
    }
    quietly(save({ text: on ? saidOf(id, next) : `${TRIGGER_NAMES[id]} no longer shuts down`, set }))
  }
  return (
    <div className={styles.trigger} data-off={!enabled || undefined}>
      <Anchor path={path}>
        <SwitchRow
          label={TRIGGER_NAMES[id]}
          hint={SETTINGS[path].description}
          checked={enabled}
          onChange={toggle}
        />
      </Anchor>
      {children}
    </div>
  )
}

/** NUT's own low battery: it works without RackScreen, in every mode. */
function Failsafe() {
  const { cfg, status } = useLive()
  const { recs, setup, warnings = [] } = status ?? {}
  const { triggers, failsafe } = cfg
  const short = warnings.find((w) => w.kind === "failsafe_short")
  const long = warnings.find((w) => w.kind === "final_wait_long")
  const applied = setup?.nut_applied
  const differs =
    applied &&
    (applied.failsafe_charge_pct !== failsafe.charge_pct ||
      applied.failsafe_runtime_secs !== failsafe.runtime_secs)
  return (
    <div className={styles.trigger}>
      <div>
        <h3>Low battery</h3>
        <p className={styles.quiet}>
          NUT powers every machine off here, whatever is set above and even if this Pi stopped working. The
          apps are not stopped first.
        </p>
      </div>
      <div className={styles.pair}>
        <TimeField
          path="power.failsafe.runtime_secs"
          unit="min"
          min={60}
          max={900}
          label="Below"
          bare
          check={(secs) =>
            triggers.runtime_left.enabled && secs > triggers.runtime_left.secs
              ? `At most ${exact(triggers.runtime_left.secs)}, the trigger on runtime left.`
              : null
          }
          said={(t) => `Low battery is below ${t}`}
        />
        <PercentField
          path="power.failsafe.charge_pct"
          min={5}
          max={50}
          label="Or below"
          bare
          said={(pct) => `Low battery is below ${pct}%`}
        />
      </div>
      {recs && (
        <Advice
          text={`Recommended: ${exact(recs.failsafe_runtime_secs)} or more`}
          same={failsafe.runtime_secs >= recs.failsafe_runtime_secs}
          set={{
            "power.failsafe.runtime_secs": recs.failsafe_runtime_secs,
            ...(triggers.runtime_left.enabled && triggers.runtime_left.secs < recs.failsafe_runtime_secs
              ? { "power.triggers.runtime_left.secs": recs.failsafe_runtime_secs }
              : {}),
          }}
          said={`Low battery is below ${exact(recs.failsafe_runtime_secs)}`}
        />
      )}
      {short && (
        <Remark tone="bad">
          Powering off needs {exact(short.needs_secs)}, and low battery only leaves{" "}
          {exact(short.failsafe_secs)}.
        </Remark>
      )}
      {long && (
        <Remark>
          Waiting for the machines can take {exact(long.wait_secs)}, and low battery only leaves{" "}
          {exact(long.failsafe_secs)}. This Pi then stops waiting sooner.{" "}
          <Link to="#power-final-wait-secs">Change it</Link>
        </Remark>
      )}
      {differs && (
        <Remark>
          NUT still uses {exact(applied.failsafe_runtime_secs)} and {applied.failsafe_charge_pct}%.{" "}
          <Link to="#setup-nut">Apply the change</Link>
        </Remark>
      )}
    </div>
  )
}
