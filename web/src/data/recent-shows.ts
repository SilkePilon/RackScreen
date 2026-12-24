// The shows that played last, for Quick play. The Pi does not keep them, so
// this browser does.

const KEY = "rackscreen-recent-shows"
const KEEP = 6

function read(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]")
    return Array.isArray(list) ? list.filter((id) => typeof id === "string") : []
  } catch {
    return []
  }
}

/** Newest first. */
export const recentShows = read

export function rememberShow(id: string) {
  const list = read()
  if (list[0] === id) return
  try {
    localStorage.setItem(KEY, JSON.stringify([id, ...list.filter((x) => x !== id)].slice(0, KEEP)))
  } catch {
    // private windows may refuse; the order is then that of the rotation
  }
}

/** The shows to offer: the last played first, then the rotation, then what is not in it. */
export function quickShows(all: string[], rotation: string[] | undefined, recent: string[], count: number) {
  const known = new Set(all)
  return [...new Set([...recent, ...(rotation ?? all), ...all])].filter((id) => known.has(id)).slice(0, count)
}
