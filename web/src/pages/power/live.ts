// What the parts of the Power page share: the last report, how far an outage
// or a run is, and saving a setting with the question that belongs to it.

import { createContext, use, useEffect, useMemo, useState } from "react"

import { useLost, useRackTick } from "@/app/lost"
import { ask, type Question } from "@/components/Ask"
import { Kept } from "@/components/Field/Field"
import { api, ApiError, errorMessage, piAt, piNow } from "@/data/api"
import { change, configNow, failure, notice, useConfig, type Path } from "@/data/changes"
import { setAt } from "@/data/path"
import { usePower, usePowerHistory } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { PowerAction, PowerCfg, PowerLogEntry, PowerStatus } from "@/data/types"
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

interface Known {
  cfg: PowerCfg
  status: PowerStatus | null
  course: Course
}
/** What is known at this moment, for an answer that has to be right when it is given. */
function known(): Known {
  const cfg = configNow().config.power
  const status = queryClient.getQueryData<PowerStatus>(keys.power) ?? null
  const log = queryClient.getQueryData<{ entries: PowerLogEntry[] }>(keys.powerHistory)?.entries ?? []
  const course = courseOf(status, log, Math.floor(piNow()))
  return { cfg, status, course: withCountdown(course, status, cfg.triggers.on_battery.secs) }
}
const PATIENCE_MS = 1500
/** The page asks every 2 s, so on mains this is nearly always known already. */
const FRESH_MS = 3000
/** Makes sure that what is known is from now. Without an answer in time, what the Pi said last has to do. */
async function catchUp() {
  const ask = async () => {
    const { ups, state } = await queryClient.fetchQuery({
      queryKey: keys.power,
      queryFn: api.power,
      staleTime: FRESH_MS,
      retry: false,
    })
    if (ups?.on_battery || state.state !== "idle")
      await queryClient.fetchQuery({
        queryKey: keys.powerHistory,
        queryFn: () => api.powerHistory(300),
        staleTime: FRESH_MS,
        retry: false,
      })
  }
  await Promise.race([ask().catch(() => {}), new Promise((resolve) => setTimeout(resolve, PATIENCE_MS))])
}

/**
 * Whether to go on. The question is made again after the answer: when the
 * outage went on meanwhile and it says something else now, it is asked again.
 */
export async function agreed(question: (now: Known) => Question | null): Promise<boolean> {
  await catchUp()
  let asked = question(known())
  while (asked) {
    if (!(await ask(asked))) return false
    await catchUp()
    const again = question(known())
    if (!again || (again.go === asked.go && !!again.danger === !!asked.danger)) return true
    asked = again
  }
  return true
}

/** Saves a setting. While the power is out or a run is going on it says first what that does now. */
export async function save(edit: Save): Promise<void> {
  if (!(await agreed(({ cfg, status, course }) => askChange(powerOf(edit.set, cfg), cfg, status, course))))
    throw new Kept()
  await change(edit)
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
