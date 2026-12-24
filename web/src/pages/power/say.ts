// The words of the Power page: what happens, when, and how sure that is.

import type { PowerCfg, PowerStatus, PowerTrigger, UpsReading } from "@/data/types"
import { count, duration, exact, list } from "@/data/words"
import { isRun, type Course, type Plan, type Step, type TriggerId } from "./plan"

/** Never "about 0 s", and in minutes from one minute on. */
export const about = (secs: number) =>
  secs < 5 ? "a few seconds" : `about ${secs >= 60 && secs < 90 ? "1 min" : duration(secs)}`
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const TRIGGER_NAMES: Record<TriggerId, string> = {
  runtime_left: "Runtime left",
  on_battery: "Time on battery",
  charge: "Battery charge",
}
/** The setting of a trigger in a few characters. */
export function limitText(id: TriggerId, cfg: PowerCfg): string {
  const { runtime_left, on_battery, charge } = cfg.triggers
  if (id === "charge") return `${charge.pct}%`
  return exact(id === "runtime_left" ? runtime_left.secs : on_battery.secs)
}
/** What makes the shutdown start, after "Shuts down". */
export function whenText(by: PowerTrigger | "failsafe", cfg: PowerCfg): string {
  switch (by) {
    case "runtime_left":
      return `when the battery lasts less than ${limitText(by, cfg)}`
    case "on_battery":
      return `after ${limitText(by, cfg)} on battery`
    case "charge":
      return `when the battery is below ${limitText(by, cfg)}`
    case "manual":
      return "when you start it"
    case "failsafe":
      return "when the battery is almost empty"
  }
}

// --------------------------------------------------------------- the state

export interface Now {
  title: string
  text: string
}

const lasts = (ups: UpsReading) =>
  ups.runtime_secs === null
    ? "The UPS does not say how long the battery lasts."
    : `The battery lasts about ${duration(ups.runtime_secs)} at this load.`

/** The rack and its power right now, in one line and one more. */
export function nowOf(status: PowerStatus | null, course: Course, cfg: PowerCfg): Now {
  if (!status?.ups)
    return {
      title: "The UPS does not answer",
      text: "How the battery is doing is not known, and RackScreen cannot see a power cut.",
    }
  const { ups } = status
  const { phase, kind, out } = course
  const real = kind === "real"
  const where = out ? "The power is out." : "The power is on."
  if (phase === "apps" || phase === "volumes") {
    if (kind === "dry")
      return {
        title: "Dry run",
        text: `${where} RackScreen writes down each step of the shutdown and stops nothing.`,
      }
    const title = phase === "apps" ? "The apps are stopping" : "Waiting for the volumes to be free"
    if (kind === "app_stop_test")
      return {
        title,
        text: "This is a test. No machine powers off, and the apps come back after it.",
      }
    return {
      title: "Shutting down",
      text: `${where} ${title}. After that the machines power off.`,
    }
  }
  if (phase === "signal" && real) {
    if (status.fsd_error !== null)
      return {
        title: "The machines did not get the signal",
        text: "The apps have stopped. RackScreen sends the signal to power off again every 30 s while the power is out.",
      }
    const up = status.hosts.filter((h) => h.connected).length
    return {
      title: "The machines are powering off",
      text: !status.nut_ok
        ? "This Pi powers off last, and then this page stops."
        : up > 0
          ? `${up === 1 ? "1 is" : `${up} are`} still on. This Pi powers off last, and then this page stops.`
          : "No machine is connected any more. This Pi powers off next, and then this page stops.",
    }
  }
  if (phase === "restoring")
    return {
      title: "The apps are coming back",
      text: out
        ? "The power is still out."
        : `The power is on. The apps start when every machine is back, or after ${exact(cfg.restore.timeout_secs)} at the latest.`,
    }
  if (phase === "failed")
    return waits(status)
      ? {
          title: "The apps wait for you",
          text: "They were stopped for the shutdown. Bringing them back by themselves is off.",
        }
      : {
          title: "The apps did not come back",
          text: `${upper(errorOf(status)).replace(/\.?$/, ".")}${cfg.restore.auto && status.restore_pending ? " RackScreen tries again every 5 min." : ""}`,
        }
  if (phase === "back") return { title: "The power is back", text: lasts(ups) }
  if (out) {
    const over = phase === "signal"
    return {
      title: "The power is out",
      text: over ? `The dry run is over and nothing was stopped. ${lasts(ups)}` : lasts(ups),
    }
  }
  return { title: "The power is on", text: `Without it, ${lasts(ups).replace(/^T/, "t")}` }
}

export const errorOf = (status: PowerStatus): string =>
  status.state.state === "restore_failed" ? status.state.error : ""
/** Not a failure: the apps are only brought back by hand. */
export const waits = (status: PowerStatus): boolean => errorOf(status).startsWith("waiting for Restore")

/** What comes next in an outage: the text and when, both as short as they can be. */
export function nextOf(
  status: PowerStatus | null,
  course: Course,
  plan: Plan
): { text: string; secs: number | null } | null {
  if (!status || !course.out || isRun(course.phase)) return null
  const next = status.view?.next
  if (status.mode !== "off" && course.phase === "battery" && next)
    return { text: status.mode === "armed" ? "Shuts down in" : "Dry run in", secs: next[1] }
  if (plan.failsafe === null || course.now === null) return null
  return { text: "Low battery in", secs: Math.max(0, plan.failsafe - course.now) }
}

// ---------------------------------------------------------------- the plan

const noLow = (status: PowerStatus | null): string =>
  status?.ups && !status.setup.nut_applied
    ? "Nothing powers the machines off before the battery is empty, because low battery is not set up yet."
    : "The machines run until low battery powers them off."

/** What happens when the power fails, in one or two sentences. */
export function planText(plan: Plan, cfg: PowerCfg, status: PowerStatus | null): string {
  const { start, empty, failsafe, off, needs, have, alone, triggers } = plan
  const { mode } = cfg
  const low =
    failsafe === null
      ? noLow(status)
      : `The machines run until low battery powers them off, after ${about(failsafe)}. The apps are not stopped first.`
  if (alone) return `RackScreen does nothing. ${low}`
  if (triggers.length === 0) return `Nothing starts the shutdown, because every trigger is off. ${low}`
  if (!start) return low
  if (start.by === "failsafe")
    return `Low battery comes first, after ${about(start.at ?? 0)}: the machines power off without stopping the apps. Let a trigger start the shutdown sooner.`
  const when = upper(whenText(start.by, cfg))
  const moment = start.at !== null && start.by !== "on_battery" ? `, ${about(start.at)} in` : ""
  if (mode === "dry")
    return `${when}${moment}, RackScreen writes down what it would do and stops nothing. ${low}`
  const begun = plan.steps.find((s) => s.id !== "wait")?.from
  const rest = off !== null && begun !== undefined ? off - begun : null
  const sure = plan.steps.every((s) => s.id === "wait" || s.id === "end" || s.basis === "measured")
  const takes = rest === null ? "" : ` That takes ${sure ? "about" : "at most"} ${duration(rest)}.`
  if (plan.fits === false)
    return `${when}${moment}, the apps stop and the machines power off. The battery then lasts ${duration(have!)}, and a shutdown needs about ${duration(needs)}.`
  const battery =
    empty === null || have === null
      ? " How long the battery lasts is not known."
      : ` The UPS says that its battery lasts about ${duration(empty)}.`
  return `${when}${moment}, the apps stop and the machines power off.${takes}${battery}`
}

/** The same while it happens: what is done, and how much longer it takes. */
export function liveText(plan: Plan, cfg: PowerCfg, status: PowerStatus | null, course: Course): string {
  const { kind, by, out, now } = course
  const left = status?.ups?.runtime_secs
  const battery = !out
    ? ""
    : left == null
      ? " How long the battery lasts is not known."
      : ` The UPS says that its battery lasts ${about(left)} more.`
  if (kind === "app_stop_test")
    return "The apps stop and come back. No machine powers off, and the time it takes makes this plan exact."
  if (kind === "dry" && by === "manual")
    return `RackScreen writes down every step and stops nothing.${battery}`
  if (kind === "real") {
    const started = `It started ${by === "manual" ? "by hand" : whenText(by!, cfg)}.`
    if (plan.off === null || now === null || plan.off <= now || status?.fsd_error) return started + battery
    return `${started} Everything is off in ${about(plan.off - now)}, if each step takes as long as drawn here.${battery}`
  }
  if (!out) return planText(plan, cfg, status)
  if (kind === "dry") {
    const low =
      plan.failsafe === null || now === null
        ? noLow(status)
        : `The machines run until low battery powers them off, in ${about(plan.failsafe - now)}.`
    return `Nothing is stopped: this is a dry run. ${low} The apps are not stopped first.`
  }
  if (cfg.mode !== "armed" || !plan.start || plan.start.by === "failsafe") return planText(plan, cfg, status)
  return `${upper(whenText(plan.start.by, cfg))}, the apps stop and the machines power off.${battery}`
}

export interface Card {
  id: Step["id"] | "back"
  title: string
  /** When, from the moment the power went. */
  when: string | null
  length: string | null
  text: string
}

function lengthOf(step: Step): string {
  const secs = step.to - step.from
  switch (step.basis) {
    case "took":
      return `Took ${exact(secs)}`
    case "measured":
      return `${exact(secs)}, measured`
    case "limit":
      return `At most ${exact(secs)}`
    case "estimate":
      return `About ${duration(secs)}, estimated`
    case "set":
      return `${exact(secs)}, as set`
    case null:
      return "How long is not known"
  }
}

const TITLES: Record<Step["id"], string> = {
  wait: "Running on battery",
  apps: "The apps stop",
  volumes: "The volumes are freed",
  stop: "The apps stop",
  machines: "The machines power off",
  end: "This Pi and the UPS",
  return: "The apps come back",
}

/** Each step of the plan, for people. */
export function cardsOf(plan: Plan, cfg: PowerCfg, status: PowerStatus | null): Card[] {
  const apps = status?.plan?.flat().length
  const names = status?.hosts.map((h) => h.name) ?? []
  const groups = status?.plan?.filter((g) => g.length).length ?? 0
  const what = apps ? count(apps, "app") : "The apps"
  const byLow = plan.start?.by === "failsafe"
  const texts: Record<Step["id"], string> = {
    wait: `Nothing stops yet. The screens show the outage after ${exact(cfg.takeover_delay_secs)}.`,
    apps: `${what} ${apps === 1 ? "stops" : "stop"}${groups > 1 ? `, in ${groups} groups one after the other` : ""}. How long that takes is not measured yet: the app stop test does.`,
    volumes: "The shutdown goes on when no machine uses a volume any more.",
    stop: plan.overtaken
      ? `${what} ${apps === 1 ? "stops" : "stop"}, but low battery ${status?.measured.app_stop_secs == null ? "can come" : "comes"} before they are done.`
      : `${what} ${apps === 1 ? "stops" : "stop"}, and their volumes are freed.`,
    machines: `The signal to power off goes to ${names.length > 2 ? `all ${names.length} machines` : names.length ? list(names) : "every machine on the UPS"}.${byLow ? " The apps are not stopped first." : ""}${plan.squeezed ? " The Pi stops waiting for them when the battery is almost empty." : ""}`,
    end: `This Pi powers off, and ${exact(status?.ups?.offdelay_secs ?? cfg.ups_offdelay_secs)} later the UPS switches its output off.`,
    return: "RackScreen starts them again as soon as every machine is ready.",
  }
  const cards: Card[] = plan.steps.map((s) => ({
    id: s.id,
    title: TITLES[s.id],
    when: plan.relative || s.from === 0 ? null : upper(`${about(s.from)} in`),
    length: lengthOf(s),
    text: texts[s.id],
  }))
  if (plan.steps.length && !plan.steps.some((s) => s.id === "return"))
    cards.push({
      id: "back",
      title: "When the power returns",
      when: null,
      length: null,
      text: `The UPS switches its output on, and the machines that are set to start with the power do so. ${
        cfg.restore.auto
          ? `The apps start when all of them are ready, or after ${exact(cfg.restore.timeout_secs)} at the latest.`
          : "The apps stay stopped until you bring them back on this page."
      }`,
    })
  return cards
}

// ------------------------------------------------------------ the machines

export type Machine = "on" | "off" | "unknown" | "alone"
/** The machines have the signal to power off, and nothing calls it back. */
export const signalled = (status: PowerStatus | null, course: Course): boolean =>
  course.phase === "signal" && course.kind === "real" && !status?.fsd_error

/** What a machine does. `signal`: it was told to power off. `seen`: it was connected before it signed off. */
export function machineOf(
  connected: boolean,
  seen: boolean,
  signal: boolean,
  heard: boolean
): [Machine, string] {
  if (!heard) return ["unknown", "Not known"]
  if (connected) return ["on", signal ? "Powering off" : "Ready to power off"]
  // it signed off, or it never listened: who comes in late cannot tell
  if (signal) return seen ? ["off", "Signed off"] : ["unknown", "Not connected"]
  return ["alone", "Not connected"]
}
