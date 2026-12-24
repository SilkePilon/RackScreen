// A small rack: four loops that take turns, widgets held over them, shows and
// their schedule. Time is in seconds and only moves in `advance`.

import { entryRole, entrySecs } from "../roles"
import type { Config, NightMode, PlayStatus, ScreenCfg, ScreenStatus, Showing } from "../types"
import { SHOWS } from "./config"

const STEP = 0.1

interface Loop {
  roles: string[]
  /** The place in `roles`; null when the widget was taken out of the loop. */
  entry: number | null
  role: string
  elapsed: number
  dwell: number
  hold: { role: string; until: number } | null
}

export class Rack {
  now: number
  night: NightMode = "auto"
  /** Until when the test pattern or the screen numbers cover everything. */
  pattern = 0
  identify = 0
  private config: Config
  private loops: Loop[]
  private show: { id: string; until: number } | null = null
  private nextShow: number
  /** No other screen changes before this. */
  private free = 0
  private readonly blocked: (role: string) => boolean

  constructor(config: Config, now: number, blocked: (role: string) => boolean) {
    this.config = config
    this.now = now
    this.blocked = blocked
    this.nextShow = now + 9 * 60
    // the loops are not in step
    this.loops = config.screens.map((s, i) => ({
      ...this.at(s, 0),
      elapsed: [7, 3, 11, 5][i % 4],
      hold: null,
    }))
  }

  private at(screen: ScreenCfg, entry: number): Omit<Loop, "hold"> {
    const roles = screen.roles.map(entryRole)
    const dwell = entrySecs(screen.roles[entry], screen.cycle_secs)
    return { roles, entry, role: roles[entry], elapsed: 0, dwell }
  }

  /** Take a new config over: a widget that is still in the loop stays, with its time. */
  apply(config: Config) {
    this.config = config
    this.loops = config.screens.map((s, i) => {
      const old = this.loops[i]
      if (!old) return { ...this.at(s, 0), hold: null }
      const roles = s.roles.map(entryRole)
      const places = roles.flatMap((r, j) => (r === old.role ? [j] : []))
      const from = old.entry ?? 0
      const entry = places.sort((a, b) => Math.abs(a - from) - Math.abs(b - from))[0]
      if (entry === undefined) return { ...old, roles, entry: null, elapsed: old.dwell }
      return { ...this.at(s, entry), elapsed: old.elapsed, hold: old.hold }
    })
  }

  private next(i: number): number | null {
    const { entry, roles } = this.loops[i]
    for (let n = 1; n <= roles.length; n++) {
      const j = ((entry ?? -1) + n) % roles.length
      if (j !== entry && !this.blocked(roles[j])) return j
    }
    return null
  }

  advance(now: number) {
    // a tab that slept does not have to catch up on hours
    if (now - this.now > 120) this.now = now - 120
    while (this.now + STEP <= now) this.step()
  }

  private step() {
    const t = (this.now += STEP)
    if (this.show && t >= this.show.until) {
      this.show = null
      this.nextShow = t + this.config.shows.every_mins * 60
    }
    if (!this.show && this.scheduled && t >= this.nextShow) {
      this.play(this.pick())
    }
    if (this.show) return
    for (const loop of this.loops) {
      if (loop.hold && t >= loop.hold.until) loop.hold = null
      if (!loop.hold) loop.elapsed += STEP
    }
    const ready = this.loops
      .map((loop, i) => ({
        i,
        late: loop.elapsed - loop.dwell,
        held: loop.hold !== null,
        next: this.next(i),
      }))
      .filter((x) => !x.held && x.late >= 0 && x.next !== null)
      .sort((a, b) => b.late - a.late)
    for (const { i, next } of ready) {
      if (this.config.display.one_at_a_time && t < this.free) return
      this.loops[i] = { ...this.at(this.config.screens[i], next!), hold: null }
      this.free = t + 0.4 + this.config.transitions.secs
    }
  }

  private get scheduled() {
    return this.config.shows.enabled && this.night !== "on"
  }

  /** What covers the loops of the whole rack. */
  get showing(): Showing {
    if (this.now < this.identify) return "identify"
    if (this.now < this.pattern) return "pattern"
    if (this.night === "on") return "night"
    return this.show ? "show" : "role"
  }

  /** Why nothing can go over the loops now, or null. */
  get covered(): string | null {
    switch (this.showing) {
      case "show":
        return "Wait for the show to finish first."
      case "night":
        return "The panels are asleep: switch night mode off first."
      case "pattern":
      case "identify":
        return "The test pattern is on: turn it off first."
      case "role":
        return null
    }
  }

  /** A show of the rotation, or of all when that is empty. */
  pick(): string {
    const { list } = this.config.shows
    const ids = list?.length ? list : SHOWS.map((s) => s.id)
    return ids[Math.floor(this.now) % ids.length]
  }

  play(id: string) {
    this.loops.forEach((l) => (l.hold = null))
    this.show = { id, until: this.now + (SHOWS.find((s) => s.id === id)?.secs ?? 12) }
  }
  hold(role: string, screen: number | undefined, secs: number) {
    this.loops.forEach((l, i) => {
      if (screen === undefined || screen === i) l.hold = { role, until: this.now + secs }
    })
  }
  stop() {
    if (this.show) this.show.until = this.now
    this.loops.forEach((l) => (l.hold = null))
  }
  /** Every screen, or one, goes to its next widget. */
  skip(screen?: number) {
    this.loops.forEach((l, i) => {
      if (screen === undefined || screen === i) l.elapsed = l.dwell
    })
  }

  get playing(): PlayStatus | null {
    if (this.show) {
      const { id, until } = this.show
      const title = SHOWS.find((s) => s.id === id)?.title ?? id
      return { id, title, kind: "show", left_secs: until - this.now }
    }
    const holds = this.loops.map((l) => l.hold)
    const id = holds[0]?.role
    if (id === undefined || holds.length < 2 || holds.some((h) => h?.role !== id)) return null
    return {
      id,
      title: id.split(":").at(-1)!,
      kind: id.startsWith("gif:") ? "gif" : "widget",
      left_secs: Math.max(...holds.map((h) => h!.until - this.now)),
    }
  }

  get nextShowSecs(): number | null {
    return this.scheduled && !this.show ? Math.max(0, this.nextShow - this.now) : null
  }

  get screens(): ScreenStatus[] {
    return this.loops.map((l, index) => {
      const next = this.next(index)
      return {
        index,
        role: l.role,
        title: l.role.toUpperCase(),
        roles: l.roles,
        cycle_secs: Math.round(l.dwell),
        cycle_progress: next === null ? 0 : Math.min(1, l.elapsed / l.dwell),
        showing: this.showing,
        entry: l.entry,
        elapsed_secs: Math.round(l.elapsed * 10) / 10,
        dwell_secs: l.dwell,
        waiting: next !== null && !l.hold && !this.show && l.elapsed >= l.dwell,
        next,
        hold: l.hold && { role: l.hold.role, left_secs: Math.max(0, l.hold.until - this.now) },
      }
    })
  }
}
