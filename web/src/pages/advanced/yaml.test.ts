import { describe, expect, it } from "vitest"

import { changesBetween, DOTS, hide } from "./yaml"

const FILE = `# RackScreen configuration (written by rackscreen)
display:
  brightness: 0.85
github:
  enabled: true
  token: ghp_verysecret1
web:
  port: 8740
  password: 'correct # horse'
bambu:
  access_code: 12345678
spotify:
  client_id: abc
later:
  api_key: "unknown-to-this-page"
jellyfin:
  api_key: ''
# old token: ghp_older
# the password was correct # horse
`
const SECRETS = ["ghp_verysecret1", "correct # horse", "12345678", "unknown-to-this-page", "ghp_older"]
const restored = (edit: (text: string) => string) => {
  const h = hide(FILE)!
  return h.restore(edit(h.text))
}

describe("the file on the page", () => {
  it("has dots for every secret, also in a comment and in a part it does not know", () => {
    const { text } = hide(FILE)!
    for (const s of SECRETS) expect(text).not.toContain(s)
    expect(text).toContain(`token: ${DOTS}`)
    expect(text).toContain("client_id: abc")
    expect(text).toContain("api_key: ''")
    expect(text.split("\n")).toHaveLength(FILE.split("\n").length)
  })
  it("is not shown at all when it is not YAML", () => {
    expect(hide("web:\n  password: hunter2\n bad")).toBeNull()
    expect(hide("password")).toBeNull()
  })
  it("hides a secret that is written over more lines", () => {
    const { text, restore } = hide("github:\n  token: |-\n    one\n    two\nweb:\n  port: 1\n")!
    expect(text).not.toMatch(/one|two/)
    expect(changesBetween('github:\n  token: "one\\ntwo"\nweb:\n  port: 1\n', yaml(restore(text)))).toEqual(
      []
    )
  })
})

const yaml = (r: ReturnType<typeof restored>) => {
  if ("error" in r) throw new Error(r.error)
  return r.yaml
}

describe("the file that goes to the Pi", () => {
  it("has the secrets again", () => {
    const back = yaml(restored((t) => t))
    expect(changesBetween(FILE, back)).toEqual([])
    for (const s of SECRETS) expect(back).toContain(s)
  })
  it("keeps a number that is a secret as text, with the same digits", () => {
    expect(yaml(restored((t) => t))).toContain('access_code: "12345678"')
  })
  it("takes a new secret, and leaves out one that was removed", () => {
    const back = yaml(
      restored((t) => t.replace(`token: ${DOTS}`, "token: ghp_new").replace(/ {2}password.*\n/, ""))
    )
    expect(back).toContain("token: ghp_new")
    expect(back).not.toContain("ghp_verysecret1")
    expect(changesBetween(FILE, back)).toEqual([
      { path: "github.token", name: "Token", from: null, to: null, what: "changed" },
      { path: "web.password", name: "Password", from: null, to: null, what: "removed" },
    ])
  })
  it("still knows a secret when lines around it moved", () => {
    expect(yaml(restored((t) => `gifs: []\n${t}`))).toContain("ghp_verysecret1")
  })
  it("does not save dots that stand for nothing", () => {
    expect(restored((t) => t.replace("client_id: abc", `client_id: ${DOTS}`))).toEqual({
      error: expect.stringContaining("spotify.client_id"),
      line: 13,
    })
    expect(restored((t) => t.replace(DOTS, `${DOTS}x`))).toEqual({
      error: expect.stringContaining("github.token"),
      line: 6,
    })
  })
  it("says where the text is not YAML, without a secret in it", () => {
    const r = restored((t) => t.replace("  port: 8740", "  port: [8740"))
    expect(r).toMatchObject({ line: expect.any(Number) })
    for (const s of SECRETS) expect(JSON.stringify(r)).not.toContain(s)
  })
})

it("takes secrets out of what the Pi says", () => {
  const { scrub } = hide(FILE)!
  expect(scrub('github.token: invalid type: string "ghp_verysecret1"')).toBe(
    `github.token: invalid type: string "${DOTS}"`
  )
  expect(scrub("invalid value: 8675309", "web:\n  password: 8675309\n")).toBe(`invalid value: ${DOTS}`)
})

describe("what another file changes", () => {
  it("has a name and both values, and knows the defaults", () => {
    const next = FILE.replace("0.85", "0.5").replace(
      "web:\n",
      "night:\n  start: '23:00'\n  end: '08:00'\nweb:\n"
    )
    expect(changesBetween(FILE, next)).toEqual([
      { path: "display.brightness", name: "Brightness", from: "0.85", to: "0.5", what: "changed" },
      { path: "night.end", name: "Ends at", from: "07:00", to: "08:00", what: "changed" },
    ])
  })
  it("names the screen, and its widgets with their time", () => {
    const one = "screens:\n  - roles: [cpu]\n    rotate: 0\n"
    const two = "screens:\n  - roles: [cpu, {role: mem, secs: 20}]\n    rotate: 90\n"
    expect(changesBetween(one, two)).toEqual([
      {
        path: "screens.0.roles",
        name: "Screen 1: widgets",
        from: "cpu",
        to: "cpu, mem (20 s)",
        what: "changed",
      },
      { path: "screens.0.rotate", name: "Screen 1: rotation", from: "0", to: "90", what: "changed" },
    ])
  })
  it("cannot be told of something that is not YAML", () => {
    expect(changesBetween(FILE, "a: [")).toBeNull()
  })
})

it("leaves the first line alone, or it would tell a password that is one of its words", () => {
  const shown = hide("# RackScreen configuration (written by rackscreen)\nweb:\n  password: rackscreen\n")!
  expect(shown.text).toBe(`# RackScreen configuration (written by rackscreen)\nweb:\n  password: ${DOTS}\n`)
})

describe("a file that was written by hand", () => {
  const HAND =
    "web:\n  password: 0123\n  port: 8740\nqbittorrent:\n  pass: 1.50\nbambu:\n  access_code: 00001234 # lan\ngithub:\n  token: true\n"
  it("keeps a secret that looks like a number as it is written", () => {
    const { text, restore } = hide(HAND)!
    expect(text).not.toMatch(/0123|1\.50|1234/)
    for (const said of ['password: "0123"', 'pass: "1.50"', 'access_code: "00001234" # lan', 'token: "true"'])
      expect(yaml(restore(text))).toContain(said)
    expect(changesBetween(HAND, yaml(restore(text)))).toEqual([])
  })
  it("tells it from the number, and keeps it out of messages", () => {
    expect(changesBetween(HAND, HAND.replace("0123", '"123"'))).toMatchObject([
      { path: "web.password", from: null },
    ])
    expect(changesBetween(HAND, HAND.replace("0123", '"0123"'))).toEqual([])
    expect(hide(HAND)!.scrub("bad value 0123")).toBe(`bad value ${DOTS}`)
  })
  it("has the defaults of the Pi for what it leaves out", () => {
    const full =
      "web:\n  enabled: true\n  port: 8740\nscreens:\n  - { dc: 6, rotate: 0, hflip: false, hz: 50000000 }\n"
    expect(changesBetween(full, "web:\n  port: 9000\nscreens:\n  - { dc: 6 }\n")).toMatchObject([
      { path: "web.port" },
    ])
    expect(changesBetween(full, "web:\n  port: 8740\n")!.map((c) => c.path)).toContain("screens.0.rotate")
  })
})
