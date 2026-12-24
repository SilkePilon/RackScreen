// When a change is asked about first: while the power is out it does something
// now, not the next time.

import type { Question } from "@/components/Ask"
import { same } from "@/data/path"
import type { PowerCfg, PowerMode, PowerStatus } from "@/data/types"
import { count, list } from "@/data/words"
import { holds, isRun, planOf, type Course } from "./plan"
import { about, whenText } from "./say"

/** What setting the mode does to an outage or a run that is going on. */
export function askMode(
  to: PowerMode,
  cfg: PowerCfg,
  status: PowerStatus | null,
  course: Course
): Question | null {
  const from = cfg.mode
  const { phase, kind, by, out } = course
  const running = phase === "apps" || phase === "volumes"
  if (from === to || !status || (!out && !running && phase !== "signal")) return null
  const next: PowerCfg = { ...cfg, mode: to }
  const go = { off: "Turn off", dry: "Set to dry run", armed: "Arm the shutdown" }[to]

  if (to === "armed") {
    const title = "Arm the shutdown now?"
    if (!out)
      return {
        title,
        text: "The run that is going on stays what it is. Arming counts for the next outage.",
        go,
      }
    if (kind === "dry" && by !== "manual")
      return {
        title,
        text: "The power is out, but the dry run already had its turn: no shutdown starts in this outage any more. Low battery still powers the machines off. Press Shut down now after the dry run is over, or arm it for the next outage.",
        go,
      }
    const at = holds(next, status, course.now)
    if (at)
      return {
        title,
        text: `The power is out, and a trigger already holds: the rack shuts down ${whenText(at, cfg)}. The shutdown starts at once.`,
        go: "Arm and shut down",
        danger: true,
      }
    if (course.now === null && next.triggers.on_battery.enabled)
      return { title, text: `The power is out. ${UNSURE}`, go: "Arm it anyway", danger: true }
    return { title, text: `The power is out. ${startText(next, status, course)}`, go }
  }

  const low = "Low battery still powers the machines off, without stopping the apps first."
  if (from === "armed") {
    const title = to === "off" ? "Turn the shutdown off now?" : "Set it to dry run now?"
    if (phase === "signal" && kind === "real")
      return { title, text: "The machines are powering off already. This does not stop them.", go }
    if (running && kind === "real" && by === "manual")
      return {
        title,
        text: "The shutdown that is going on was started by hand, so it goes on. Press Cancel to stop it.",
        go,
      }
    if (running && kind === "real")
      return {
        title,
        text: `This stops the shutdown that is going on, and the apps come back. The power is still out. ${low}`,
        go: "Stop the shutdown",
        danger: true,
      }
    if (!out) return null
    return {
      title,
      text: `The power is out, and the rack no longer shuts itself down. ${low}`,
      go,
      danger: true,
    }
  }
  if (!out) return null
  return to === "off"
    ? { title: "Turn the shutdown off now?", text: `The power is out. ${low}`, go }
    : {
        title: "Set it to dry run now?",
        text: `The power is out. RackScreen only writes down what it would do. ${low}`,
        go,
      }
}

function startText(cfg: PowerCfg, status: PowerStatus, course: Course): string {
  // what the triggers say, whatever runs at this moment
  const { start } = planOf(cfg, status, { ...course, phase: "battery" })
  if (!start) return "No trigger starts the shutdown."
  if (start.by === "failsafe") return "Low battery comes before any trigger, and powers the machines off."
  if (start.at === null || course.now === null) return `It shuts down ${whenText(start.by, cfg)}.`
  return `The shutdown starts in ${about(Math.max(0, start.at - course.now))}.`
}

const UNSURE = "It is not known how long the power has been out, so this can shut the rack down at once."

/** Something of the shutdown changes while the power is out or a run is going on. `next` is the config with the change. */
export function askChange(
  next: PowerCfg,
  cfg: PowerCfg,
  status: PowerStatus | null,
  course: Course
): Question | null {
  if (!status) return null
  const { phase, kind, by, out } = course
  const busy = isRun(phase)
  if (!out && !busy) return null
  const title = out ? "Change this during the outage?" : "Change this during the run?"
  const go = "Change it"
  const armed = cfg.mode === "armed"
  const other = (key: keyof PowerCfg) => JSON.stringify(next[key]) !== JSON.stringify(cfg[key])

  // first of all: does it start something at once? A test or a dry run by hand gives way to that
  const open = !busy || (phase !== "signal" && by === "manual" && kind !== "real")
  if (out && open && cfg.mode !== "off") {
    const at = holds(next, status, course.now)
    if (at)
      return armed
        ? {
            title,
            text: "The power is out, and with this a trigger already holds: the rack shuts down at once.",
            go: "Change and shut down",
            danger: true,
          }
        : { title, text: "With this a trigger already holds: the dry run starts at once.", go }
    if (armed && course.now === null && next.triggers.on_battery.enabled && other("triggers"))
      return { title, text: `The power is out. ${UNSURE}`, go: "Change it anyway", danger: true }
  }

  if (busy) {
    const real = kind === "real"
    const run = real ? "The shutdown" : "The run"
    if (phase === "signal")
      return {
        title,
        text:
          real && status.fsd_error === null
            ? "The machines have the signal already. This does not change what they do now."
            : `${run} is going on. Steps that still have to start use this.`,
        go,
      }
    const wait = phase === "apps" ? "app_stop_timeout_secs" : "volume_detach_timeout_secs"
    if (next[wait] < cfg[wait])
      return {
        title,
        text: `${run} that is going on uses this at once. If the ${phase === "apps" ? "apps" : "volumes"} have had that long already, ${real ? "the machines power off right away" : "it goes to its next step right away"}.`,
        go: "Change it now",
        danger: real,
      }
    return {
      title,
      text: `${run} is going on. Steps that still have to start use this; what is done stays done.`,
      go,
    }
  }

  const parts = ["The power is out."]
  if (cfg.mode !== "off" && (other("triggers") || other("takeover_delay_secs")))
    parts.push(
      armed
        ? `With this: ${startText(next, status, course).replace(/^\w/, (c) => c.toLowerCase())}`
        : "The dry run starts at another moment then."
    )
  if (other("failsafe"))
    parts.push("Low battery stays as it is until you apply the change to the UPS under Setup.")
  if (parts.length === 1) parts.push("The change counts from now on.")
  return { title, text: parts.join(" "), go }
}

/**
 * A whole config file takes the place of the stored one, and has other settings
 * of the shutdown in it. The page Power does not arm what is not set up, and
 * the file has to say that too.
 */
export function askFile(
  next: PowerCfg,
  cfg: PowerCfg,
  status: PowerStatus | null,
  course: Course
): Question | null {
  if (same(next, cfg)) return null
  const arms = next.mode === "armed" && cfg.mode !== "armed"
  if (!status)
    return next.mode === "armed"
      ? {
          title: arms ? "Arm the shutdown with this file?" : "Change the shutdown with this file?",
          text: "RackScreen does not know how the UPS is doing. If the power is out, this can shut the rack down at once.",
          go: "Save it anyway",
          danger: true,
        }
      : null
  if (next.mode !== cfg.mode) {
    // the mode as it was, with every other setting as it will be
    const asked = askMode(next.mode, { ...next, mode: cfg.mode }, status, course)
    const missing = arms ? lacking(status) : []
    if (asked && !missing.length) return asked
    const bare = `Still to set up: ${list(missing)}. Until then a machine could lose its power without shutting down.`
    if (asked) return { ...asked, text: `${asked.text} ${bare}`, danger: true }
    if (missing.length)
      return {
        title: "The shutdown is not ready to be armed",
        text: bare,
        go: "Arm it anyway",
        danger: true,
      }
  }
  return askChange(next, cfg, status, course)
}

/**
 * What Cancel has to say. `again`: the shutdown can start again by itself, so
 * disarming is offered with it; `now`: it does so at once.
 */
export function cancelOf(
  cfg: PowerCfg,
  status: PowerStatus,
  course: Course
): { again: boolean; now: boolean } | null {
  const { phase, kind, out, by } = course
  if (phase !== "apps" && phase !== "volumes") return null
  const next = status.view?.next
  const some = Object.values(cfg.triggers).some((t) => t.enabled)
  // not known counts as yes: better to leave armed than to shut down after a cancel
  const now = next ? next[1] === 0 : some
  // stopping the apps can raise the runtime, so a trigger that lets go comes back after a cancel
  const again = kind === "real" && cfg.mode === "armed" && out && (now || (some && by !== "manual"))
  return { again, now: again && now }
}

/** What is left to set up before the shutdown can be armed. */
export function lacking(status: PowerStatus | null): string[] {
  if (!status) return []
  const { setup, hosts } = status
  // nobody is connected to a NUT that does not answer
  const missing = status.nut_ok ? hosts.filter((h) => !h.connected).length : 0
  const account = setup.service_account
  return [
    ...(!status.nut_ok ? ["an answer from the UPS"] : []),
    ...(!setup.nut_setup || !setup.shutdowncmd ? ["NUT on this Pi"] : []),
    ...(setup.nut_setup && setup.nut_drift.length ? ["changed settings to apply to NUT"] : []),
    ...(hosts.length === 0 ? ["the machines on the UPS"] : []),
    ...(missing ? [`${count(missing, "machine")} without a connection to NUT`] : []),
    ...(!account || account.some(([, ok]) => !ok) ? ["access to the cluster"] : []),
  ]
}
