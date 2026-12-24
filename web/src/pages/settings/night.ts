// The night on a track of one day that begins at noon, so a night over
// midnight is one piece. Times are minutes since midnight. The Pi sleeps from
// the start up to the end; the same time twice is no night (crates/core/src/night.rs).

import type { Checked } from "@/components/Field/Field"

export const DAY = 1440
const NOON = DAY / 2
export const STEP = 5
const wrap = (min: number) => ((Math.round(min) % DAY) + DAY) % DAY

export function minutesOf(time: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time.trim())
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
export const timeOf = (min: number) =>
  `${String(Math.floor(wrap(min) / 60)).padStart(2, "0")}:${String(wrap(min) % 60).padStart(2, "0")}`

/** Minutes since midnight on a clock that is `ahead` seconds ahead of UTC. */
export const minuteAt = (unix: number, ahead: number) => ((Math.floor((unix + ahead) / 60) % DAY) + DAY) % DAY

/** "23:00", "7.30", "2300", "7", "11 pm". */
export function readTime(text: string): Checked {
  const m = /^(\d{1,2}?)(?:[:.h ]?(\d{2}))?\s*(am|pm)?$/.exec(text.trim().toLowerCase())
  let hour = m ? Number(m[1]) : NaN
  const min = Number(m?.[2] ?? 0)
  if (m?.[3]) hour = hour >= 1 && hour <= 12 ? (hour % 12) + (m[3] === "pm" ? 12 : 0) : NaN
  return hour <= 23 && min <= 59
    ? { value: timeOf(hour * 60 + min) }
    : { error: "Write a time, such as 23:00." }
}

/** Where a time is on the track, 0 to 1. */
export const placeOn = (min: number) => wrap(min - NOON) / DAY
/** The time at a place on the track, in steps of 5 minutes. */
export const timeAt = (place: number) =>
  wrap(Math.round((Math.min(1, Math.max(0, place)) * DAY) / STEP) * STEP + NOON)

export const lengthOf = (start: number, end: number) => wrap(end - start)

/** The night as pieces of the track, two when it goes over noon. */
export function pieces(start: number, end: number): { from: number; to: number }[] {
  if (start === end) return []
  const [from, to] = [placeOn(start), placeOn(end)]
  if (to === 0) return [{ from, to: 1 }]
  return from < to
    ? [{ from, to }]
    : [
        { from: 0, to },
        { from, to: 1 },
      ]
}

/** What the clock says about now, and how long that lasts. */
export function clockSays(now: number, start: number, end: number): { asleep: boolean; left: number } | null {
  if (start === end) return null
  const asleep = wrap(now - start) < lengthOf(start, end)
  return { asleep, left: wrap((asleep ? end : start) - now) || DAY }
}
