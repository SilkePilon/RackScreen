import { describe, expect, it } from "vitest"

import { sources as catalog } from "@/data/catalog"
import { defaultConfig } from "@/data/mock/config"
import type { SettingPath } from "@/data/settings"
import { lostEntities } from "@/data/trouble"
import type { Config, SourceId, SourceStatus } from "@/data/types"
import { check, checkEntry, missing, neededBy } from "./check"
import { canDisconnect, disconnected, onScreens, screenNames, toDefaults } from "./disconnect"
import { added, edited, freeName, nameProblem, onlyOn, rangeIn, removed } from "./entities"
import { bothIn, hasRain, locate, mapLink, readSpot, rounded } from "./location"
import { bambuRefusal, codeIn, daysLeft, pastedProblem, spotifyRefusal } from "./login"
import { DONE_MS, phaseOf, remember, stillTrying, type Memories } from "./phases"

const fields = new Map(catalog.flatMap((s) => s.fields.map((f) => [f.path as string, f])))
const typed = (path: SettingPath, text: string, needed = false) => check(fields.get(path)!, text, needed)

describe("what is typed", () => {
  it.each<[SettingPath, string, string | number]>([
    ["jellyfin.url", " 192.168.1.10:8096 ", "http://192.168.1.10:8096"],
    ["homeassistant.url", "https://ha.example.com", "https://ha.example.com"],
    ["homeassistant.url", "Http://homeassistant.local:8123", "http://homeassistant.local:8123"],
    ["homeassistant.url", "http://ha.lan:8123/lovelace/0?kiosk", "http://ha.lan:8123"],
    ["jellyfin.url", "http://nas:8096/web/#/home.html", "http://nas:8096"],
    ["jellyfin.url", "https://nas.example.com/jellyfin/web/index.html", "https://nas.example.com/jellyfin"],
    ["jellyfin.url", "https://nas.example.com/jellyfin", "https://nas.example.com/jellyfin"],
    ["bambu.host", "printer.local", "printer.local"],
    ["bambu.serial", "01p00a391800123", "01P00A391800123"],
    ["electricity.zone", "dk-dk1", "DK-DK1"],
    ["prometheus.service", "", "auto"],
    ["media.sonarr.service", "", "auto"],
    ["github.token", " abc ", "abc"],
    ["qbittorrent.pass", " two words ", " two words "],
    ["location.lat", "52,0907", 52.0907],
    ["prometheus.port", "9090", 9090],
    ["jellyfin.url", "", ""],
  ])("%s takes %j", (path, text, value) => {
    expect(typed(path, text)).toEqual({ value })
  })

  it.each<[SettingPath, string, RegExp]>([
    ["jellyfin.url", "ftp://nas", /starts with http/],
    ["jellyfin.url", "http://", /not an address/],
    ["bambu.host", "http://192.168.1.50", /Only the address itself/],
    ["bambu.host", "192.168.1", /four numbers/],
    ["bambu.host", "192.168.1.500", /four numbers/],
    ["bambu.serial", "01P-00", /letters and digits/],
    ["spotify.client_id", "abc def", /letters and digits/],
    ["electricity.zone", "Netherlands", /short code/],
    ["k8s.kubeconfig", "", /Fill in the path/],
    ["k8s.kubeconfig", "config.yaml", /starts with/],
    ["argocd.namespace", "Argo CD", /small letters/],
    ["qbittorrent.service", "", /cannot be empty/],
    ["github.token", "ab cd", /no spaces/],
    ["weather.poll_secs", "30", /Not less than 60 seconds/],
    ["prometheus.poll_secs", "0", /Not less than 1 second\./],
    ["prometheus.port", "70000", /from 1 to 65535/],
    ["prometheus.port", "90.5", /whole number/],
    ["location.lat", "north", /Fill in a number/],
  ])("%s refuses %j", (path, text, why) => {
    expect(typed(path, text)).toEqual({ error: expect.stringMatching(why) })
  })

  it("may be empty until the source needs it", () => {
    expect(typed("jellyfin.url", "", true)).toEqual({ error: "Fill in the address of Jellyfin." })
  })

  it("a repository may be pasted as its address", () => {
    const path = "github.ci_repos"
    expect(checkEntry(path, "https://github.com/a/b.git", [])).toEqual({ value: "a/b" })
    expect(checkEntry(path, "a/b", ["a/b"])).toEqual({ error: "It is in the list already." })
    expect(checkEntry(path, "just-a-name", [])).toHaveProperty("error")
  })

  it("the way to the printer decides what is missing", () => {
    const c = defaultConfig()
    const lan = { ...c, bambu: { ...c.bambu, host: "192.168.1.50" } }
    expect(missing(neededBy("bambu", lan), lan, { "bambu.access_code": false })).toEqual([
      "bambu.serial",
      "bambu.access_code",
    ])
    const cloud: Config = { ...c, bambu: { ...c.bambu, mode: "cloud", serial: "01P" } }
    expect(missing(neededBy("bambu", cloud), cloud, {})).toEqual([])
  })
})

describe("logins", () => {
  it.each<[string, RegExp, boolean]>([
    ["that code is not right", /not right/, false],
    ["that code expired; a new one is on its way", /new one is on its way/, false],
    ["too many wrong codes; log in with the password again", /^Too many/, true],
    ["log in with the password first (it expires after 10 min)", /took too long/, true],
    ["the login was refused: Incorrect account or password.", /email address or the password/, false],
    ["the login was refused: something new", /^The login was refused: something new\.$/, false],
  ])("Bambu Lab: %s", (message, text, over) => {
    expect(bambuRefusal(message)).toEqual({ text: expect.stringMatching(text), over })
  })

  it.each<[string, RegExp, boolean]>([
    ["start the login first (it expires after 10 min)", /too old/, true],
    ["that is not the address from the browser", /127\.0\.0\.1/, false],
    ["the address belongs to another login attempt; log in again", /earlier login/, true],
    ["the address has no code", /no login code/, false],
    ["Spotify said: access_denied", /choose Agree/, true],
  ])("Spotify: %s", (message, text, over) => {
    expect(spotifyRefusal(message)).toEqual({ text: expect.stringMatching(text), over })
  })

  it("an address from before the login is not sent", () => {
    expect(pastedProblem("https://accounts.spotify.com/authorize?x=1")).toMatch(/before you log in/)
    expect(pastedProblem(" ")).toMatch(/Paste/)
    expect(pastedProblem("http://127.0.0.1:8888/callback?code=a&state=b")).toBeNull()
  })

  it("codes lose what they were copied with", () => {
    expect(codeIn("123 456")).toBe("123456")
    expect(daysLeft(1_000_000 + 5 * 86_400 + 10, 1_000_000)).toBe(5)
    expect(daysLeft(1, 1_000_000)).toBe(0)
  })
})

describe("the location", () => {
  it("comes from two fields, or from a map in one", () => {
    expect(bothIn("52.0907, 5.1214")).toEqual({ lat: 52.0907, lon: 5.1214 })
    expect(bothIn("-33.86 151.2")).toEqual({ lat: -33.86, lon: 151.2 })
    expect(bothIn("52,0907")).toBeNull()
    expect(bothIn("152.1, 5.1")).toBeNull()
    expect(readSpot("52.1", "5,1").spot).toEqual({ lat: 52.1, lon: 5.1 })
    expect(readSpot("152.1", "")).toEqual({
      spot: null,
      lat: "A latitude is from -90 to 90.",
      lon: "Fill in the longitude too.",
    })
    expect(rounded({ latitude: 52.090736, longitude: 5.12142 })).toEqual({ lat: 52.0907, lon: 5.1214 })
    expect(mapLink({ lat: 1.5, lon: 2 })).toContain("#map=12/1.5/2")
  })

  it("the first one switches the sky on, with rain where there is a forecast", () => {
    const c = defaultConfig()
    const off = {
      ...c,
      weather: { ...c.weather, enabled: false },
      rain: { ...c.rain, enabled: false },
      iss: { ...c.iss, enabled: false },
    }
    const home = { lat: 52.1, lon: 5.1 }
    expect(hasRain(home)).toBe(true)
    expect(locate(home, off)).toMatchObject({ "weather.enabled": true, "rain.enabled": true })
    expect(locate({ lat: 40.7, lon: -74 }, off)).not.toHaveProperty(["rain.enabled"])
    expect(locate(home, c)).toEqual({ "location.lat": 52.1, "location.lon": 5.1 })
  })
})

describe("entities", () => {
  const config = (): Config => {
    const c = defaultConfig()
    c.screens[0].roles = ["cpu", { role: "ha:living-temp", secs: 20 }]
    c.screens[2].roles = ["ha:living-temp"]
    return c
  }
  const [entity] = config().homeassistant.entities!

  it("get a name that is free", () => {
    expect(freeName("sensor.living_room", [])).toBe("living-room")
    expect(freeName("Café é", ["cafe-e"])).toBe("cafe-e-2")
    expect(nameProblem("Living", [])).toMatch(/small letters/)
    expect(nameProblem("living-temp", [entity])).toMatch(/Another/)
  })

  it("take their loops along to a new name", () => {
    expect(edited(config(), "living-temp", { ...entity, name: "lounge" })).toEqual({
      "homeassistant.entities": [{ ...entity, name: "lounge" }],
      "screens.0.roles": ["cpu", { role: "ha:lounge", secs: 20 }],
      "screens.2.roles": ["ha:lounge"],
    })
    expect(Object.keys(edited(config(), "living-temp", { ...entity, unit: "K" }))).toEqual([
      "homeassistant.entities",
    ])
  })

  it("leave the loops when they go, but not an empty screen", () => {
    expect(onlyOn(config(), entity)).toEqual([2])
    expect(removed(config(), entity)).toMatchObject({
      "homeassistant.entities": [],
      "screens.0.roles": ["cpu"],
    })
    expect(added(config(), { name: "x", entity: "a.b" }, 0)).toMatchObject({
      "homeassistant.entities": [entity, { name: "x", entity: "a.b" }],
      "screens.0.roles": ["cpu", { role: "ha:living-temp", secs: 20 }, "ha:x"],
    })
  })

  it("have a ring with two ends or none", () => {
    expect(rangeIn("", "")).toEqual({ min: null, max: null })
    expect(rangeIn("0", "40")).toEqual({ min: 0, max: 40 })
    expect(rangeIn("0", "").error).toMatch(/both ends/)
    expect(rangeIn("40", "0").error).toMatch(/more than/)
  })

  it("are found in the problem that names them", () => {
    const says = `Home Assistant has no entity ${entity.entity}.`
    expect(lostEntities(says, [entity])).toEqual([entity])
    expect(lostEntities("Home Assistant refuses the access token.", [entity])).toEqual([])
  })
})

describe("a source on the page", () => {
  const source = (state: SourceStatus["state"]) => [{ id: "bambu", state } as SourceStatus]
  const run = (...reports: [state: SourceStatus["state"], at: number][]) =>
    reports.reduce<Memories>((m, [state, at]) => remember(m, source(state), at), {})
  const phase = (m: Memories, state: SourceStatus["state"], now: number, tried?: number) =>
    phaseOf(source(state)[0], m.bambu, tried, now)

  it("stays with the problems while it tries again, and says when it works", () => {
    const broken = run(["attention", 0])
    expect(phase(broken, "attention", 0)).toBe("problem")
    expect(phase(broken, "attention", 1000, 500)).toBe("trying")
    expect(phase(broken, "attention", 20_000, 500)).toBe("problem")
    const trying = remember(broken, source("waiting"), 1000)
    expect(phase(trying, "waiting", 2000)).toBe("trying")
    expect(phase(trying, "waiting", 60_000)).toBeNull()
    const done = remember(trying, source("connected"), 3000)
    expect(phase(done, "connected", 3500)).toBe("done")
    expect(phase(done, "connected", 3000 + DONE_MS)).toBeNull()
  })

  it("tells a new problem at once, also right after a fix", () => {
    expect(stillTrying({ bambu: 500 }, source("attention"))).toEqual({ bambu: 500 })
    expect(stillTrying({ bambu: 500 }, source("connected"))).toEqual({})
  })

  it("has no place there when it had no problem, or was disconnected", () => {
    expect(phase(run(["waiting", 0], ["connected", 1]), "connected", 1)).toBeNull()
    expect(phase(run(["attention", 0], ["off", 1]), "off", 1)).toBeNull()
  })
})

describe("disconnect", () => {
  it("leaves the settings, or clears what belongs to the account", () => {
    expect(disconnected("jellyfin", false)).toEqual({ "jellyfin.enabled": false })
    expect(disconnected("jellyfin", true)).toEqual({
      "jellyfin.enabled": false,
      "jellyfin.url": "",
      "jellyfin.api_key": "",
    })
    expect(disconnected("weather", false)).toMatchObject({ "location.lat": null, "iss.enabled": false })
  })

  it("does something for each source that has it", () => {
    for (const { id } of catalog)
      expect(Object.keys(disconnected(id as SourceId, false)).length > 0, id).toBe(canDisconnect(id))
  })

  it("knows the screens that lose a widget", () => {
    const c = defaultConfig()
    c.screens[1].roles = ["pods", "weather"]
    expect(onScreens(["pods", "cpu", "fans"], c)).toEqual([
      { role: "pods", screens: [1, 2] },
      { role: "cpu", screens: [0] },
    ])
    expect(screenNames([1])).toBe("Screen 2")
    expect(screenNames([0, 1, 3])).toBe("Screens 1, 2 and 4")
  })

  it("puts only what differs back to its default", () => {
    const c = defaultConfig()
    expect(toDefaults("kubernetes", c)).toEqual({})
    c.prometheus.port = 9091
    c.prometheus.ignore_alerts = []
    expect(toDefaults("kubernetes", c)).toEqual({
      "prometheus.port": 9090,
      "prometheus.ignore_alerts": ["Watchdog", "InfoInhibitor"],
    })
  })
})
