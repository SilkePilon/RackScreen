// `GET /api/sources` of the mock, by the rules of crates/web/src/sources.rs. A
// key or password "wrong" is refused, an address with "nowhere" in it does not
// answer, and a source takes a moment after a change of its settings.

import { sources } from "../catalog"
import { entryRole } from "../roles"
import type { Config, RoleInfo, SecretPath, SourceId, SourceStatus } from "../types"
import { mockHas } from "./switches"

type Trouble = [problem: string, fix: string, field: string | null]
type Setup = "off" | "ready" | Trouble

export interface Pi {
  config: Config
  roles: RoleInfo[]
  secret: (path: SecretPath) => string
  spotify: boolean
  bambu: boolean
}

const WAIT_MS = 1500
const LOCATION: [fix: string, field: string] = ["Set the location of your rack.", "location.lat"]
/** In Home Assistant of the mock; anything else is not there. */
export const STATES: Record<string, [name: string, state: string, unit: string | null]> = {
  "sensor.living_room_temperature": ["Living room temperature", "21.4", "°C"],
  "sensor.living_room_humidity": ["Living room humidity", "48", "%"],
  "sensor.washing_machine_power": ["Washing machine", "412", "W"],
  "light.desk": ["Desk lamp", "on", null],
  "lock.front_door": ["Front door", "locked", null],
}

const first = (...checks: [ok: boolean, ...Trouble][]): Setup => {
  const bad = checks.find(([ok]) => !ok)
  return bad ? [bad[1], bad[2], bad[3]] : "ready"
}

function setup(id: SourceId, { config: c, secret }: Pi): Setup {
  const located = c.location.lat !== null
  const shows = (role: string) => c.screens.some((s) => s.roles.some((r) => entryRole(r) === role))
  const keyed = (["radarr", "sonarr", "lidarr"] as const).some((a) => secret(`media.${a}.api_key`))
  switch (id) {
    case "kubernetes":
      return first([
        !!c.k8s.kubeconfig.trim(),
        "There is no kubeconfig.",
        "Fill in the path of the kubeconfig.",
        "k8s.kubeconfig",
      ])
    case "ups":
    case "portwatch":
      return "ready"
    case "electricity":
      if (!c.electricity.enabled) return "off"
      return first(
        [
          !!secret("electricity.token"),
          "The Electricity Maps token is missing.",
          "Paste your token.",
          "electricity.token",
        ],
        [
          !!c.electricity.zone,
          "The electricity zone is missing.",
          "Fill in your zone, for example NL.",
          "electricity.zone",
        ]
      )
    case "weather":
      if (located) return "ready"
      return c.weather.enabled || c.rain.enabled || c.iss.enabled
        ? ["The location is missing.", ...LOCATION]
        : "off"
    case "sen": {
      const need = first(
        [located, "Without a location, Sen cannot tell when the ISS is in daylight.", ...LOCATION],
        [
          c.iss.enabled,
          "Without the ISS, Sen cannot tell when it is in daylight.",
          "Switch the ISS on.",
          "iss.enabled",
        ]
      )
      return need !== "ready" && !shows("sen") ? "off" : need
    }
    case "downloads":
      // a fresh cluster has no qBittorrent, and nobody asked for it
      if ((c.qbittorrent.enabled && !mockHas("empty")) || (c.media.enabled && keyed)) return "ready"
      if (!c.media.enabled) return "off"
      return [
        "There is no API key for Radarr, Sonarr or Lidarr.",
        "Paste the API key of at least one of them.",
        "media.radarr.api_key",
      ]
    case "jellyfin":
      if (!c.jellyfin.enabled) return "off"
      return first(
        [
          !!c.jellyfin.url,
          "The address of Jellyfin is missing.",
          "Fill in the address, for example http://192.168.1.10:8096.",
          "jellyfin.url",
        ],
        [
          !!secret("jellyfin.api_key"),
          "The Jellyfin API key is missing.",
          "Make a key in the Jellyfin dashboard and paste it.",
          "jellyfin.api_key",
        ]
      )
    case "spotify":
      if (!c.spotify.enabled) return "off"
      return first([
        !!c.spotify.client_id,
        "The Spotify client ID is missing.",
        "Paste the client ID of your Spotify app.",
        "spotify.client_id",
      ])
    case "bambu": {
      if (!c.bambu.enabled) return "off"
      const cloud = c.bambu.mode === "cloud"
      return first(
        [
          cloud || !!c.bambu.host,
          "The address of the printer is missing.",
          "Fill in the IP address from the printer's screen.",
          "bambu.host",
        ],
        [
          !!c.bambu.serial,
          "The serial number of the printer is missing.",
          "Fill in the serial number from the printer's screen.",
          "bambu.serial",
        ],
        [
          cloud || !!secret("bambu.access_code"),
          "The access code of the printer is missing.",
          "Fill in the access code from the printer's screen.",
          "bambu.access_code",
        ]
      )
    }
    case "homeassistant":
      if (!c.homeassistant.enabled) return "off"
      return first(
        [
          !!c.homeassistant.url,
          "The address of Home Assistant is missing.",
          "Fill in the address, for example http://homeassistant.local:8123.",
          "homeassistant.url",
        ],
        [
          !!secret("homeassistant.token"),
          "The Home Assistant token is missing.",
          "Make a long-lived access token in your profile and paste it.",
          "homeassistant.token",
        ]
      )
    case "github":
      if (!c.github.enabled) return "off"
      return first([
        !!secret("github.token"),
        "The GitHub token is missing.",
        "Make a token on GitHub and paste it.",
        "github.token",
      ])
    case "ai-models":
      if (!c.ai_models.enabled) return "off"
      return first([
        !!secret("ai_models.api_key"),
        "The Artificial Analysis key is missing.",
        "Paste your API key.",
        "ai_models.api_key",
      ])
    case "gif-search":
      return secret("gif_search.giphy_key") || secret("gif_search.tenor_key") ? "ready" : "off"
  }
}

const nowhere = (address: string) => address.includes("nowhere")

/** What fails now, once the settings are complete. */
function failing(id: SourceId, { config: c, secret, spotify, bambu }: Pi): Trouble | null {
  switch (id) {
    case "kubernetes":
      return c.argocd.enabled && mockHas("trouble")
        ? [
            "The cluster has no Argo CD applications.",
            "Switch Argo CD off if the cluster does not have it.",
            "argocd.enabled",
          ]
        : null
    case "electricity":
      return secret("electricity.token") === "wrong"
        ? ["Electricity Maps refuses the token.", "Check the token.", "electricity.token"]
        : null
    case "jellyfin":
      if (secret("jellyfin.api_key") === "wrong")
        return ["Jellyfin refuses the API key.", "Check the API key.", "jellyfin.api_key"]
      return nowhere(c.jellyfin.url)
        ? [
            `Jellyfin does not answer at ${c.jellyfin.url}.`,
            "Check that Jellyfin is on and the address is right.",
            "jellyfin.url",
          ]
        : null
    case "spotify":
      return spotify ? null : ["RackScreen is not logged in to Spotify.", "Log in to Spotify again.", null]
    case "bambu":
      if (c.bambu.mode === "cloud")
        return bambu
          ? null
          : ["RackScreen is not logged in to Bambu Lab.", "Log in to Bambu Lab again.", null]
      if (secret("bambu.access_code") === "wrong")
        return [
          "The printer refuses the access code.",
          "Check the access code on the printer's screen.",
          "bambu.access_code",
        ]
      return nowhere(c.bambu.host) || (mockHas("attention") && c.bambu.host === "192.168.1.50")
        ? [
            `The printer does not answer at ${c.bambu.host}.`,
            "Check that the printer is on and in the same network.",
            "bambu.host",
          ]
        : null
    case "homeassistant": {
      if (secret("homeassistant.token") === "wrong")
        return [
          "Home Assistant refuses the access token.",
          "Make a new long-lived access token in your profile and paste it.",
          "homeassistant.token",
        ]
      if (nowhere(c.homeassistant.url))
        return [
          `Home Assistant does not answer at ${c.homeassistant.url}.`,
          "Check that Home Assistant is on and the address is right.",
          "homeassistant.url",
        ]
      const gone = c.homeassistant.entities?.find((e) => !(e.entity in STATES))
      return gone
        ? [
            `Home Assistant has no entity ${gone.entity}.`,
            "Check the entity ID, or remove the entity.",
            "homeassistant.entities",
          ]
        : null
    }
    case "github":
      return secret("github.token") === "wrong"
        ? ["GitHub refuses the token.", "Check that the token is valid and not expired.", "github.token"]
        : null
    case "ai-models":
      return secret("ai_models.api_key") === "wrong"
        ? ["Artificial Analysis refuses the API key.", "Check the API key.", "ai_models.api_key"]
        : null
    default:
      return null
  }
}

const GOOD: Partial<Record<SourceId, [detail: string, age: number]>> = {
  kubernetes: ["7/7 nodes ready", 3],
  ups: ["Battery at 100 %", 1],
  electricity: ["Last answer 2 min ago", 130],
  weather: ["17 °C outside", 340],
  downloads: ["Last answer 5 s ago", 5],
  jellyfin: ["Last answer 4 s ago", 4],
  spotify: ["Last answer 2 s ago", 2],
  bambu: ["Last answer 1 s ago", 1],
  homeassistant: ["Last answer 9 s ago", 9],
  github: ["Last answer 40 s ago", 40],
  "ai-models": ["Last answer 3 h ago", 10_900],
}

/** The settings of each source as they were, and since when. */
const seen = new Map<SourceId, { settings: string; since: number }>()

function changedAt(id: SourceId, pi: Pi): number {
  const block = sources.find((s) => s.id === id)!.fields.map((f) => f.path.split(".")[0] as keyof Config)
  const settings = JSON.stringify([
    [...new Set(block)].map((b) => pi.config[b]),
    sources
      .find((s) => s.id === id)!
      .fields.filter((f) => f.kind === "secret")
      .map((f) => pi.secret(f.path as SecretPath)),
    id === "spotify" && pi.spotify,
    id === "bambu" && pi.bambu,
  ])
  const last = seen.get(id)
  if (last?.settings === settings) return last.since
  const since = last ? performance.now() : -Infinity
  seen.set(id, { settings, since })
  return since
}

export function sourcesFor(pi: Pi): SourceStatus[] {
  const { config, roles } = pi
  const waiting = (id: SourceId): string | null => {
    if (id === "sen") return "Starts when a screen shows it"
    if (id === "portwatch") return "Starts when a screen shows it"
    if (id === "homeassistant" && !config.homeassistant.entities?.length) return "Add an entity to show it"
    return performance.now() - changedAt(id, pi) < WAIT_MS ? "Waits for the first answer" : null
  }
  return sources.map(({ id, name }) => {
    const ready = setup(id, pi)
    const bad = typeof ready === "string" ? null : ready
    const status: SourceStatus = {
      id,
      name,
      state: "off",
      detail: "Not set up",
      age_secs: null,
      problem: null,
      fix: null,
      field: null,
      widgets: roles.filter((r) => r.source === id).map((r) => r.name),
    }
    const attention = ([problem, fix, field]: Trouble, detail: string, age_secs: number | null) => ({
      ...status,
      state: "attention" as const,
      detail,
      age_secs,
      problem,
      fix,
      field,
    })
    const wait = ready === "off" ? null : waiting(id)
    if (bad) return attention(bad, "Not complete", null)
    if (ready === "off") return status
    if (wait) return { ...status, state: "waiting", detail: wait }
    const fails = failing(id, pi)
    if (fails) return attention(fails, "Last answer 4 min ago", 250)
    const [detail, age] = GOOD[id] ?? ["Connected", null]
    return { ...status, state: "connected", detail, age_secs: age }
  })
}
