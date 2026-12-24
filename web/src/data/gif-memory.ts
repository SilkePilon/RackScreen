// What GIFs cost on the Pi: every frame is kept decoded and packed (240 by 240
// RGB565, LZ4; frame_bytes is the worst case), at most max_frames per GIF. The
// server says what is decoded and how much room there is; this adds what the
// GIFs that are still loading will take.

import { entryRole } from "./roles"
import type { Config, GifMemory, GifMemoryRow } from "./types"

/** rackscreen_core::gif::{PACKED_FRAME_MAX, MAX_FRAMES}, until the server answers. */
export const FRAME_BYTES = 240 * 240 * 2
export const MAX_FRAMES = 150
const MIB = 1024 * 1024

/** Frames kept of a GIF of `n`: every ceil(n / max)-th, like core's keep_mask. */
export function keptFrames(n: number, maxFrames = MAX_FRAMES) {
  if (n <= maxFrames) return n
  return Math.ceil(n / Math.ceil(n / maxFrames))
}

/** MB a GIF of `frames` takes decoded; the full length when unknown. */
export function gifMb(frames: number | null | undefined, frameBytes = FRAME_BYTES, maxFrames = MAX_FRAMES) {
  const n = frames && frames > 0 ? keptFrames(frames, maxFrames) : maxFrames
  return (n * frameBytes) / MIB
}

export function formatMb(mb: number) {
  if (mb <= 0) return "0 MB"
  if (mb >= 10240) return `${Math.round(mb / 1024)} GB`
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(mb >= 10 ? 0 : 1)} MB`
}

// Frame counts of search results that were added, by link, so a GIF that is
// still loading is estimated at its own size instead of the full length.
const pickedFrames = new Map<string, number>()
export function rememberFrames(url: string, frames: number | null) {
  if (frames) pickedFrames.set(url.trim(), frames)
}

/** The names of the GIFs that are on a screen; only those are decoded. */
export const gifsInUse = (config: Pick<Config, "screens">): Set<string> =>
  new Set(
    config.screens
      .flatMap((s) => s.roles.map(entryRole))
      .filter((r) => r.startsWith("gif:"))
      .map((r) => r.slice(4))
  )

export interface GifBudget {
  /** GIFs on a screen that are not decoded yet, with an estimate. */
  loading: { name: string; mb: number }[]
  /** Room left after the decoded and the loading ones; null when the Pi does not say. */
  leftMb: number | null
  fitsMore: number | null
  rows: Map<string, GifMemoryRow>
}

export function gifBudget(memory: GifMemory, config: Pick<Config, "screens" | "gifs">): GifBudget {
  const rows = new Map(memory.gifs.map((g) => [g.name, g]))
  const used = gifsInUse(config)
  const loading = (config.gifs ?? [])
    .filter((g) => used.has(g.name) && !["ready", "error"].includes(rows.get(g.name)?.state ?? "loading"))
    .map((g) => ({
      name: g.name,
      mb: gifMb(pickedFrames.get(g.url.trim()), memory.frame_bytes, memory.max_frames),
    }))
  const taken = memory.decoded_mb + loading.reduce((sum, g) => sum + g.mb, 0)
  const leftMb = memory.budget_mb === null ? null : Math.max(0, memory.budget_mb - taken)
  const fitsMore = leftMb === null ? null : Math.floor(leftMb / memory.max_gif_mb)
  return { loading, leftMb, fitsMore, rows }
}
