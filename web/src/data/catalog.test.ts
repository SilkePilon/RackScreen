import { describe, expect, it } from "vitest"

import { placeOf, places, sources, widgets } from "./catalog"
import { defaultConfig, rolesFor } from "./mock/config"
import { SETTINGS, type SettingPath } from "./settings"
import { SECRET_PATHS, type SourceId } from "./types"

const files = Object.keys(import.meta.glob("/public/**/*"))
const config = defaultConfig()
const all = widgets(
  rolesFor(config, () => true),
  config.gifs
)

describe("widgets", () => {
  it("each have a source, a name and a picture", () => {
    const ids = sources.map((s) => s.id)
    for (const w of all) {
      expect(ids, w.id).toContain(w.source)
      expect(w.name, w.id).not.toBe("")
      expect(w.color, w.id).toMatch(/^#[0-9a-f]{6}$/i)
      if (w.picture.startsWith("https://")) continue
      expect(files).toContain(`/public${w.picture}`)
    }
  })

  it("name entities and GIFs after what they are", () => {
    const by = (id: string) => all.find((w) => w.id === id)
    expect(by("ha:living-temp")).toMatchObject({ name: "Living room", category: "Home" })
    expect(by("gif:party")).toMatchObject({ name: "party", source: "gif-search" })
    expect(by("gif:party")?.picture).toBe("https://i.giphy.com/l3q2zVr6cu95nF6O4.gif")
    expect(by("gif:nod")?.picture).toBe("/gif.svg")
    expect(by("sen")).toMatchObject({ available: false, reason: "Sen shows the day side of the Earth only." })
  })

  it("take a widget they do not know from the API", () => {
    const [w] = widgets([
      { ...rolesFor(config, () => true)[0], name: "new", title: "New", description: "Fresh." },
    ])
    expect(w).toMatchObject({ name: "New", about: "Fresh.", picture: "/roles/new.webp" })
  })
})

describe("settings", () => {
  const keys = Object.keys(SETTINGS) as SettingPath[]

  it("each have a place", () => {
    expect(keys.filter((k) => !places[k])).toEqual([])
    expect(Object.keys(places).filter((k) => !(k in SETTINGS))).toEqual([])
  })

  it("have an anchor of their own on their page, and a name of their own in search", () => {
    const spots = keys.map((k) => `${places[k].page}#${places[k].anchor}`)
    expect(new Set(spots).size).toBe(keys.length)
    const labels = keys.map((k) => places[k].label)
    expect(labels.filter((l, i) => labels.indexOf(l) !== i)).toEqual([])
  })

  it("are found by the path of a place in a list", () => {
    expect(placeOf("screens.2.hz")?.page).toBe("/settings/advanced/rendering")
    expect(placeOf("bambu.host")?.page).toBe("/sources/bambu")
    expect(placeOf("nope.nope")).toBeNull()
  })

  it("that are secret are never plain fields", () => {
    // one is on Settings, and the search of Tenor closed in June 2026
    const elsewhere = ["web.password", "gif_search.tenor_key"]
    const secret = sources.flatMap((s) =>
      s.fields.filter((f) => f.kind === "secret").map((f) => f.path as string)
    )
    expect(secret.sort()).toEqual(SECRET_PATHS.filter((p) => !elsewhere.includes(p)).sort())
  })

  // the paths that `GET /api/sources` names in `field`
  it.each<[SourceId, string]>([
    ["kubernetes", "k8s.kubeconfig"],
    ["kubernetes", "prometheus.service"],
    ["kubernetes", "argocd.enabled"],
    ["kubernetes", "argocd.namespace"],
    ["electricity", "electricity.token"],
    ["electricity", "electricity.zone"],
    ["weather", "location.lat"],
    ["weather", "iss.enabled"],
    ["downloads", "media.radarr.api_key"],
    ["downloads", "media.sonarr.service"],
    ["downloads", "qbittorrent.pass"],
    ["downloads", "qbittorrent.service"],
    ["jellyfin", "jellyfin.url"],
    ["spotify", "spotify.client_id"],
    ["bambu", "bambu.host"],
    ["bambu", "bambu.serial"],
    ["bambu", "bambu.access_code"],
    ["homeassistant", "homeassistant.entities"],
    ["homeassistant", "homeassistant.token"],
    ["github", "github.token"],
    ["ai-models", "ai_models.api_key"],
  ])("%s can fix %s in its own row", (id, path) => {
    expect(placeOf(path)?.page).toBe(`/sources/${id}`)
  })
})
