// Read and immutably write nested values by dotted path ("screens.0.roles"),
// and compare them the way the server does.

export type Path = string

export function getAt(obj: unknown, path: Path): unknown {
  let cur: unknown = obj
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

export function setAt<T>(obj: T, path: Path, value: unknown): T {
  const keys = path.split(".")
  const write = (node: unknown, i: number): unknown => {
    const copy = (Array.isArray(node) ? [...node] : { ...(node as object | null) }) as Record<string, unknown>
    copy[keys[i]] = i === keys.length - 1 ? value : write(copy[keys[i]], i + 1)
    return copy
  }
  return write(obj, 0) as T
}

/** One path is the other, or lies in it. */
export const overlaps = (a: Path, b: Path) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)

/**
 * Equal for the config, by the rules of `same` in crates/web/src/config_patch.rs:
 * numbers as `f32`, and a field that is left out is the same as an empty one.
 */
export function same(a: unknown, b: unknown): boolean {
  if (a === b || (isEmpty(a) && isEmpty(b))) return true
  if (typeof a === "number" && typeof b === "number") return Math.fround(a) === Math.fround(b)
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]))
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return [...Object.keys(x), ...Object.keys(y)].every((k) => same(x[k], y[k]))
}
