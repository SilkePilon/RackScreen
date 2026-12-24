// When a change is asked about first: while the power is out it does something
// now, not the next time.

import type { PowerCfg, PowerMode, PowerStatus } from "@/data/types"
import { count } from "@/data/words"
import { holds, planOf, type Course } from "./plan"
import { about, whenText } from "./say"

export interface Question {
  title: string
  text: string
  /** The button that goes on. */
  go: string
  danger?: boolean
}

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

/** Another trigger, limit or wait, while the power is out. `next` is the config with the change. */
export function askChange(
  next: PowerCfg,
  cfg: PowerCfg,
  status: PowerStatus | null,
  course: Course
): Question | null {
  if (!status || !course.out) return null
  const title = "Change this during the outage?"
  const go = "Change it"
  const same = JSON.stringify(next.triggers) === JSON.stringify(cfg.triggers)
  const { phase, kind } = course
  if (kind !== null && (phase === "apps" || phase === "volumes" || phase === "signal"))
    return { title, text: "The power is out and a run is going on. It counts from the next time on.", go }
  if (JSON.stringify(next.failsafe) !== JSON.stringify(cfg.failsafe))
    return {
      title,
      text: "The power is out. Low battery stays as it is until you apply the change to the UPS under Setup.",
      go,
    }
  if (same || cfg.mode === "off")
    return { title, text: "The power is out. The change counts from now on.", go }
  const armed = cfg.mode === "armed"
  const at = holds(next, status, course.now)
  if (at)
    return armed
      ? {
          title,
          text: "With this the trigger already holds: the rack shuts down at once.",
          go: "Change and shut down",
          danger: true,
        }
      : { title, text: "With this the trigger already holds: the dry run starts at once.", go }
  return {
    title,
    text: armed
      ? `The power is out. With this: ${startText(next, status, course).replace(/^\w/, (c) => c.toLowerCase())}`
      : "The power is out. The dry run starts at another moment then.",
    go,
  }
}

/** What Cancel has to say, and whether a plain cancel only lasts a moment. */
export function cancelOf(cfg: PowerCfg, status: PowerStatus, course: Course): { again: boolean } | null {
  const { phase, kind, out } = course
  if (phase !== "apps" && phase !== "volumes") return null
  const real = kind === "real" && cfg.mode === "armed" && out
  const next = status.view?.next
  // not known counts as yes: better to leave armed than to shut down after a cancel
  return { again: real && (next == null || next[1] === 0) }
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
