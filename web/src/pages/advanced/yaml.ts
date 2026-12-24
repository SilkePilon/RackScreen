// The config file as text. The Pi sends it with every password and token in
// it, because that is the file; the editor gets it with dots in their place.
// What the dots stand for stays in here, and goes back in when it is saved.

import { isAlias, isMap, isPair, isScalar, isSeq, LineCounter, parseDocument, type Document } from "yaml"

import { getAt } from "@/data/path"
import { settingOf, SETTINGS } from "@/data/settings"
import { SECRET_PATHS } from "@/data/types"

export const DOTS = "••••••••"

/** Settings that hold a secret, and names that say so in a part of the file that this page does not know. */
const NAMED = /(^|[._-])(pass|password|passwd|token|secret|api_?key|key|access_code|auth_key)$/i
export const isSecret = (path: string) =>
  (SECRET_PATHS as readonly string[]).includes(path) || NAMED.test(path)

interface Leaf {
  path: string
  value: unknown
  /** The value as the Pi reads it into a text: `0123` stays that, where YAML makes the number 123 of it. */
  text: string
  /** Where the value is in the text. */
  from: number
  to: number
}

const asText = (v: unknown) => (v === null || v === undefined ? "" : String(v))

/** Every single value of the document, with its path. */
function leaves(doc: Document): Leaf[] {
  const out: Leaf[] = []
  const walk = (node: unknown, path: string) => {
    if (isMap(node))
      for (const pair of node.items) {
        if (!isPair(pair)) continue
        const key = isScalar(pair.key) ? String(pair.key.value) : ""
        walk(pair.value, path ? `${path}.${key}` : key)
      }
    else if (isSeq(node)) node.items.forEach((item, i) => walk(item, `${path}.${i}`))
    else if (isScalar(node) && node.range) {
      const bare = typeof node.value !== "string" && node.value !== null && node.source !== undefined
      const [from, to] = node.range
      out.push({ path, value: node.value, text: bare ? node.source! : asText(node.value), from, to })
    } else if (isAlias(node) && node.range) {
      const aim = node.resolve(doc)
      const value = aim?.toJSON() ?? null
      const text = isScalar(aim) && value !== null && aim.source !== undefined ? aim.source : asText(value)
      out.push({ path, value, text, from: node.range[0], to: node.range[1] })
    }
  }
  walk(doc.contents, "")
  return out
}

type Parsed = { doc: Document } | { error: string; line: number | null }
function parse(text: string): Parsed {
  const lineCounter = new LineCounter()
  const doc = parseDocument(text, { lineCounter, prettyErrors: false })
  const [wrong] = doc.errors
  if (wrong) return { error: wrong.message, line: lineCounter.linePos(wrong.pos[0]).line }
  if (!isMap(doc.contents))
    return { error: "This is not a RackScreen config: it has no settings.", line: null }
  return { doc }
}

const replaced = (text: string, parts: { from: number; to: number; with: string }[]) =>
  [...parts]
    .sort((a, b) => b.from - a.from)
    .reduce((t, p) => t.slice(0, p.from) + p.with + t.slice(p.to), text)

const HEADER = "# RackScreen configuration (written by rackscreen)"
/** `password: hunter2` in a comment. */
const NOTED = /^(\s*#.*?\b[\w-]*(?:pass|password|passwd|token|secret|key|access_code)["']?\s*[:=]\s*)(\S.*)$/i

export interface Hidden {
  /** What may be shown. */
  text: string
  /** The edited text as the Pi has to get it, or what is wrong with it. */
  restore: (edited: string) => { yaml: string } | { error: string; line: number | null }
  /** A message without any secret in it, also not the ones in `edited`. */
  scrub: (message: string, edited?: string) => string
}

const secretsIn = (doc: Document) => leaves(doc).filter((l) => isSecret(l.path) && l.text !== "")

/** Null when the file cannot be read as YAML: it is not clear then what in it is a secret. */
export function hide(file: string): Hidden | null {
  const parsed = parse(file)
  if ("error" in parsed) return null
  const kept = new Map(secretsIn(parsed.doc).map((l) => [l.path, l]))
  const secrets = [...kept.values()].map((l) => l.text)

  // a value over more lines has the end of the last one in it
  const end = ({ from, to }: Leaf) => from + file.slice(from, to).trimEnd().length
  const masked = replaced(
    file,
    [...kept.values()].map((l) => ({ from: l.from, to: end(l), with: DOTS }))
  )
  /** Comments with a secret in them, by what is shown in their place. */
  const comments = new Map<string, string>()
  const lines = masked.split("\n").map((line) => {
    const hash = line.search(/(^|\s)#/)
    // dots in the line that every file begins with would say what the secret is
    if (hash < 0 || line === HEADER) return line
    const said = without(line.slice(hash), secrets).replace(NOTED, `$1${DOTS}`)
    const shown = line.slice(0, hash) + said
    if (shown !== line) comments.set(said, line.slice(hash))
    return shown
  })

  return {
    text: lines.join("\n"),
    restore(edited) {
      const whole = edited
        .split("\n")
        .map((line) => {
          const hash = line.search(/(^|\s)#/)
          const was = hash < 0 ? undefined : comments.get(line.slice(hash))
          return was === undefined ? line : line.slice(0, hash) + was
        })
        .join("\n")
      const next = parse(whole)
      if ("error" in next) return next
      const parts = []
      for (const l of leaves(next.doc)) {
        if (typeof l.value !== "string" || !l.value.includes("•")) continue
        const old = kept.get(l.path)
        const line = whole.slice(0, l.from).split("\n").length
        if (l.value !== DOTS)
          return {
            error: `${l.path} has dots and other text. Write the whole value, or only the dots.`,
            line,
          }
        if (!old)
          return { error: `The dots at ${l.path} do not stand for anything. Write the value there.`, line }
        parts.push({ from: l.from, to: l.to, with: JSON.stringify(old.text) })
      }
      return { yaml: replaced(whole, parts) }
    },
    scrub(message, edited) {
      const typed = edited === undefined ? null : parse(edited)
      const more = typed && "doc" in typed ? secretsIn(typed.doc).map((l) => l.text) : []
      return without(message, [...secrets, ...more])
    },
  }
}

/** Long ones first, or a short one would leave the rest of a long one. */
const without = (text: string, secrets: string[]) =>
  [...secrets]
    .filter((s) => s !== "" && s !== DOTS)
    .sort((a, b) => b.length - a.length)
    .reduce((t, s) => t.split(s).join(DOTS), text)

export interface Change {
  path: string
  /** What people call it. */
  name: string
  /** `null`: it is a secret, and this is all that is told about it. */
  from: string | null
  to: string | null
  what: "changed" | "added" | "removed"
}

/** Lists in one piece; a list of blocks is compared block by block. */
function flat(value: unknown, path = "", out: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(value) && !value.some((v) => v !== null && typeof v === "object")) out[path] = value
  else if (value !== null && typeof value === "object")
    for (const [k, v] of Object.entries(value)) flat(v, path ? `${path}.${k}` : k, out)
  else out[path] = value
  return out
}

function nameOf(path: string): string {
  const key = settingOf(path)
  const title = key ? SETTINGS[key].title : null
  const screen = /^screens\.(\d+)/.exec(path)
  if (screen) {
    const role = /\.roles\b/.test(path)
    return `Screen ${Number(screen[1]) + 1}: ${(role ? "widgets" : (title ?? path.split(".").at(-1)!)).toLowerCase()}`
  }
  return title ?? path
}

const said = (v: unknown): string => {
  if (v === undefined || v === null || v === "") return "Empty"
  if (v === true) return "On"
  if (v === false) return "Off"
  if (Array.isArray(v)) return v.length ? v.join(", ") : "Empty"
  return String(v)
}

/** A widget with a time of its own is `{role, secs}`; for people it is one thing. */
function roles(config: unknown): unknown {
  const screens = getAt(config, "screens")
  if (!Array.isArray(screens)) return config
  const named = screens.map((s) => {
    const list = getAt(s, "roles")
    return Array.isArray(list)
      ? {
          ...(s as object),
          roles: list.map((r) =>
            typeof r === "object" && r !== null ? `${getAt(r, "role")} (${getAt(r, "secs")} s)` : String(r)
          ),
        }
      : s
  })
  return { ...(config as object), screens: named }
}

const SCREEN: Record<string, unknown> = { cycle_secs: 15, rotate: 0, hflip: false, hz: 50_000_000 }

/** What another file would change, for a look before it is saved. Null when one of them is not YAML. */
export function changesBetween(before: string, after: string): Change[] | null {
  const [old, next] = [parse(before), parse(after)]
  if ("error" in old || "error" in next) return null
  const all = ({ doc }: { doc: Document }) => {
    const values = flat(roles(doc.toJS()))
    for (const l of leaves(doc)) if (isSecret(l.path)) values[l.path] = l.text
    return values
  }
  const [a, b] = [all(old), all(next)]
  /** What the Pi takes when the file leaves it out. A screen that is not there has nothing. */
  const known = (path: string, file: Record<string, unknown>) => {
    const [, screen, own] = /^(screens\.\d+\.)(.+)$/.exec(path) ?? []
    if (screen) return Object.keys(file).some((p) => p.startsWith(screen)) ? SCREEN[own] : undefined
    if (path === "web.enabled") return true
    const key = settingOf(path)
    return key ? SETTINGS[key].def : undefined
  }
  const out: Change[] = []
  for (const path of new Set([...Object.keys(a), ...Object.keys(b)])) {
    // what is left out has its default
    const [from, to] = [a[path] ?? known(path, a), b[path] ?? known(path, b)]
    if (said(from) === said(to)) continue
    const secret = isSecret(path)
    out.push({
      path,
      name: nameOf(path),
      from: secret ? null : said(from),
      to: secret ? null : said(to),
      what: said(from) === "Empty" ? "added" : said(to) === "Empty" ? "removed" : "changed",
    })
  }
  return out
}
