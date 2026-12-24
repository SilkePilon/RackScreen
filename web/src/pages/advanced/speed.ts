// Whether the pictures reach the screens in time. A screen has one thread that
// draws and one that sends, at the same moment, so the slower of the two says
// how many pictures a second it can show.

import type { FrameStats, ScreenCfg } from "@/data/types"
import { count, list } from "@/data/words"

export interface Pace {
  screen: number
  draw: number
  send: number
  late: boolean
}

/** `next` is how it will be; a clock that is twice as fast sends in half the time. */
export function pacesOf(stats: FrameStats[], now: ScreenCfg[], next: ScreenCfg[], fps: number): Pace[] {
  return stats.flatMap((s) => {
    const [a, b] = [now[s.index], next[s.index]]
    if (!a || !b) return []
    const send = b.hz > 0 ? s.push_ms * (a.hz / b.hz) : s.push_ms
    return [{ screen: s.index, draw: s.render_ms, send, late: Math.max(s.render_ms, send) > 1000 / fps }]
  })
}

const round = (ms: number) => Math.round(ms * 10) / 10

export function verdictOf(paces: Pace[], fps: number): { title: string; text: string } {
  if (!paces.length)
    return {
      title: "Nothing is measured now",
      text: "The panels have to run for this. Then it shows how long a picture takes.",
    }
  const room = `${count(fps, "frame")} a second leaves ${round(1000 / fps)} ms for each picture.`
  const late = paces.filter((p) => p.late)
  if (!late.length) return { title: "Every picture is on time", text: room }
  const slowest = late.reduce((a, b) => (Math.max(b.draw, b.send) > Math.max(a.draw, a.send) ? b : a))
  const [what, ms] = slowest.send >= slowest.draw ? ["Sending", slowest.send] : ["Drawing", slowest.draw]
  const all = late.length === paces.length
  const who = all
    ? "The screens show"
    : `Screen ${list(late.map((p) => p.screen + 1))} ${late.length > 1 ? "show" : "shows"}`
  return {
    title: `${who} ${Math.max(1, Math.floor(1000 / ms))} a second at most`,
    text: `${room} ${what} one takes ${round(ms)} ms, so some are left out when something moves.`,
  }
}
