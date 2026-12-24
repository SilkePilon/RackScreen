// The geometry of a timeline, without React: how long a second is, where every
// block goes, and what a drag comes down to. Lengths along the track are in
// pixels unless the name says seconds.

export const MIN_SECS = 3
export const MAX_SECS = 300
const STEP_SECS = 5
/** Between two blocks. It is taken from the end of each block, so a start is always at its second. */
export const GAP = 4

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0)

// ---------------------------------------------------------------- seconds

/** The stop after `secs` in a direction: 3, 5, 10, 15, up to 300. */
export function stepSecs(secs: number, way: 1 | -1): number {
  const next = way > 0 ? Math.floor(secs / STEP_SECS) + 1 : Math.ceil(secs / STEP_SECS) - 1
  return clamp(next * STEP_SECS, MIN_SECS, MAX_SECS)
}

/** The stop that a pulled edge is nearest to. */
export function snapSecs(raw: number): number {
  if (raw < (MIN_SECS + STEP_SECS) / 2) return MIN_SECS
  return clamp(Math.round(raw / STEP_SECS) * STEP_SECS, STEP_SECS, MAX_SECS)
}

/**
 * Where the edge is drawn while it is pulled: under the pointer halfway between
 * two stops, and held back near each one, so the stops can be felt.
 */
export function detent(raw: number): number {
  const stop = snapSecs(raw)
  const way = raw < stop ? -1 : 1
  const half = Math.abs(stepSecs(stop, way) - stop) / 2
  if (half === 0) return stop
  return stop + way * half * Math.min(1, Math.abs(raw - stop) / half) ** 3
}

/** `0:45`, `2:05`. */
export const clockText = (secs: number) =>
  `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, "0")}`

/** `75 s`, and `3 min 45 s` when that is easier to read. */
export function lengthText(secs: number): string {
  if (secs < 100) return `${secs}\u00a0s`
  const rest = secs % 60
  return `${Math.floor(secs / 60)}\u00a0min${rest ? ` ${rest}\u00a0s` : ""}`
}

// ---------------------------------------------------------------- the scale

/** A track shorter than this does not fill the board, so one widget of 15 s is not a bar over the page. */
const LEAST_SECS = 60
/** The shortest widget stays wide enough to see and to grab, but the board does not get endless for it. */
const LEAST_BLOCK = 44
const MOST_FOR_SHORT = 6

/** What the board shows after the longest track, for the start of its next round. */
const reachOf = (longest: number) => {
  const secs = Math.max(LEAST_SECS, longest)
  return secs + Math.max(7, secs * 0.12)
}

/** Pixels in a second, the same for every track. All fits in the view, unless that makes the blocks too small. */
export function wideScale(tracks: number[][], view: number): number {
  const shortest = Math.min(...tracks.flat(), MAX_SECS)
  const fits = view / reachOf(Math.max(...tracks.map(sum), 0))
  return Math.max(fits, Math.min(MOST_FOR_SHORT, LEAST_BLOCK / shortest))
}

/** How wide the board is. More than the view: it scrolls. */
export const wideLength = (tracks: number[][], pps: number, view: number) =>
  Math.max(view, Math.floor(reachOf(Math.max(...tracks.map(sum), 0)) * pps))

const TALL_PPS = 8
const TALL_MOST = 1400
export const TALL_LEAST = 56

/** One track from top to bottom has a scale of its own. */
export const tallScale = (track: number[]) => Math.min(TALL_PPS, TALL_MOST / Math.max(1, sum(track)))

/** A short widget stays high enough for a finger, so its times are written next to it instead of on a ruler. */
export const tallSizes = (track: number[], pps: number) => track.map((s) => Math.max(TALL_LEAST, s * pps))

// ---------------------------------------------------------------- places

/** Where each block begins, and as the last one, where the track ends. */
export function startsOf(sizes: number[]): number[] {
  const starts = [0]
  for (const size of sizes) starts.push(starts[starts.length - 1] + size)
  return starts
}

/**
 * The place in a loop for a block that is held with its beginning at `at`:
 * the one that moves it least. `others` are the sizes without that block.
 */
export function dropPlace(others: number[], at: number): number {
  const starts = startsOf(others)
  let best = 0
  starts.forEach((start, i) => {
    if (Math.abs(start - at) < Math.abs(starts[best] - at)) best = i
  })
  return best
}

/** The block of another track that is across from `at`, for the arrow keys. */
export function across(sizes: number[], at: number): number {
  const next = startsOf(sizes).findIndex((start) => start > at)
  return next < 0 ? sizes.length - 1 : Math.max(0, next - 1)
}

// ---------------------------------------------------------------- the ruler

export interface Tick {
  at: number
  /** With its time. */
  major: boolean
}
const RULERS: [major: number, minor: number][] = [
  [15, 5],
  [30, 10],
  [60, 15],
  [120, 30],
  [300, 60],
  [600, 120],
  [1200, 300],
]
const LABEL_ROOM = 72

/** The marks on the ruler up to `secs`, as many as there is room for. */
export function ticksOf(secs: number, pps: number): Tick[] {
  const [major, minor] = RULERS.find(([m]) => m * pps >= LABEL_ROOM) ?? RULERS[RULERS.length - 1]
  return Array.from({ length: Math.floor(secs / minor) + 1 }, (_, i) => ({
    at: i * minor,
    major: (i * minor) % major === 0,
  }))
}
