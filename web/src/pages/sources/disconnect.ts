// What Disconnect does to the settings of a source, and what stops with it.

import { sourceInfo, SWITCHES } from "@/data/catalog"
import { getAt, same } from "@/data/path"
import { entryRole } from "@/data/roles"
import { SETTINGS, type SettingPath } from "@/data/settings"
import type { Config, SourceId } from "@/data/types"

type Set = Record<string, unknown>

/** Some sources are their settings: without the location there is no weather to switch off. */
export const ONLY_CLEARS: SourceId[] = ["weather", "gif-search"]
/** Nothing to disconnect: they are part of the rack, or have no settings. */
const FIXED: SourceId[] = ["kubernetes", "ups", "sen", "portwatch"]
export const canDisconnect = (id: SourceId) => !FIXED.includes(id)

/** The settings that belong to one place or account. The rest is taste, and stays. */
const OWN: Partial<Record<SourceId, SettingPath[]>> = {
  electricity: ["electricity.token"],
  downloads: [
    "media.radarr.api_key",
    "media.sonarr.api_key",
    "media.lidarr.api_key",
    "qbittorrent.user",
    "qbittorrent.pass",
  ],
  jellyfin: ["jellyfin.url", "jellyfin.api_key"],
  spotify: ["spotify.client_id"],
  bambu: ["bambu.host", "bambu.serial", "bambu.access_code"],
  homeassistant: ["homeassistant.url", "homeassistant.token"],
  github: ["github.token"],
  "ai-models": ["ai_models.api_key"],
  "gif-search": ["gif_search.giphy_key", "gif_search.tenor_key"],
}

export function disconnected(id: SourceId, clear: boolean): Set {
  if (id === "weather")
    return {
      "location.lat": null,
      "location.lon": null,
      "weather.enabled": false,
      "rain.enabled": false,
      "iss.enabled": false,
    }
  const off: SettingPath[] =
    id === "downloads" ? ["media.enabled", "qbittorrent.enabled"] : SWITCHES[id] ? [SWITCHES[id]] : []
  return Object.fromEntries([
    ...off.map((path) => [path, false]),
    ...(clear || ONLY_CLEARS.includes(id) ? (OWN[id] ?? []).map((path) => [path, ""]) : []),
  ])
}

/** The widgets of a list that are in a loop, with their screens (0-based). */
export function onScreens(roles: string[], config: Config): { role: string; screens: number[] }[] {
  return roles.flatMap((role) => {
    const screens = config.screens.flatMap((s, i) => (s.roles.some((r) => entryRole(r) === role) ? [i] : []))
    return screens.length ? [{ role, screens }] : []
  })
}

/** "Screen 2", "Screens 1 and 3" */
export function screenNames(screens: number[]): string {
  const n = screens.map((i) => i + 1)
  if (n.length < 2) return `Screen ${n[0]}`
  return `Screens ${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`
}

/** Matters of taste with a default, that can go back to it together. */
const TASTE: SettingPath[] = [
  "prometheus.ignore_alerts",
  "sen.fps",
  "iss.min_elevation",
  "ai_models.page_secs",
]

/** The change that puts the finer settings of a source back; empty when they are. */
export function toDefaults(id: SourceId, config: Config): Set {
  return Object.fromEntries(
    sourceInfo(id)
      .fields.filter((f) => f.more || TASTE.includes(f.path))
      .map((f) => [f.path, SETTINGS[f.path].def] as const)
      .filter(([path, def]) => def !== undefined && !same(getAt(config, path), def))
  )
}
