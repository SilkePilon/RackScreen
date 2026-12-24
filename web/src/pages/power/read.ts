// What was typed, as the Pi wants it, or what is wrong with it.

import type { Checked } from "@/components/Field/Field"

const UNIT: Record<string, number> = { h: 3600, m: 60, s: 1 }

/** "8 min", "7 min 30 s", "7:30", "90s", "1 h". A bare number is in `bare`, if that is clear. Null: not a time. */
export function readTime(text: string, bare: "min" | "s" | null): number | null {
  const t = text.trim().toLowerCase()
  if (/^\d+$/.test(t)) return bare && Number(t) * (bare === "min" ? 60 : 1)
  const clock = /^(\d+):([0-5]\d)$/.exec(t)
  if (clock) return Number(clock[1]) * 60 + Number(clock[2])
  const part = /^(\d+(?:[.,]\d+)?)\s*(h|hours?|m|mins?|minutes?|s|secs?|seconds?)(?=[\s\d]|$)\s*/
  let rest = t
  let secs = 0
  let smallest = Infinity
  while (rest) {
    const m = part.exec(rest)
    const unit = m && UNIT[m[2][0]]
    // each unit once, the large one first
    if (!m || !unit || unit >= smallest) return null
    smallest = unit
    secs += Number(m[1].replace(",", ".")) * unit
    rest = rest.slice(m[0].length)
  }
  return t ? Math.round(secs) : null
}

export function within(text: string, min: number, max: number): Checked {
  const t = text.trim().replace(/\s*%$/, "")
  if (!/^\d+$/.test(t)) return { error: "Write a whole number." }
  const n = Number(t)
  return n < min || n > max ? { error: `Between ${min} and ${max}.` } : { value: n }
}

const V4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
export const isIp = (t: string) => V4.test(t) || (/^[\da-f:]+$/i.test(t) && /:.*:/.test(t) && !/:::/.test(t))

export function readIp(text: string, optional = false): Checked {
  const t = text.trim()
  if (!t && optional) return { value: "" }
  return isIp(t) ? { value: t } : { error: "Write an IP address, such as 192.168.1.20." }
}
/** Something without spaces that may not be empty. */
export function readName(text: string, what: string): Checked {
  const t = text.trim()
  if (!t) return { error: `Fill in ${what}.` }
  return /\s/.test(t) ? { error: "No spaces." } : { value: t }
}

const NAME = "[a-z0-9]([a-z0-9.-]*[a-z0-9])?"
const NAMESPACE = new RegExp(`^${NAME}$`)
const APP = new RegExp(`^${NAME}/(\\*|(Deployment|StatefulSet)/${NAME})$`)

/** A namespace, or `namespace/*` or `namespace/Deployment/name`. */
export function readApp(text: string, list: string[], namespace: boolean): Checked {
  const t = text.trim()
  if (list.includes(t)) return { error: `${t} is in the list already.` }
  if (namespace)
    return NAMESPACE.test(t) ? { value: t } : { error: "Write the name of a namespace, such as media." }
  return APP.test(t)
    ? { value: t }
    : { error: "Write media/* for a namespace, or media/Deployment/sonarr or media/StatefulSet/db." }
}
