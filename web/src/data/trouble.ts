// Why a widget has nothing to show, in a sentence for people, and where that
// can be put right.

import { placeOf, sourceInfo, type Widget } from "./catalog"
import type { GifStatus, HaEntityCfg, LinkStatus, SourceStatus, Status } from "./types"

export interface Action {
  label: string
  to: string
}

/** The widgets that go without data when one link of a source with several is down. */
const NEEDS_LINK: Record<string, string[]> = {
  Prometheus: [
    "cpu",
    "mem",
    "thermal",
    "storage",
    "net",
    "traffic",
    "restarts",
    "uptime",
    "fans",
    "load",
    "health",
  ],
  "Argo CD": ["deploys"],
  Weather: ["weather", "wind", "aqi"],
  Rain: ["rain"],
}
const LINKS_OF: Partial<Record<SourceStatus["id"], string[]>> = {
  kubernetes: ["Kubernetes", "Prometheus", "Argo CD"],
  weather: ["Weather", "Rain"],
}

/** The entities that Home Assistant does not have, from the problem of the source. */
export function lostEntities(problem: string | null, entities: HaEntityCfg[]): HaEntityCfg[] {
  const id = /has no entity ([a-z0-9_]+\.[a-z0-9_]+)/.exec(problem ?? "")?.[1]
  return entities.filter((e) => e.entity === id)
}

/** Which of its widgets a source in trouble leaves without data. */
export function hit(
  source: SourceStatus,
  links: LinkStatus[],
  entities: HaEntityCfg[]
): (role: string) => boolean {
  const lost = source.id === "homeassistant" ? lostEntities(source.problem, entities) : []
  if (lost.length > 0) return (role) => lost.some((e) => role === `ha:${e.name}`)
  const own = LINKS_OF[source.id]
  if (!own || source.detail === "Not complete") return () => true
  const down = links.filter((l) => l.state === "down" && own.includes(l.name))
  if (down.length === 0) return source.id === "weather" ? (role) => role === "iss" : () => true
  return (role) => down.some((l) => NEEDS_LINK[l.name]?.includes(role) ?? true)
}

export function actionFor(source: SourceStatus): Action {
  const place = source.field ? placeOf(source.field) : null
  const to = place
    ? `${place.page}#${place.anchor}`
    : source.id === "ups"
      ? "/power"
      : `/sources/${source.id}`
  return { label: to.startsWith("/power") ? "Open Power" : `Fix ${source.name}`, to }
}

export const reasonOf = (s: SourceStatus) =>
  [s.problem ?? `${s.name} does not answer.`, s.fix].filter(Boolean).join(" ")

export const gifProblem = ({ error }: Pick<GifStatus, "error">): { text: string; action: Action } => ({
  text: `${error ?? "The link gives no picture"}. Remove the GIF, or save it again with another link.`,
  action: { label: "Open Shows", to: "/shows#gifs" },
})

export interface Lack {
  /** The rack passes it for now. Without this it does come on the screen, but empty. */
  passed: boolean
  text: string
  action: Action
}

const NOTHING = "It has nothing to show at this moment."

/** What keeps one widget from showing something now; null when nothing does. */
export function lackOf(
  widget: Widget,
  sources: SourceStatus[] | undefined,
  status: Pick<Status, "links" | "gifs"> | undefined,
  entities: HaEntityCfg[] = []
): Lack | null {
  const { id, needs, source: from } = widget
  const passed = !widget.available
  if (id.startsWith("gif:")) {
    const gif = status?.gifs.find((g) => `gif:${g.name}` === id)
    if (gif?.state === "error") return { passed, ...gifProblem(gif) }
    return passed
      ? { passed, text: widget.reason ?? NOTHING, action: { label: "Open Shows", to: "/shows#gifs" } }
      : null
  }
  const { name } = sourceInfo(from)
  if (needs !== null)
    return {
      passed,
      text: `It needs ${name}, which is not set up yet.`,
      action: { label: `Set up ${name}`, to: `/sources/${from}` },
    }
  const source = sources?.find((s) => s.id === from)
  if (source?.state === "attention" && hit(source, status?.links ?? [], entities)(id))
    return { passed, text: reasonOf(source), action: actionFor(source) }
  if (!passed) return null
  return {
    passed,
    text: widget.reason ?? NOTHING,
    action: { label: `Open ${name}`, to: `/sources/${from}` },
  }
}
