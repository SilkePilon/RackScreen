// The status line of Home: what is wrong, in sentences for people, and where
// it can be put right.

import { sourceInfo, type Widget } from "@/data/catalog"
import type { RackScreen } from "@/data/rack"
import { actionFor, gifProblem, hit, reasonOf, type Action } from "@/data/trouble"
import type { HaEntityCfg, PowerStatus, SourceStatus, Status, Tile } from "@/data/types"

export interface Trouble {
  id: string
  title: string
  text: string
  /** The place that fixes it. */
  action: Action | null
}
export interface Health {
  /** What is wrong on the screens, the worst first. */
  troubles: Trouble[]
  /** What fails without being on a screen. */
  aside: Trouble[]
  /** One calm sentence, for when there are no troubles. */
  line: string
}

export interface Input {
  sources: SourceStatus[]
  screens: RackScreen[]
  widgetOf: (role: string) => Widget
  status: Status | undefined
  power: PowerStatus | undefined
  /** The entities of Home Assistant. */
  entities?: HaEntityCfg[]
}

export const list = (items: (string | number)[]): string =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
    : String(items[0] ?? "")

/** `45 s`, `12 min`, `1 h 20 min`. */
export function duration(secs: number): string {
  if (secs < 90) return `${Math.max(0, Math.round(secs))} s`
  const min = Math.round(secs / 60)
  if (min < 60) return `${min} min`
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`
}

/** "CPU and Watts on Screen 1", "Rain on Screens 2 and 3", "5 widgets". */
function where(roles: string[], { screens, widgetOf }: Input): { text: string; many: boolean } {
  const on = screens.filter((s) => s.entries.some((e) => roles.includes(e.role)))
  const names = list(roles.map((r) => widgetOf(r).name))
  if (roles.length > 1 && (on.length > 1 || roles.length > 2))
    return { text: `${roles.length} widgets`, many: true }
  const place = `${on.length > 1 ? "Screens" : "Screen"} ${list(on.map((s) => s.index + 1))}`
  return { text: `${names} on ${place}`, many: roles.length > 1 }
}

function outage(power: PowerStatus | undefined): Trouble | null {
  const action = { label: "Open Power", to: "/power" }
  if (!power) return null
  const { state, ups } = power
  if (state.state === "restore_failed")
    return {
      id: "power",
      title: "The apps did not come back after the outage",
      text: `${state.error.replace(/\.?$/, ".")} Start the restore again on the Power page.`,
      action,
    }
  if (!ups?.on_battery) return null
  const left =
    ups.runtime_secs !== null
      ? `The battery lasts about ${duration(ups.runtime_secs)}`
      : "The UPS keeps it on"
  const charge = ups.charge_pct !== null ? ` and is at ${Math.round(ups.charge_pct)}%` : ""
  const real = "kind" in state && state.kind === "real"
  const plan =
    real || power.mode === "armed"
      ? real
        ? " The rack is shutting down now."
        : " The rack shuts down by itself before it is empty."
      : " The rack does not shut down by itself: automatic shutdown is not armed."
  return {
    id: "power",
    title: "The power is out, the rack runs on its battery",
    text: `${left}${charge}.${plan}`,
    action,
  }
}

const tile = (tiles: Tile[], key: string) => tiles.find((t) => t.key === key)

/** What the cluster itself has to say, in a few words each. */
function remarks(tiles: Tile[]): string[] {
  const said: string[] = []
  const nodes = tile(tiles, "nodes")
  const [ready, total] = (nodes?.value ?? "").split("/").map(Number)
  if (total > ready)
    said.push(total - ready === 1 ? "1 node is not ready" : `${total - ready} nodes are not ready`)
  const alerts = Number(tile(tiles, "alerts")?.value ?? 0)
  if (alerts > 0) said.push(alerts === 1 ? "1 alert is firing" : `${alerts} alerts are firing`)
  const temp = tile(tiles, "temp")
  if (temp?.tone === "bad") said.push(`the hottest node is at ${temp.value}\u00a0°C`)
  return said
}

function lineOf(aside: SourceStatus[], tiles: Tile[]): string {
  const said = remarks(tiles)
  const offline =
    aside.length === 0
      ? []
      : aside.length > 2
        ? [`${aside.length} sources need attention`]
        : aside.every((s) => s.detail !== "Not complete")
          ? [`${list(aside.map((s) => s.name))} ${aside.length > 1 ? "are" : "is"} offline`]
          : [`${list(aside.map((s) => s.name))} ${aside.length > 1 ? "need" : "needs"} attention`]
  if (said.length === 0)
    return offline.length ? `Everything on the rack is running, ${offline[0]}` : "Everything is running"
  const all = [...said, ...offline]
  return `The screens are running, ${all.length > 2 ? `${all.length} things need attention` : list(all)}`
}

export function healthOf(input: Input): Health {
  const { sources, screens, widgetOf, status, power } = input
  const roles = [...new Set(screens.flatMap((s) => s.entries.map((e) => e.role)))]
  const troubles: Trouble[] = []
  const quiet: SourceStatus[] = []
  const out = outage(power)
  if (out) troubles.push(out)

  for (const source of sources) {
    const own = roles.filter((r) => widgetOf(r).source === source.id && !r.startsWith("gif:"))
    const bare = own.filter((r) => widgetOf(r).needs !== null)
    if (source.state === "attention") {
      const without = own.filter(hit(source, status?.links ?? [], input.entities ?? []))
      if (without.length === 0) quiet.push(source)
      else {
        const { text, many } = where(without, input)
        troubles.push({
          id: source.id,
          title: `${text} ${many ? "have" : "has"} no data`,
          text: reasonOf(source),
          action: actionFor(source),
        })
      }
    } else if (bare.length > 0) {
      const { text, many } = where(bare, input)
      const { name } = sourceInfo(source.id)
      troubles.push({
        id: source.id,
        title: `${text} ${many ? "are" : "is"} not set up`,
        text: `${name} has what ${many ? "they need" : "it needs"}.`,
        action: { label: `Set up ${name}`, to: `/sources/${source.id}` },
      })
    }
  }
  for (const gif of status?.gifs ?? []) {
    const role = `gif:${gif.name}`
    if (gif.state !== "error" || !roles.includes(role)) continue
    troubles.push({
      id: role,
      title: `${where([role], input).text} does not load`,
      ...gifProblem(gif),
    })
  }
  return {
    troubles,
    aside: quiet.map((s) => ({
      id: s.id,
      title: s.name,
      text: reasonOf(s),
      action: actionFor(s),
    })),
    line: lineOf(quiet, status?.tiles ?? []),
  }
}
