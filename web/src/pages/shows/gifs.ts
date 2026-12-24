// The saved GIFs, and the loops that name them: a new name or a removal
// changes both in one change.

import { classifyLink } from "@/data/gif"
import { renamedIn, takenOut } from "@/data/roles"
import type { Config, GifCfg } from "@/data/types"

type Set = Record<string, unknown>

export const roleOf = (name: string) => `gif:${name}`

/** What someone pasted as a link, whole and with https; null when it is words to search for. */
export function linkIn(text: string): string | null {
  const t = text.trim()
  // an address from a file name can have spaces in it
  if (/^https?:\/\//i.test(t)) return t.replace(/^https?/i, "https").replace(/\s+/g, "%20")
  if (/\s/.test(t)) return null
  return /^([a-z0-9-]+\.)+[a-z]{2,}\/./i.test(t) ? `https://${t}` : null
}

/** What to send to GIPHY, which reads no more than 50 characters. */
export const wordsIn = (text: string): string =>
  [...text.trim().replace(/\s+/g, " ")].slice(0, 50).join("").trim()

const target = (url: string) => {
  const link = classifyLink(url)
  return (link.ok && link.preview) || url.trim()
}
/** The saved GIF that this link leads to, also when the link looks different. */
export const savedAs = (gifs: GifCfg[], url: string): GifCfg | undefined =>
  gifs.find((g) => target(g.url) === target(url))

/** Words for a name, from the address of a GIF. */
export function titleIn(url: string): string {
  const parts = url
    .split(/[?#]/)[0]
    .split("/")
    .slice(3)
    .filter((p) => p !== "")
  let last = parts.at(-1) ?? ""
  try {
    last = decodeURIComponent(last)
  } catch {
    // a stray % is part of the name then
  }
  if (/^https:\/\/(www\.)?tenor\.com\//i.test(url)) return last.replace(/(-gif)?-\d+$/, "").replace(/-/g, " ")
  if (/^https:\/\/([a-z0-9-]+\.)?giphy\.com\//i.test(url))
    return parts[0] === "gifs" ? last.split("-").slice(0, -1).join(" ") : ""
  return last.replace(/\.gif$/i, "")
}

/** A name the way the config takes it. */
export const tidyName = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")

export const linkProblem = (url: string, others: GifCfg[]): string | null => {
  if (!url.trim()) return "Paste a link."
  const link = classifyLink(url)
  if (!link.ok) return link.error.replace(/([^.…])$/, "$1.")
  const same = savedAs(others, url)
  return same ? `This GIF is saved already, as ${same.name}.` : null
}

export const added = (config: Config, gif: GifCfg, screen: number | null): Set => ({
  gifs: [...(config.gifs ?? []), gif],
  ...(screen !== null && {
    [`screens.${screen}.roles`]: [...config.screens[screen].roles, roleOf(gif.name)],
  }),
})

export const edited = (config: Config, name: string, next: GifCfg): Set => ({
  gifs: (config.gifs ?? []).map((g) => (g.name === name ? next : g)),
  ...(next.name !== name && renamedIn(config, roleOf(name), roleOf(next.name))),
})

export const removed = (config: Config, name: string): Set => ({
  gifs: (config.gifs ?? []).filter((g) => g.name !== name),
  ...takenOut(config, roleOf(name)),
})
