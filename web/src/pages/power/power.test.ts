import { describe, expect, it } from "vitest"

import type { PowerLogEntry } from "@/data/types"
import { exact } from "@/data/words"
import { askChange, askFile, askMode, cancelOf, lacking } from "./ask"
import { courseOf, withCountdown } from "./course"
import { lineOf, linesOf } from "./history"
import { limitAt, planOf, rowsOf, ticksOf, withLimit, type Course, type Plan } from "./plan"
import { CFG, MEASURED, statusOf, triggers, UPS } from "./power.fixture"
import { readApp, readTime } from "./read"
import { cardsOf, liveText, machineOf, nowOf, planText, signalled } from "./say"

const steps = (plan: Plan) => plan.steps.map((s) => [s.id, s.from, s.to, s.basis])
const NOW = 1_800_000_000
const line = (ago: number, kind: string, text: string): PowerLogEntry => ({ unix: NOW - ago, kind, text })

describe("the plan", () => {
  it("starts at the trigger that comes first, and says what is only a limit", () => {
    const plan = planOf(CFG, statusOf())
    expect(plan.start).toEqual({ by: "on_battery", at: 600 })
    expect(plan.triggers).toEqual([
      { id: "runtime_left", at: 990 },
      { id: "on_battery", at: 600 },
    ])
    expect(steps(plan)).toEqual([
      ["wait", 0, 600, "set"],
      ["apps", 600, 780, "limit"],
      ["volumes", 780, 900, "limit"],
      ["machines", 900, 1100, "limit"],
      ["end", 1100, 1150, "estimate"],
    ])
    expect(plan).toMatchObject({ empty: 1470, failsafe: 1170, fits: true, overtaken: false, have: 870 })
    expect(planText(plan, CFG, statusOf())).toBe(
      "After 10 min on battery, the apps stop and the machines power off. That takes at most 9 min. The UPS says that its battery lasts about 25 min."
    )
  })

  it("draws the apps and their volumes as the one length that was measured", () => {
    const plan = planOf(CFG, statusOf({ measured: MEASURED }))
    expect(steps(plan)).toEqual([
      ["wait", 0, 600, "set"],
      ["stop", 600, 674, "measured"],
      ["machines", 674, 756, "measured"],
      ["end", 756, 806, "estimate"],
    ])
    expect(planText(plan, CFG, statusOf())).toContain("That takes about 3 min.")
    expect(cardsOf(plan, CFG, statusOf()).map((c) => c.length)).toEqual([
      "10 min, as set",
      "1 min 14 s, measured",
      "1 min 22 s, measured",
      "About 50 s, estimated",
      null,
    ])
  })

  it("does not name a time when the UPS does not say how long the battery lasts", () => {
    const status = statusOf({}, { runtime_secs: null, charge_pct: null })
    const only = { ...CFG, triggers: triggers({ runtime: 480 }) }
    const plan = planOf(only, status)
    expect(plan).toMatchObject({ relative: true, empty: null, failsafe: null, have: null, fits: null })
    expect(plan.start).toEqual({ by: "runtime_left", at: null })
    expect(plan.steps[0]).toMatchObject({ id: "wait", basis: null })
    expect(cardsOf(plan, only, status)[0].length).toBe("How long is not known")
    expect(cardsOf(plan, only, status).every((c) => c.when === null)).toBe(true)
    expect(planText(plan, only, status)).toBe(
      "When the battery lasts less than 8 min, the apps stop and the machines power off. That takes at most 9 min. How long the battery lasts is not known."
    )
  })

  it("knows the time on battery without a word from the UPS", () => {
    const plan = planOf(CFG, null)
    expect(plan.start).toEqual({ by: "on_battery", at: 600 })
    expect(plan).toMatchObject({ relative: false, empty: null, failsafe: null, fits: null })
  })

  it("works with one trigger, each of them", () => {
    const one = (on: Parameters<typeof triggers>[0]) =>
      planOf({ ...CFG, triggers: triggers(on) }, statusOf()).start
    expect(one({ battery: 300 })).toEqual({ by: "on_battery", at: 300 })
    expect(one({ runtime: 600 })).toEqual({ by: "runtime_left", at: 870 })
    expect(one({ charge: 60 })).toEqual({ by: "charge", at: expect.closeTo(588) })
  })

  it("leaves it to low battery without a trigger, and when low battery comes sooner", () => {
    const none = { ...CFG, triggers: triggers({}) }
    const plan = planOf(none, statusOf())
    expect(plan.start).toEqual({ by: "failsafe", at: 1170 })
    expect(plan.steps.map((s) => s.id)).toEqual(["wait", "machines", "end"])
    expect(planText(plan, none, statusOf())).toMatch(/^Nothing starts the shutdown.+after about 20 min/)

    const late = { ...CFG, triggers: triggers({ battery: 1300 }) }
    expect(planOf(late, statusOf()).start?.by).toBe("failsafe")
    expect(planText(planOf(late, statusOf()), late, statusOf())).toContain("Let a trigger start")
  })

  it("takes the low battery that NUT has, not the one that is typed in", () => {
    const typed = { ...CFG, failsafe: { charge_pct: 10, runtime_secs: 800 } }
    expect(planOf(typed, statusOf()).failsafe).toBe(1170)
    const bare = statusOf({ setup: { ...statusOf().setup, nut_applied: null } })
    expect(planOf(CFG, bare).failsafe).toBeNull()
  })

  it("does not wait for a machine longer than the battery allows", () => {
    // nobody measured how long the machines take, and the longest wait does not fit
    const cfg = { ...CFG, triggers: triggers({ runtime: 420 }), final_wait_secs: 600 }
    const status = statusOf({ measured: { ...MEASURED, hosts_off_secs: null } })
    const plan = planOf(cfg, status)
    const machines = plan.steps.find((s) => s.id === "machines")!
    expect(machines).toMatchObject({ to: 1470 - 70, basis: "limit" })
    expect(plan).toMatchObject({ squeezed: true, fits: true, off: 1450 })
    expect(cardsOf(plan, cfg, status).find((c) => c.id === "machines")!.text).toContain(
      "stops waiting for them when the battery is almost empty"
    )
  })

  it("says so when a shutdown does not fit in the battery", () => {
    const cfg = { ...CFG, triggers: triggers({ runtime: 360 }) }
    const status = statusOf({
      measured: { app_stop_secs: 240, hosts_off_secs: 150, discharge: [] },
      recs: { ...statusOf().recs!, shutdown_needs_secs: 460 },
    })
    const plan = planOf(cfg, status)
    expect(plan).toMatchObject({ fits: false, overtaken: true, have: 360, needs: 460, failsafe: 1170 })
    expect(steps(plan)[1]).toEqual(["stop", 1110, 1170, "limit"])
    expect(planText(plan, cfg, status)).toContain(
      "The battery then lasts 6 min, and a shutdown needs about 8 min."
    )
  })

  it("does nothing of its own when it is off", () => {
    const off = { ...CFG, mode: "off" as const }
    const plan = planOf(off, statusOf())
    expect(plan.start?.by).toBe("failsafe")
    expect(plan.triggers).toHaveLength(2)
    expect(planText(plan, off, statusOf())).toMatch(/^RackScreen does nothing\. The machines run until/)
  })

  it("never lets a dry run sound like the real thing", () => {
    const dry = { ...CFG, mode: "dry" as const }
    const text = planText(planOf(dry, statusOf()), dry, statusOf())
    expect(text).toContain("writes down what it would do and stops nothing")
    expect(text).toContain("low battery powers them off, after about 20 min")
  })
})

describe("the line", () => {
  it("turns a moment into a setting, in whole steps and inside its limits", () => {
    const status = statusOf()
    expect(limitAt(CFG, status, "on_battery", 611)).toBe(600)
    expect(limitAt(CFG, status, "runtime_left", 990)).toBe(480)
    // not below the failsafe
    expect(limitAt(CFG, status, "runtime_left", 1400)).toBe(300)
    expect(limitAt(CFG, status, "charge", 735)).toBe(50)
    for (const [id, value] of [
      ["runtime_left", 600],
      ["on_battery", 420],
    ] as const) {
      const cfg = withLimit(CFG, id, value)
      const at = planOf(cfg, status).triggers.find((t) => t.id === id)!.at!
      expect(limitAt(cfg, status, id, at)).toBe(value)
    }
  })
  it("has round marks that fit", () => {
    expect(ticksOf(1470, 1200)).toEqual([0, 120, 240, 360, 480, 600, 720, 840, 960, 1080, 1200, 1320, 1440])
    expect(ticksOf(1470, 340)).toEqual([0, 600, 1200])
    expect(ticksOf(9000, 340)).toEqual([0, 3600, 7200])
  })
  it("puts labels that meet in different rows, inside the edges", () => {
    const placed = rowsOf(
      [
        { id: "a", at: 10, width: 100 },
        { id: "b", at: 60, width: 100 },
        { id: "c", at: 395, width: 100 },
      ],
      400
    )
    expect(placed).toEqual({ a: { x: 0, row: 0 }, b: { x: 10, row: 1 }, c: { x: 300, row: 0 } })
  })
})

describe("an outage", () => {
  const out = { on_battery: true, runtime_secs: 1200, charge_pct: 82 }
  const waiting = statusOf({ state: { state: "on_battery", since: 5 } }, out)
  const stopping = statusOf(
    { state: { state: "stopping_apps", kind: "real", trigger: "on_battery", started: 9 } },
    { ...out, runtime_secs: 860 }
  )
  const real = "shutdown started: OnBattery (Real)"

  it("counts from the last power cut that is still going on", () => {
    const log = [line(95, "outage_start", "on battery"), line(900, "outage_end", "mains back")]
    const course = courseOf(waiting, log, NOW)
    expect(course).toMatchObject({ phase: "battery", out: true, now: 95 })
    const plan = planOf(CFG, waiting, course)
    expect(plan.start).toEqual({ by: "on_battery", at: 600 })
    expect(plan.empty).toBe(1295)
  })
  it("does not make up how long it lasts when the history does not say", () => {
    const course = courseOf(waiting, [line(10, "outage_end", "mains back")], NOW)
    expect(course.now).toBeNull()
    expect(planOf(CFG, waiting, course).triggers.find((t) => t.id === "on_battery")!.at).toBeNull()
    const view = { next: ["on_battery", 450] } as never
    expect(withCountdown(course, { ...waiting, view }, 600).now).toBe(150)
  })
  it("finds its place when the page is opened halfway", () => {
    const log = [line(30, "trigger", real), line(630, "outage_start", "on battery")]
    const course = courseOf(stopping, log, NOW)
    expect(course).toMatchObject({ phase: "apps", now: 630, started: 600, signalled: null })
    const plan = planOf(CFG, stopping, course)
    expect(plan.steps[0]).toMatchObject({ id: "wait", to: 600, basis: "took" })
  })
  it("says how much longer it takes, and what a dry run is", () => {
    const course = courseOf(
      stopping,
      [line(30, "trigger", real), line(630, "outage_start", "on battery")],
      NOW
    )
    const status = { ...stopping, measured: MEASURED }
    expect(liveText(planOf(CFG, status, course), CFG, status, course)).toBe(
      "It started after 10 min on battery. Everything is off in about 3 min, if each step takes as long as drawn here. The UPS says that its battery lasts about 14 min more."
    )
    const dry: Course = { ...course, phase: "signal", kind: "dry", signalled: 610 }
    expect(liveText(planOf(CFG, status, dry), CFG, status, dry)).toMatch(
      /^Nothing is stopped: this is a dry run/
    )
    // without low battery nothing else powers them off either
    const bare = { ...status, setup: { ...status.setup, nut_applied: null } }
    expect(liveText(planOf(CFG, bare, dry), CFG, bare, dry)).toMatch(/because low battery is not set up yet/)
  })
  it("does not take an earlier run for this one", () => {
    const log = [
      line(630, "outage_start", "on battery"),
      line(80_000, "outage_end", "mains back"),
      line(80_010, "note", "cancelled: mains back before FSD"),
      line(80_100, "trigger", real),
    ]
    expect(courseOf(stopping, log, NOW)).toMatchObject({ now: 630, started: null })
  })
  it("stretches a step that takes longer than it was to take", () => {
    const status = { ...stopping, measured: MEASURED }
    const course: Course = {
      phase: "apps",
      kind: "real",
      out: true,
      now: 700,
      started: 600,
      signalled: null,
      by: "on_battery",
    }
    expect(planOf(CFG, status, course).steps[1]).toMatchObject({ id: "stop", to: 700 })
  })
  it("goes on after the signal, also when the power is back", () => {
    const status = statusOf({ state: { state: "fsd", kind: "real", trigger: "on_battery", at: 0 } })
    const log = [
      line(5, "outage_end", "mains back"),
      line(20, "fsd", "sending FSD"),
      line(80, "trigger", real),
      line(680, "outage_start", "on battery"),
    ]
    const course = courseOf(status, log, NOW)
    expect(course).toMatchObject({ phase: "signal", out: false, now: 680, started: 600, signalled: 660 })
    const plan = planOf(CFG, status, course)
    expect(plan.steps.map((s) => [s.id, s.from, s.basis])).toEqual([
      ["wait", 0, "took"],
      ["stop", 600, "took"],
      ["machines", 660, "limit"],
      ["end", 860, "estimate"],
    ])
    expect(nowOf(status, course, CFG)).toMatchObject({ title: "The machines are powering off" })
  })
  it("has a line of its own for a test on mains", () => {
    const status = statusOf({
      state: { state: "stopping_apps", kind: "app_stop_test", trigger: "manual", started: 0 },
    })
    const course = courseOf(status, [line(12, "trigger", "shutdown started: Manual (AppStopTest)")], NOW)
    expect(course).toMatchObject({ now: 12, started: 0, out: false })
    const plan = planOf(CFG, status, course)
    expect(plan.steps.map((s) => s.id)).toEqual(["apps", "volumes", "return"])
    expect(plan).toMatchObject({ triggers: [], empty: null, failsafe: null, off: null })
    expect(nowOf(status, course, CFG).text).toContain("This is a test")
  })
  it("does not call a wait for a person a failure", () => {
    const failed = (error: string) => {
      const status = statusOf({ state: { state: "restore_failed", error } })
      return nowOf(status, courseOf(status, [], NOW), CFG)
    }
    expect(failed("waiting for Restore on the Power page (restore.auto is off)")).toMatchObject({
      title: "The apps wait for you",
    })
    expect(failed("no cluster")).toMatchObject({ title: "The apps did not come back" })
  })
  it("tells who signed off from who was never there", () => {
    const signal = { phase: "signal", kind: "real" } as Course
    expect(signalled(statusOf(), signal)).toBe(true)
    expect(signalled(statusOf({ fsd_error: "upsd refused it" }), signal)).toBe(false)
    expect(machineOf(true, true, true, true)[1]).toBe("Powering off")
    expect(machineOf(true, true, false, true)[1]).toBe("Ready to power off")
    expect(machineOf(false, true, true, true)[1]).toBe("Signed off")
    expect(machineOf(false, false, true, true)[1]).toBe("Not connected")
    expect(machineOf(false, false, true, false)[1]).toBe("Not known")
  })

  const battery: Course = {
    phase: "battery",
    kind: null,
    out: true,
    now: 200,
    started: null,
    signalled: null,
    by: null,
  }
  const calm: Course = { ...battery, phase: "calm", out: false, now: null }
  const dry = { ...CFG, mode: "dry" as const }

  it("asks about a whole file what the page asks about its settings", () => {
    const soon = { ...CFG, triggers: triggers({ battery: 180 }) }
    expect(askFile(structuredClone(CFG), CFG, waiting, battery)).toBeNull()
    expect(askFile(soon, CFG, statusOf(), calm)).toBeNull()
    expect(askFile(soon, CFG, waiting, battery)).toEqual(askChange(soon, CFG, waiting, battery))
    // it arms, and its own trigger holds already where the stored one does not
    expect(askFile(soon, dry, waiting, battery)).toMatchObject({ go: "Arm and shut down", danger: true })
    expect(askFile({ ...soon, mode: "off" }, CFG, stopping, battery)!.text).toContain("The power is out")
  })
  it("does not let a file arm quietly what is not ready, or when the UPS is not known", () => {
    const bare = statusOf({ setup: { ...statusOf().setup, nut_setup: false } })
    expect(askFile(CFG, dry, bare, calm)).toMatchObject({
      title: "The shutdown is not ready to be armed",
      danger: true,
    })
    const both = askFile(CFG, dry, { ...bare, ups: waiting.ups }, battery)!
    expect(both).toMatchObject({ title: "Arm the shutdown now?", danger: true })
    expect(both.text).toMatch(/^The power is out\. .* Still to set up: /)
    expect(askFile(CFG, dry, null, calm)).toMatchObject({ danger: true })
    expect(askFile({ ...CFG, final_wait_secs: 99 }, CFG, null, calm)).toMatchObject({ danger: true })
    expect(askFile({ ...dry, final_wait_secs: 99 }, dry, null, calm)).toBeNull()
  })
  it("asks nothing on mains", () => {
    expect(askMode("armed", dry, statusOf(), calm)).toBeNull()
    expect(askMode("off", CFG, statusOf(), calm)).toBeNull()
    expect(askChange({ ...CFG, triggers: triggers({}) }, CFG, statusOf(), calm)).toBeNull()
  })
  it("says when arming shuts down at once", () => {
    expect(askMode("armed", dry, waiting, battery)).toMatchObject({
      text: "The power is out. The shutdown starts in about 7 min.",
      go: "Arm the shutdown",
    })
    expect(askMode("armed", dry, waiting, { ...battery, now: 601 })).toMatchObject({
      text: expect.stringContaining("The shutdown starts at once."),
      danger: true,
    })
    const over: Course = { ...battery, phase: "signal", kind: "dry", by: "on_battery" }
    expect(askMode("armed", dry, waiting, over)!.text).toContain("no shutdown starts in this outage any more")
  })
  it("says what leaving armed does to a shutdown", () => {
    const run: Course = { ...battery, phase: "apps", kind: "real", by: "on_battery" }
    expect(askMode("dry", CFG, stopping, run)!.text).toContain("This stops the shutdown")
    expect(askMode("dry", CFG, stopping, { ...run, by: "manual" })!.text).toContain("so it goes on")
    expect(askMode("off", CFG, stopping, { ...run, phase: "signal" })!.text).toContain("does not stop them")
  })
  it("asks about a trigger, and warns when it holds already", () => {
    expect(askChange({ ...CFG, triggers: triggers({ battery: 180 }) }, CFG, waiting, battery)).toMatchObject({
      danger: true,
      go: "Change and shut down",
    })
    expect(askChange({ ...CFG, triggers: triggers({ battery: 500 }) }, CFG, waiting, battery)!.text).toBe(
      "The power is out. With this: the shutdown starts in about 5 min."
    )
    expect(
      askChange({ ...CFG, failsafe: { charge_pct: 20, runtime_secs: 300 } }, CFG, waiting, battery)!.text
    ).toContain("until you apply the change")
  })
  it("warns about a shutdown before anything else that the change does", () => {
    const both = {
      ...CFG,
      failsafe: { charge_pct: 10, runtime_secs: 400 },
      triggers: triggers({ runtime: 1500 }),
    }
    const now = { danger: true, go: "Change and shut down" }
    expect(askChange(both, CFG, waiting, battery)).toMatchObject(now)
    // a dry run or a test by hand gives way to a real outage
    for (const kind of ["dry", "app_stop_test"] as const)
      expect(askChange(both, CFG, waiting, { ...battery, phase: "apps", kind, by: "manual" })).toMatchObject(
        now
      )
    // when nobody knows how long the power is out, that is said
    const longer = { ...CFG, triggers: triggers({ battery: 700 }) }
    expect(askChange(longer, CFG, waiting, { ...battery, now: null })).toMatchObject({ danger: true })
    expect(askMode("armed", dry, waiting, { ...battery, now: null })).toMatchObject({ danger: true })
  })
  it("says that a shorter wait counts for the shutdown that is going on", () => {
    const shorter = { ...CFG, app_stop_timeout_secs: 30 }
    const run: Course = { ...battery, phase: "apps", kind: "real", by: "on_battery" }
    expect(askChange(shorter, CFG, stopping, run)).toMatchObject({
      danger: true,
      text: expect.stringContaining("the machines power off right away"),
    })
    // also with the power on, after Shut down now
    expect(askChange(shorter, CFG, stopping, { ...run, out: false, by: "manual" })?.danger).toBe(true)
    expect(askChange({ ...CFG, final_wait_secs: 60 }, CFG, stopping, run)!.text).toContain(
      "Steps that still have to start use this"
    )
    expect(askChange(shorter, CFG, stopping, { ...run, phase: "signal" })!.text).toContain(
      "does not change what they do now"
    )
  })
  it("knows a cancel that does not last", () => {
    const run: Course = { ...battery, phase: "apps", kind: "real", by: "on_battery" }
    const holding = { ...stopping, view: { next: ["on_battery", 0] } as never }
    const later = { ...stopping, view: { next: ["on_battery", 60] } as never }
    expect(cancelOf(CFG, holding, run)).toEqual({ again: true, now: true })
    expect(cancelOf(CFG, stopping, run)).toEqual({ again: true, now: true })
    // stopping the apps made the battery last longer; that ends when they are back
    expect(cancelOf(CFG, later, run)).toEqual({ again: true, now: false })
    expect(cancelOf(CFG, later, { ...run, by: "manual" })).toEqual({ again: false, now: false })
    const none = { ...CFG, triggers: triggers({}) }
    expect(cancelOf(none, stopping, { ...run, by: "manual" })).toEqual({ again: false, now: false })
    expect(cancelOf(CFG, holding, { ...run, kind: "dry" })).toEqual({ again: false, now: false })
    expect(cancelOf(CFG, holding, { ...run, phase: "signal" })).toBeNull()
  })
})

describe("setup", () => {
  it("names what is missing", () => {
    expect(lacking(statusOf())).toEqual([])
    const [first, ...rest] = statusOf().hosts
    const status = statusOf({
      hosts: [{ ...first, connected: false }, ...rest],
      setup: { ...statusOf().setup, nut_drift: ["failsafe runtime: 300 s → 400 s"], service_account: null },
    })
    expect(lacking(status)).toEqual([
      "changed settings to apply to NUT",
      "1 machine without a connection to NUT",
      "access to the cluster",
    ])
  })
})

describe("the history", () => {
  it("is in words for people, and keeps what it does not know", () => {
    expect(lineOf({ text: "shutdown started: RuntimeLeft (Dry)" }).text).toBe(
      "Dry run started, the runtime left was below its limit"
    )
    expect(lineOf({ text: "apps stopped in 74 s" }).text).toContain("1 min 14 s")
    expect(lineOf({ text: "something new" })).toEqual({ text: "something new", tone: "plain" })
  })
  it("folds the steps, oldest first", () => {
    const lines = linesOf([
      line(1, "note", "dry run: would send FSD now"),
      line(2, "step", "b"),
      line(3, "step", "a"),
      line(4, "trigger", "shutdown started: Manual (Dry)"),
    ])
    expect(lines.map((l) => l.text)).toEqual([
      "The dry run is over: here the machines would power off",
      "Wrote down 2 steps",
      "Dry run started, by hand",
    ])
    expect(lines[1].steps).toEqual(["a", "b"])
  })
})

describe("what is typed", () => {
  it("reads a time as people write it", () => {
    const read = (t: string) => readTime(t, "min")
    expect(["8", "8 min", "8m", "7:30", "90 s", "90s", "1 h 5 min", "1h30", "1.5 min"].map(read)).toEqual([
      480,
      480,
      480,
      450,
      90,
      90,
      3900,
      null,
      90,
    ])
    expect(["", "soon", "-5", "5 min 5 min", "5 s 1 min", "8 mice"].map(read)).toEqual(Array(6).fill(null))
    expect(readTime("10", "s")).toBe(10)
    for (const secs of [5, 60, 90, 480, 3600, 5415]) expect(read(exact(secs))).toBe(secs)
  })
  it("takes apps and addresses as the Pi does", () => {
    expect(["media/*", "media/Deployment/sonarr"].map((t) => readApp(t, [], false).error)).toEqual([
      undefined,
      undefined,
    ])
    expect(["media", "media/sonarr", "media/Job/x"].every((t) => readApp(t, [], false).error)).toBe(true)
    expect(readApp("media", ["media"], true).error).toContain("already")
  })
})

it("says exact times", () => {
  expect([0, 45, 60, 450, 3900].map(exact)).toEqual(["0 s", "45 s", "1 min", "7 min 30 s", "1 h 5 min"])
  expect(UPS.runtime_secs).toBe(1470)
})
