// The log of the Pi for people. A line that is not known here is shown as it is.

import type { PowerLogEntry } from "@/data/types"
import { count, exact } from "@/data/words"
import { startedBy } from "./course"

export type Tone = "bad" | "good" | "plain"
export interface Line {
  unix: number
  text: string
  tone: Tone
  /** What the steps in between wrote down, oldest first. */
  steps: string[]
}

const RUNS = {
  real: "Shutdown started",
  dry: "Dry run started",
  app_stop_test: "App stop test started",
}
const WHY = {
  runtime_left: "the runtime left was below its limit",
  on_battery: "the time on battery was up",
  charge: "the charge was below its limit",
  manual: "by hand",
}

type Rule = [RegExp, (m: RegExpExecArray) => string, Tone?]
const RULES: Rule[] = [
  [/^on battery$/, () => "The power went out", "bad"],
  [/^mains back$/, () => "The power came back", "good"],
  [
    /^apps stopped in (\d+) s$/,
    (m) => `The apps stopped and their volumes were free after ${exact(Number(m[1]))}`,
  ],
  [
    /^all (\d+) hosts dark after (\d+) s$/,
    (m) => `All ${m[1]} machines were off after ${exact(Number(m[2]))}`,
  ],
  [/^(\S+) %\/min at (\S+) W$/, (m) => `The battery lost ${m[1]}% a minute at ${m[2]}\u00a0W`],
  [/^sending FSD$/, () => "The machines got the signal to power off", "bad"],
  [/^sending FSD again$/, () => "The signal to power off was sent again", "bad"],
  [/^FSD set on upsd$/, () => "NUT passed the signal on"],
  [
    /^FSD failed \((.+)\); sending it again in \d+ s$/,
    (m) => `The signal to power off failed: ${m[1]}`,
    "bad",
  ],
  [/^dry run: would send FSD now$/, () => "The dry run is over: here the machines would power off"],
  [/^cancelled from the web UI$/, () => "Cancelled on this page"],
  [/^cancelled: mains back before FSD$/, () => "Cancelled, because the power came back in time", "good"],
  [
    /^cancelled: power\.mode is no longer armed; restoring$/,
    () => "Cancelled, because the shutdown was no longer armed",
  ],
  [
    /^stopping apps timed out; going on$/,
    () => "Some apps did not stop in time. The shutdown went on",
    "bad",
  ],
  [
    /^volumes still attached; going on$/,
    () => "Some volumes were not free in time. The shutdown went on",
    "bad",
  ],
  [/^restore pending from before the shutdown$/, () => "The rack is on again. The apps have to come back"],
  [/^restore done$/, () => "The apps are back", "good"],
  [/^restore failed earlier; trying again$/, () => "Trying again to bring the apps back"],
  [
    /^step failed: waiting for Restore on the Power page/,
    () => "The apps wait for someone to bring them back",
  ],
  [/^step failed: (.+)$/, (m) => `A step failed: ${m[1]}`, "bad"],
  [/^app stop test stopped by an outage; restoring$/, () => "The power went out, so the app stop test ended"],
]

export function lineOf({ text }: Pick<PowerLogEntry, "text">): Pick<Line, "text" | "tone"> {
  const run = startedBy(text)
  if (run) return { text: `${RUNS[run.kind]}, ${WHY[run.by]}`, tone: run.kind === "real" ? "bad" : "plain" }
  for (const [pattern, say, tone = "plain"] of RULES) {
    const m = pattern.exec(text)
    if (m) return { text: say(m), tone }
  }
  return { text, tone: "plain" }
}

/** Newest first, as they come, with the lines of the steps under the one that they led to. */
export function linesOf(log: PowerLogEntry[]): Line[] {
  const out: Line[] = []
  for (const e of log) {
    const last = out.at(-1)
    if (e.kind !== "step") out.push({ unix: e.unix, ...lineOf(e), steps: [] })
    else if (last?.steps.length) last.steps.unshift(e.text)
    else out.push({ unix: e.unix, text: "", tone: "plain", steps: [e.text] })
  }
  return out.map((l) => (l.text ? l : { ...l, text: `Wrote down ${count(l.steps.length, "step")}` }))
}
