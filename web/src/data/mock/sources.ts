// `GET /api/sources` of the mock, by the rules of crates/web/src/sources.rs.

import { sources } from "../catalog"
import type { Config, RoleInfo, SourceId, SourceState, SourceStatus } from "../types"

type Answer = [state: SourceState, detail: string, age?: number]
type Trouble = Pick<SourceStatus, "problem" | "fix" | "field"> & { detail: string }

const OFF: Answer = ["off", "Not set up"]

/** `trouble` names the sources that fail now. */
export function sourcesFor(
  cfg: Config,
  roles: RoleInfo[],
  isSet: (secret: string) => boolean,
  spotify: boolean,
  trouble: Partial<Record<SourceId, Trouble>>
): SourceStatus[] {
  const answer = (id: SourceId): Answer => {
    switch (id) {
      case "kubernetes":
        return ["connected", "7/7 nodes ready", 3]
      case "ups":
        return ["connected", "Battery at 100 %", 1]
      case "electricity":
        return cfg.electricity.enabled ? ["connected", "Last answer 2 min ago", 130] : OFF
      case "weather":
        return cfg.location.lat === null ? OFF : ["connected", "17 °C outside", 340]
      case "sen":
        return cfg.location.lat === null ? OFF : ["waiting", "Starts when a screen shows it"]
      case "downloads":
        return cfg.media.enabled ? ["connected", "Last answer 5 s ago", 5] : OFF
      case "jellyfin":
        return cfg.jellyfin.enabled && cfg.jellyfin.url ? ["connected", "Last answer 4 s ago", 4] : OFF
      case "spotify":
        if (!cfg.spotify.enabled) return OFF
        return spotify ? ["connected", "Last answer 2 s ago", 2] : ["waiting", "Waits for the first answer"]
      case "bambu":
        return cfg.bambu.enabled ? ["connected", "Last answer 1 s ago", 1] : OFF
      case "homeassistant":
        return cfg.homeassistant.enabled ? ["connected", "Last answer 9 s ago", 9] : OFF
      case "github":
        return cfg.github.enabled ? ["connected", "Last answer 40 s ago", 40] : OFF
      case "ai-models":
        return cfg.ai_models.enabled ? ["connected", "Last answer 3 h ago", 10_900] : OFF
      case "portwatch":
        return ["waiting", "Starts when a screen shows it"]
      case "gif-search":
        return isSet("gif_search.giphy_key") || isSet("gif_search.tenor_key")
          ? ["connected", "Connected"]
          : OFF
    }
  }
  return sources.map(({ id, name }) => {
    const [state, detail, age] = answer(id)
    const bad = trouble[id]
    return {
      id,
      name,
      state: bad ? "attention" : state,
      detail: bad?.detail ?? detail,
      age_secs: age ?? null,
      problem: bad?.problem ?? null,
      fix: bad?.fix ?? null,
      field: bad?.field ?? null,
      widgets: roles.filter((r) => r.source === id).map((r) => r.name),
    }
  })
}
