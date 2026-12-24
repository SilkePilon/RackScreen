// What the parts of the Power page share: the last report, how far an outage
// or a run is, and saving a setting with the question that belongs to it.

import { createContext, use, useCallback, useEffect, useMemo, useState } from "react"

import { useLost, useRackTick } from "@/app/lost"
import { Kept } from "@/components/Field/Field"
import { api, ApiError, errorMessage, piAt } from "@/data/api"
import { change, configNow, failure, notice, useConfig, type Path } from "@/data/changes"
import { setAt } from "@/data/path"
import { usePower, usePowerHistory } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { PowerAction, PowerCfg, PowerStatus } from "@/data/types"
import { ask } from "./asking"
import { askChange } from "./ask"
import { courseOf, stamp, withCountdown } from "./course"
import { isRun, planOf, type Course, type Plan } from "./plan"

export interface Live {
  cfg: PowerCfg
  /** The last report, also when no new one comes in. Null: there never was one. */
  status: PowerStatus | null
  /** Why there is no report. */
  error: string | null
  loading: boolean
  /** The report is not from now: the Pi or its UPS does not answer. */
  stale: boolean
  course: Course
  plan: Plan
  /** Machines that listened to this Pi, also when they signed off after the signal. */
  seen: string[]
}

const Context = createContext<Live | null>(null)
export const LiveProvider = Context.Provider
export function useLive(): Live {
  const live = use(Context)
  if (!live) throw new Error("not on the Power page")
  return live
}

export function useReport(): Live {
  const { data, error, isPending } = usePower()
  const { data: log } = usePowerHistory()
  const cfg = useConfig().power
  const lost = useLost()
  const tick = useRackTick()
  const status = data ?? null

  const news = stamp(status)
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: keys.powerHistory })
  }, [news])

  const entries = log?.entries
  // the clock stands still with the last report
  const unix = Math.floor(piAt(tick))
  const course = useMemo(
    () => withCountdown(courseOf(status, entries ?? [], unix), status, cfg.triggers.on_battery.secs),
    [status, entries, unix, cfg]
  )
  const plan = useMemo(() => planOf(cfg, status, course), [cfg, status, course])

  const [seen, setSeen] = useState<string[]>([])
  if (status) {
    // after the signal nobody comes, so whoever was there once stays on the list
    const now = status.hosts
      .filter((h) => h.connected || (course.phase === "signal" && seen.includes(h.name)))
      .map((h) => h.name)
    if (now.join() !== seen.join()) setSeen(now)
  }
  return {
    cfg,
    status,
    error: error && !status ? errorMessage(error) : null,
    loading: isPending,
    stale: lost || (status !== null && (!status.nut_ok || error !== null)),
    course,
    plan,
    seen,
  }
}

const powerOf = (set: Record<Path, unknown>, cfg: PowerCfg): PowerCfg =>
  Object.entries(set).reduce(
    (now, [path, value]) => (path.startsWith("power.") ? setAt(now, path.slice(6), value) : now),
    cfg
  )

export interface Save {
  text: string
  set: Record<Path, unknown>
  key?: string
}
/** Saves a setting. While the power is out it says first what that does now. */
export function useSave() {
  const { status, course } = useLive()
  return useCallback(
    async (edit: Save) => {
      const cfg = configNow().config.power
      const question = askChange(powerOf(edit.set, cfg), cfg, status, course)
      if (question && !(await ask(question))) throw new Kept()
      await change(edit)
    },
    [status, course]
  )
}
/** For a control that shows by itself what is saved. */
export const quietly = (saving: Promise<unknown>) => void saving.catch(() => {})

const DONE: Record<PowerAction, string> = {
  "dry-run": "Dry run started",
  "app-stop-test": "App stop test started",
  "shutdown-now": "The rack shuts down",
  cancel: "Cancelled",
  restore: "The apps are coming back",
}
export const refresh = () =>
  Promise.all([keys.power, keys.powerHistory].map((queryKey) => queryClient.invalidateQueries({ queryKey })))

/** Does it, and says how that went. True when the Pi took it. */
export async function act(action: PowerAction, confirm = ""): Promise<boolean> {
  try {
    await api.powerAction(action, confirm)
    notice(DONE[action])
    return true
  } catch (e) {
    // a cancel that came too late to be needed
    if (action === "cancel" && e instanceof ApiError && errorMessage(e) === "nothing to cancel") return true
    failure(refusal(e))
    return false
  } finally {
    void refresh()
  }
}

function refusal(e: unknown): string {
  if (e instanceof ApiError && e.unreachable)
    return "The Pi did not answer in time. It may still have done it: this page shows what happens."
  const why = errorMessage(e)
  if (why === "a run is already going") return "A run is going on already."
  if (why === "FSD was sent; there is no way back")
    return "Too late to cancel: the machines have the signal to power off."
  if (why === "not while on battery") return "Not while the power is out."
  return `Not done: ${why.replace(/\.?$/, ".")}`
}

export const running = (course: Course) => isRun(course.phase)
