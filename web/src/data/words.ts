// Lists and times in words, the same on every page.

export const list = (items: (string | number)[]): string =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : String(items[0] ?? "")

/** `45 s`, `12 min`, `1 h 20 min`: rounded, for what is not exact anyway. */
export function duration(secs: number): string {
  if (secs < 90) return `${Math.max(0, Math.round(secs))} s`
  const min = Math.round(secs / 60)
  if (min < 60) return `${min} min`
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`
}

/** `45 s`, `7 min 30 s`, `1 h 5 min`: to the second, for settings and what was measured. */
export function exact(secs: number): string {
  const all = Math.max(0, Math.round(secs))
  const parts = [
    [Math.floor(all / 3600), "h"],
    [Math.floor((all % 3600) / 60), "min"],
    [all % 60, "s"],
  ] as const
  return parts.flatMap(([n, unit]) => (n ? [`${n} ${unit}`] : [])).join(" ") || "0 s"
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
