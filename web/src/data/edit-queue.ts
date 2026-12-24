// The order of config changes: each one shows at once, goes to the Pi after
// the ones before it, and can be rolled back or undone. No React and no
// fetch here; data/changes.ts connects it to both.

import { ApiError, errorMessage } from "./api"
import { getAt, overlaps, same, setAt, type Path } from "./path"
import { SECRET_PATHS, type Config, type ConfigResponse, type PatchBody, type SaveResponse } from "./types"

type Values = Record<Path, unknown>

export interface Edit {
  /** What happened, for the tray: "Weather moved to Screen 2". */
  text: string
  set: Values
  /** Edits with the same key within 2.5 s are one undo step. */
  key?: string
  /** False when there is no way back. Secrets never have one. */
  undo?: false
}

export interface Tray {
  id: number
  text: string
  state: "saving" | "saved" | "failed"
  undo: boolean
  retry?: () => void
}

export interface QueueOptions {
  send: (body: PatchBody) => Promise<SaveResponse>
  /** The config to show from now on, local edits included. */
  show: (state: ConfigResponse) => void
  saved?: (answer: SaveResponse, before: Config) => void
  now?: () => number
  /**
   * For changes that may not be sent a second time just like that, by an undo
   * or a retry: resolves to why not, or to null when it can go. Null at once
   * when there is nothing to ask.
   */
  hold?: (paths: Path[]) => Promise<string | null> | null
}

const MERGE_MS = 2500
const MAX_STEPS = 20

/** What one edit did, so a step can be taken back. */
interface Trace {
  before: Values
  /** As the server stored it. */
  after: Values
}
interface Step {
  text: string
  key?: string
  at: number
  /** Its place among the steps: the newest is undone first. */
  order: number
  traces: Trace[]
}
interface Job {
  edit: Edit
  /** What the server must have for each path of `edit.set`. */
  expect: Values
  step?: Step
  trace?: Trace
  /** The step this job takes back. */
  undoes?: Step
  tray: number
  done: () => void
  failed: (e: unknown) => void
}

/** `f32` values arrive as 0.30000001192092896; show 0.3. */
function tidy<T>(v: T): T {
  if (typeof v === "number" && !Number.isInteger(v) && Math.fround(v) === v)
    return Number(v.toPrecision(7)) as T
  if (Array.isArray(v)) return v.map(tidy) as T
  if (v !== null && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) as T
  return v
}

/** Blocks before the paths in them, like the server. */
const inOrder = (set: Values) => Object.entries(set).sort(([a], [b]) => (a < b ? -1 : 1))

/** `state` after `set`. Secrets are only marked as set or not, never kept. */
function overlay(state: ConfigResponse, set: Values): ConfigResponse {
  let config = state.config
  for (const [path, value] of inOrder(set)) config = setAt(config, path, value)
  const secrets = { ...state.secrets }
  for (const path of SECRET_PATHS) {
    const value = getAt(config, path)
    if (typeof value !== "string") continue
    secrets[path] = value !== ""
    config = setAt(config, path, null)
  }
  return { ...state, config, secrets }
}

/**
 * Undo must not switch a real shutdown back on, or restart the service under
 * the page: these are only changed on purpose.
 */
const ON_PURPOSE = ["power.mode", "web"]
/** What is not sent again by "Try again" either: arming asks questions first. */
const ONCE = "power.mode"

const hasSecret = (set: Values) =>
  SECRET_PATHS.some((s) =>
    Object.entries(set).some(
      ([path, value]) =>
        (path === s && value !== null) ||
        (s.startsWith(`${path}.`) && typeof getAt(value, s.slice(path.length + 1)) === "string")
    )
  )

const pick = (from: unknown, paths: Path[]): Values =>
  Object.fromEntries(paths.map((p) => [p, getAt(from, p) ?? null]))

const touches = (job: Job, path: Path) => Object.keys(job.edit.set).some((p) => overlaps(p, path))
const isConfig = (v: unknown): v is ConfigResponse => typeof v === "object" && v !== null && "config" in v

const SAVING = "Saving"
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/([^.!?])$/, "$1.")

export class EditQueue {
  /** Goes up with every answer to a change, so an older `GET` can be told apart. */
  version = 0

  private readonly options: QueueOptions
  private base: ConfigResponse | null = null
  private shows: string[] = []
  private jobs: Job[] = []
  private steps: Step[] = []
  private sending = false
  private lastTray = 0
  private lastOrder = 0
  /** What did not arrive since the last thing that did: one retry sends it all. */
  private lost: Job[] = []
  private whenIdle: (() => void)[] = []
  private shownTray: Tray | null = null
  private readonly listeners = new Set<() => void>()

  constructor(options: QueueOptions) {
    this.options = options
  }

  /** Take over what the Pi has stored, and return it with the local edits on top. */
  adopt(state: ConfigResponse, shows = this.shows): ConfigResponse {
    this.shows = shows
    this.base = { ...state, config: tidy(state.config) }
    return this.visible()
  }

  /** The whole config was replaced at once, outside the queue. */
  replace(answer: SaveResponse) {
    const before = this.base!.config
    this.version++
    this.options.show(this.adopt(answer))
    this.options.saved?.(answer, before)
  }

  get tray(): Tray | null {
    return this.shownTray
  }
  get idle(): boolean {
    return this.jobs.length === 0
  }
  /** Waits until every change is stored or rolled back. */
  settled(): Promise<void> {
    return this.idle ? Promise.resolve() : new Promise((r) => this.whenIdle.push(r))
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  /** The promise rejects when the change fails; nobody has to listen, the tray says so too. */
  change(edit: Edit): Promise<void> {
    const secret = hasSecret(edit.set)
    const paths = Object.keys(edit.set)
    const config = this.visible().config
    if (!secret && paths.every((p) => same(getAt(config, p), edit.set[p]))) return Promise.resolve()

    const onPurpose = paths.some((p) => ON_PURPOSE.some((o) => overlaps(p, o)))
    const canUndo = !secret && !onPurpose && edit.undo !== false
    const trace = { before: pick(config, paths), after: edit.set }
    const step = canUndo ? this.stepFor(edit, trace) : undefined
    return this.enqueue({ edit, expect: this.stored(paths), step, trace }, secret ? null : edit.text, canUndo)
  }

  undo(): void {
    const step = this.steps.at(-1)
    if (!step) return
    this.unlessHeld(
      step.traces.flatMap((t) => Object.keys(t.after)),
      () => {
        if (!this.steps.includes(step)) return
        this.steps = this.steps.filter((s) => s !== step)
        this.takeBack(step)
      },
      (why) => this.notice(`${step.text}: not undone. ${why}`)
    )
  }

  private unlessHeld(paths: Path[], go: () => void, held: (why: string) => void) {
    const asked = this.options.hold?.(paths)
    if (!asked) go()
    else void asked.then((why) => (why === null ? go() : held(why)))
  }

  private takeBack(step: Step) {
    const set = Object.assign({}, ...step.traces.map((r) => r.before).reverse()) as Values
    const after = Object.assign({}, ...step.traces.map((r) => r.after)) as Values
    // a text that the file left out is empty; only a missing block is null
    for (const path of Object.keys(set))
      if (set[path] === null && typeof after[path] === "string") set[path] = ""
    const stored = this.stored(Object.keys(after))
    if (Object.keys(after).some((p) => !same(stored[p], after[p]))) {
      this.notice(`${step.text}: not undone, it was changed somewhere else since`)
      return
    }
    const text = `Undone: ${step.text}`
    void this.enqueue({ edit: { text, set }, expect: after, undoes: step }, text, false)
  }

  notice(text: string): void {
    this.setTray({ id: ++this.lastTray, text, state: "saved", undo: false })
  }
  fail(text: string, retry?: () => void): void {
    this.setTray({ id: ++this.lastTray, text, state: "failed", undo: false, retry })
  }
  /** Take the tray away, unless it says something else by now. */
  dismiss(id: number): void {
    if (this.shownTray?.id === id) this.setTray(null)
  }

  private setTray(tray: Tray | null) {
    if (!tray || tray.state === "saved") this.lost = []
    this.shownTray = tray
    this.listeners.forEach((fn) => fn())
  }

  /** The stored config with every waiting edit, still without the fields the file leaves out. */
  private predicted(): ConfigResponse {
    if (!this.base) throw new Error("the config is not loaded yet")
    return this.jobs.reduce((state, job) => overlay(state, job.edit.set), this.base)
  }
  /** The same, with the defaults of fields that are left out, so every value can be read and put back. */
  private visible(): ConfigResponse {
    const state = this.predicted()
    const c = state.config
    return {
      ...state,
      config: {
        ...c,
        sen: c.sen ?? { fps: 15 },
        portwatch: c.portwatch ?? { poll_secs: 900 },
        gifs: c.gifs ?? [],
        homeassistant: { ...c.homeassistant, entities: c.homeassistant.entities ?? [] },
        shows: { ...c.shows, list: c.shows.list ?? this.shows, order: c.shows.order ?? null },
        transitions: { ...c.transitions, shows: c.transitions.shows ?? null },
      },
    }
  }
  private stored(paths: Path[]): Values {
    return pick(this.predicted().config, paths)
  }

  private stepFor(edit: Edit, trace: Trace): Step {
    const now = (this.options.now ?? Date.now)()
    const last = this.steps.at(-1)
    if (last && edit.key !== undefined && last.key === edit.key && now - last.at < MERGE_MS) {
      last.traces.push(trace)
      last.text = edit.text
      last.at = now
      last.order = ++this.lastOrder
      return last
    }
    const step = { text: edit.text, key: edit.key, at: now, order: ++this.lastOrder, traces: [trace] }
    this.steps = [...this.steps, step].slice(-MAX_STEPS)
    return step
  }

  /** `text` null: a secret, of which the tray says no more than that it is saved. */
  private enqueue(job: Omit<Job, "tray" | "done" | "failed">, text: string | null, undo: boolean) {
    const tray = ++this.lastTray
    const promise = new Promise<void>((done, failed) => {
      this.jobs.push({ ...job, tray, done, failed })
    })
    promise.catch(() => {})
    this.options.show(this.visible())
    this.setTray({ id: tray, text: text ?? SAVING, state: "saving", undo })
    void this.drain()
    return promise
  }

  private async drain() {
    if (this.sending) return
    this.sending = true
    while (this.jobs.length) {
      const job = this.jobs[0]
      const before = this.base!.config
      try {
        const answer = await this.options.send(this.body(job))
        this.settle(job, answer, before)
      } catch (e) {
        this.rollBack(job, e)
      }
    }
    this.sending = false
    this.whenIdle.splice(0).forEach((fn) => fn())
  }

  /**
   * A field in a block that the file leaves out (`sen.fps`) is an unknown path
   * for the server, so the block goes in whole.
   */
  private body({ edit, expect }: Job): PatchBody {
    const base = this.base!
    const target = overlay(base, edit.set).config
    const body = { set: {} as Values, expect: {} as Values }
    for (const [path, value] of inOrder(edit.set)) {
      const keys = path.split(".")
      const missing = keys.findIndex(
        (_, i) => i < keys.length - 1 && (getAt(base.config, keys.slice(0, i + 1).join(".")) ?? null) === null
      )
      if (missing >= 0) {
        const block = keys.slice(0, missing + 1).join(".")
        body.set[block] = getAt(target, block)
        body.expect[block] = null
      } else {
        body.set[path] = value
        body.expect[path] = expect[path] ?? null
      }
    }
    return body
  }

  private settle(job: Job, answer: SaveResponse, before: Config) {
    this.version++
    this.jobs.shift()
    this.base = { config: tidy(answer.config), secrets: answer.secrets, rev: answer.rev }
    // the server may store a value in another form, so what comes after expects that
    const paths = Object.keys(job.edit.set)
    if (job.trace) job.trace.after = pick(this.base.config, paths)
    this.jobs.forEach((later, i) => {
      for (const path of Object.keys(later.expect))
        if (touches(job, path) && !this.jobs.slice(0, i).some((j) => touches(j, path)))
          later.expect[path] = getAt(this.base!.config, path) ?? null
    })
    this.options.show(this.visible())
    const tray = this.shownTray
    if (tray?.id === job.tray)
      this.setTray({ ...tray, state: "saved", text: tray.text === SAVING ? "Saved" : tray.text })
    this.options.saved?.(answer, before)
    job.done()
  }

  /** Drop a failed job, and the later ones that were built on it. */
  private rollBack(job: Job, e: unknown) {
    const dropped = [job]
    for (const later of this.jobs.slice(1))
      if (Object.keys(later.edit.set).some((p) => dropped.some((d) => touches(d, p)))) dropped.push(later)
    this.jobs = this.jobs.filter((j) => !dropped.includes(j))

    const status = e instanceof ApiError ? e.status : 0
    const conflict = status === 409
    // what the Pi refuses once, it refuses again
    const again = status === 0 || status === 401 || status >= 500
    if (conflict && e instanceof ApiError && isConfig(e.data)) this.adopt(e.data)
    for (const d of dropped) {
      if (d.step) d.step.traces = d.step.traces.filter((t) => t !== d.trace)
      if (d.undoes && again) this.steps.push(d.undoes)
    }
    this.steps = this.steps.filter((s) => s.traces.length).sort((a, b) => a.order - b.order)
    const lost = again ? dropped.filter((d) => !touches(d, ONCE)) : []
    this.lost.push(...lost)
    this.options.show(this.visible())

    if (conflict && job.undoes) this.sayLost("Not undone: it was changed somewhere else since.")
    else {
      const why = conflict ? "It was changed somewhere else just now." : sentence(errorMessage(e))
      const what =
        again && this.lost.length > lost.length
          ? `${this.lost.length} changes are not saved.`
          : job.undoes
            ? "Not undone."
            : "Not saved."
      this.sayLost(`${what} ${why}`)
    }
    dropped.forEach((d) => d.failed(e))
  }

  private sayLost(text: string) {
    const jobs = [...this.lost]
    this.fail(text, jobs.length ? () => this.retry(jobs) : undefined)
  }

  private retry(jobs: Job[]) {
    this.lost = []
    for (const job of jobs)
      this.unlessHeld(
        Object.keys(job.edit.set),
        () => this.sendAgain(job),
        (why) => this.fail(`Not saved. ${why}`)
      )
  }

  private sendAgain(job: Job) {
    if (job.undoes) {
      if (!this.steps.includes(job.undoes)) return
      this.steps = this.steps.filter((s) => s !== job.undoes)
      this.takeBack(job.undoes)
      return
    }
    const stored = this.stored(Object.keys(job.expect))
    if (Object.keys(job.expect).every((p) => same(stored[p], job.expect[p]))) void this.change(job.edit)
    else this.fail("Not saved. It was changed somewhere else since.")
  }
}
