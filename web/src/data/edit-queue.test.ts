import { beforeEach, describe, expect, it, vi } from "vitest"

import { ApiError } from "./api"
import { EditQueue } from "./edit-queue"
import { defaultConfig, SHOWS } from "./mock/config"
import { getAt, same, setAt } from "./path"
import type { Config, ConfigResponse, PatchBody, SaveResponse } from "./types"

/** A Pi that answers one request at a time, when the test says so. */
class Pi {
  config: Config = defaultConfig()
  rev = 0
  asked: PatchBody[] = []
  private waiting: (() => void)[] = []

  state(): ConfigResponse {
    return { config: this.config, secrets: { "github.token": true }, rev: String(this.rev) }
  }
  send = (body: PatchBody) =>
    new Promise<SaveResponse>((resolve, reject) => {
      this.asked.push(body)
      this.waiting.push(() => {
        const off = Object.entries(body.expect ?? {}).find(([p, v]) => !same(getAt(this.config, p), v))
        if (off) return reject(new ApiError(409, `${off[0]} was changed somewhere else`, this.state()))
        for (const [p, v] of Object.entries(body.set))
          this.config = setAt(this.config, p, typeof v === "string" ? v.trim() : v)
        this.rev++
        resolve({ ...this.state(), restart: "none", apply: "live" })
      })
      this.refuse = reject
    })
  refuse: (e: unknown) => void = () => {}
  async answer() {
    this.waiting.shift()!()
    await settled()
  }
  async fail(e: unknown) {
    this.waiting.shift()
    this.refuse(e)
    await settled()
  }
}
const settled = () => new Promise((r) => setTimeout(r))
const down = new ApiError(0, "RackScreen does not answer")

let pi: Pi
let shown: ConfigResponse
let queue: EditQueue
let clock: number
const value = (path: string) => getAt(shown.config, path)
const every = (n: number, key?: string) => ({
  text: `Every ${n} minutes`,
  set: { "shows.every_mins": n },
  key,
})
const bright = (n: number) => ({ text: "Brightness", set: { "display.brightness": n } })

beforeEach(() => {
  pi = new Pi()
  clock = 0
  queue = new EditQueue({ send: pi.send, show: (s) => (shown = s), now: () => clock })
  shown = queue.adopt(
    pi.state(),
    SHOWS.map((s) => s.id)
  )
})

describe("a change", () => {
  it("shows at once and is saved with what it replaces", async () => {
    const done = queue.change(every(20))
    expect(value("shows.every_mins")).toBe(20)
    expect(queue.tray).toMatchObject({ text: "Every 20 minutes", state: "saving", undo: true })
    expect(pi.asked).toEqual([{ set: { "shows.every_mins": 20 }, expect: { "shows.every_mins": 15 } }])
    await pi.answer()
    await done
    expect(queue.tray).toMatchObject({ state: "saved", undo: true })
    expect(shown.rev).toBe("1")
  })

  it("that changes nothing is not sent", async () => {
    await queue.change(every(15))
    expect(pi.asked).toEqual([])
    expect(queue.tray).toBeNull()
  })

  it("goes after the ones before it", async () => {
    void queue.change(every(20))
    void queue.change(bright(0.5))
    void queue.change(every(25))
    expect(pi.asked).toHaveLength(1)
    await pi.answer()
    expect(value("shows.every_mins")).toBe(25)
    await pi.answer()
    await pi.answer()
    expect(pi.asked.map((a) => Object.keys(a.set)[0])).toEqual([
      "shows.every_mins",
      "display.brightness",
      "shows.every_mins",
    ])
    expect(pi.asked[2].expect).toEqual({ "shows.every_mins": 20 })
    expect(pi.config.shows.every_mins).toBe(25)
  })

  it("expects what the Pi made of the one before it", async () => {
    void queue.change({ text: "Zone", set: { "electricity.zone": " BE " } })
    void queue.change({ text: "Zone", set: { "electricity.zone": "DE" } })
    await pi.answer()
    expect(pi.asked[1].expect).toEqual({ "electricity.zone": "BE" })
  })

  it("sends a block whole when the file leaves it out", async () => {
    void queue.change({ text: "Frame rate", set: { "sen.fps": 30 } })
    expect(pi.asked[0]).toEqual({ set: { sen: { fps: 30 } }, expect: { sen: null } })
    await pi.answer()
    void queue.change({ text: "Frame rate", set: { "sen.fps": 10 } })
    expect(pi.asked[1]).toEqual({ set: { "sen.fps": 10 }, expect: { "sen.fps": 30 } })
  })

  it("shows the numbers the Pi rounds the way they were typed", () => {
    pi.config = setAt(pi.config, "display.brightness", Math.fround(0.3))
    shown = queue.adopt(pi.state())
    expect(value("display.brightness")).toBe(0.3)
  })
})

describe("a failed change", () => {
  it("is rolled back, says why and can be tried again", async () => {
    const lost = queue.change(every(20))
    await pi.fail(down)
    await expect(lost).rejects.toBe(down)
    expect(value("shows.every_mins")).toBe(15)
    expect(queue.tray).toMatchObject({ state: "failed", undo: false })
    expect(queue.tray?.text).toBe("Not saved. RackScreen does not answer.")
    queue.tray!.retry!()
    await pi.answer()
    expect(value("shows.every_mins")).toBe(20)
  })

  it("leaves later changes of something else alone", async () => {
    void queue.change(every(20))
    void queue.change(bright(0.5))
    await pi.fail(down)
    expect(value("shows.every_mins")).toBe(15)
    expect(value("display.brightness")).toBe(0.5)
    await pi.answer()
    expect(pi.config.display.brightness).toBe(0.5)
  })

  it("takes the changes that were built on it along, also when tried again", async () => {
    void queue.change({ text: "First", set: { "screens.0.roles": ["cpu"] } })
    void queue.change({ text: "Second", set: { "screens.0.roles.0": "mem" } })
    await pi.fail(down)
    expect(pi.asked).toHaveLength(1)
    expect(value("screens.0.roles.0")).toBe("cpu")
    expect(value("screens.0.roles")).toHaveLength(3)
    queue.tray!.retry!()
    await pi.answer()
    await pi.answer()
    expect(pi.config.screens[0].roles).toEqual(["mem"])
  })

  it("is not an undo step", async () => {
    void queue.change(every(20))
    await pi.answer()
    void queue.change(bright(0.5))
    await pi.fail(down)
    queue.undo()
    expect(value("shows.every_mins")).toBe(15)
  })

  it("because of a change elsewhere takes that over", async () => {
    pi.config = setAt(pi.config, "shows.every_mins", 40)
    void queue.change(every(20))
    await pi.answer()
    expect(value("shows.every_mins")).toBe(40)
    expect(queue.tray?.text).toBe("Not saved. It was changed somewhere else just now.")
    expect(queue.tray?.retry).toBeUndefined()
  })

  it("is not tried again over what someone else changed since", async () => {
    void queue.change(every(20))
    await pi.fail(down)
    pi.config = setAt(pi.config, "shows.every_mins", 40)
    shown = queue.adopt(pi.state())
    queue.tray!.retry!()
    expect(pi.asked).toHaveLength(1)
    expect(queue.tray).toMatchObject({ state: "failed", retry: undefined })
  })

  it("does not take the retry of the one before it away", async () => {
    void queue.change(every(20))
    void queue.change(bright(0.5))
    await pi.fail(down)
    await pi.fail(down)
    expect(queue.tray?.text).toBe("2 changes are not saved. RackScreen does not answer.")
    queue.tray!.retry!()
    await pi.answer()
    await pi.answer()
    expect(pi.config.shows.every_mins).toBe(20)
    expect(pi.config.display.brightness).toBe(0.5)
  })

  it("can be tried again by a tray that is closed first", async () => {
    void queue.change(every(20))
    await pi.fail(down)
    const { id, retry } = queue.tray!
    queue.dismiss(id)
    retry!()
    await pi.answer()
    expect(pi.config.shows.every_mins).toBe(20)
  })

  it("has no retry when the Pi refuses it", async () => {
    void queue.change(every(20))
    await pi.fail(new ApiError(400, "too often"))
    expect(queue.tray).toMatchObject({ text: "Not saved. Too often.", retry: undefined })
  })
})

describe("undo", () => {
  it("sends the old values back, newest first", async () => {
    void queue.change(every(20))
    await pi.answer()
    void queue.change(bright(0.5))
    await pi.answer()
    queue.undo()
    expect(value("display.brightness")).toBe(0.85)
    expect(queue.tray).toMatchObject({ text: "Undone: Brightness", undo: false })
    await pi.answer()
    queue.undo()
    expect(pi.asked[3]).toEqual({ set: { "shows.every_mins": 15 }, expect: { "shows.every_mins": 20 } })
    await pi.answer()
    expect(pi.config).toEqual(defaultConfig())
    queue.undo()
    expect(pi.asked).toHaveLength(4)
  })

  it("works while the change is still on its way", async () => {
    void queue.change(every(20))
    queue.undo()
    expect(value("shows.every_mins")).toBe(15)
    await pi.answer()
    await pi.answer()
    expect(pi.config.shows.every_mins).toBe(15)
  })

  it("takes edits with the same key within 2.5 s as one", async () => {
    for (const n of [20, 25, 30]) {
      void queue.change(every(n, "every"))
      await pi.answer()
      clock += 2000
    }
    clock += 1000
    void queue.change(every(35, "every"))
    await pi.answer()
    queue.undo()
    expect(value("shows.every_mins")).toBe(30)
    queue.undo()
    expect(value("shows.every_mins")).toBe(15)
  })

  it("puts back a field that the file left out", async () => {
    const [first, ...rest] = SHOWS.map((s) => s.id)
    expect(value("shows.list")).toEqual([first, ...rest])
    void queue.change({ text: "Out", set: { "shows.list": rest } })
    await pi.answer()
    queue.undo()
    await pi.answer()
    expect(pi.config.shows.list).toEqual([first, ...rest])
  })

  it("does nothing when the value was changed elsewhere since", async () => {
    void queue.change(every(20))
    await pi.answer()
    pi.config = setAt(pi.config, "shows.every_mins", 40)
    shown = queue.adopt(pi.state())
    queue.undo()
    expect(pi.asked).toHaveLength(1)
    expect(value("shows.every_mins")).toBe(40)
    expect(queue.tray?.text).toContain("changed somewhere else")
  })

  it("says so when the Pi knows better", async () => {
    void queue.change(every(20))
    await pi.answer()
    pi.config = setAt(pi.config, "shows.every_mins", 40)
    queue.undo()
    await pi.answer()
    expect(value("shows.every_mins")).toBe(40)
    expect(queue.tray).toMatchObject({ state: "failed" })
    expect(queue.tray?.retry).toBeUndefined()
  })

  it("can be done again after it failed", async () => {
    void queue.change(every(20))
    await pi.answer()
    queue.undo()
    await pi.fail(down)
    expect(value("shows.every_mins")).toBe(20)
    queue.undo()
    await pi.answer()
    expect(pi.config.shows.every_mins).toBe(15)
  })

  it("that the Pi refuses does not stand in the way of older steps", async () => {
    void queue.change(every(20))
    await pi.answer()
    void queue.change(bright(0.5))
    await pi.answer()
    queue.undo()
    await pi.fail(new ApiError(400, "no"))
    expect(queue.tray?.text).toBe("Not undone. No.")
    queue.undo()
    await pi.answer()
    expect(pi.config.shows.every_mins).toBe(15)
  })

  it("comes back at its own place after it failed", async () => {
    void queue.change(every(20))
    await pi.answer()
    queue.undo()
    void queue.change(bright(0.5))
    await pi.fail(down)
    await pi.answer()
    queue.undo()
    await pi.answer()
    expect(pi.config.display.brightness).toBe(0.85)
    expect(pi.config.shows.every_mins).toBe(20)
  })

  it("empties a text that the file left out", async () => {
    pi.config = setAt(pi.config, "homeassistant.entities", [{ name: "a", entity: "sensor.a" }])
    shown = queue.adopt(pi.state())
    void queue.change({ text: "Label", set: { "homeassistant.entities.0.label": "Desk" } })
    await pi.answer()
    queue.undo()
    expect(pi.asked[1].set).toEqual({ "homeassistant.entities.0.label": "" })
  })

  it("does not arm the shutdown or restart the service", async () => {
    void queue.change({ text: "Off", set: { "power.mode": "off" } })
    await pi.answer()
    void queue.change({ text: "Port", set: { "web.port": 81 } })
    await pi.answer()
    expect(queue.tray).toMatchObject({ undo: false })
    queue.undo()
    expect(pi.asked).toHaveLength(2)
  })

  it("waits for a yes where a change can do harm, also when tried again", async () => {
    let why: string | null = "The power is out."
    queue = new EditQueue({
      send: pi.send,
      show: (s) => (shown = s),
      now: () => clock,
      hold: (paths) => (paths.some((p) => p.startsWith("power")) ? Promise.resolve(why) : null),
    })
    shown = queue.adopt(
      pi.state(),
      SHOWS.map((s) => s.id)
    )
    const path = "power.triggers.on_battery.secs"
    void queue.change({ text: "30 min", set: { [path]: 1800 } })
    await pi.answer()
    queue.undo()
    await settled()
    expect(pi.asked).toHaveLength(1)
    expect(queue.tray?.text).toBe("30 min: not undone. The power is out.")

    void queue.change({ text: "1 min", set: { [path]: 60 } })
    await pi.fail(down)
    queue.tray!.retry!()
    await settled()
    expect(pi.asked).toHaveLength(2)
    expect(queue.tray).toMatchObject({ state: "failed", text: "Not saved. The power is out." })

    why = null
    queue.undo()
    await settled()
    expect(pi.asked[2].set).toEqual({ [path]: 600 })
  })

  it("has no retry for arming", async () => {
    void queue.change({ text: "Armed", set: { "power.mode": "armed" } })
    await pi.fail(down)
    expect(queue.tray).toMatchObject({ state: "failed", retry: undefined })
  })

  it("goes 20 steps back", async () => {
    for (let n = 16; n < 41; n++) {
      void queue.change(every(n))
      await pi.answer()
    }
    for (let i = 0; i < 25; i++) {
      queue.undo()
      if (!queue.idle) await pi.answer()
    }
    expect(pi.config.shows.every_mins).toBe(20)
  })
})

describe("a secret", () => {
  const token = (v: string) => ({ text: "Token abc", set: { "github.token": v } })

  it("is sent, never shown, and has no undo", async () => {
    void queue.change(token("abc"))
    expect(pi.asked[0].set).toEqual({ "github.token": "abc" })
    expect(JSON.stringify(shown)).not.toContain("abc")
    expect(queue.tray).toMatchObject({ text: "Saving", undo: false })
    pi.send = vi.fn()
    await pi.answer()
    expect(queue.tray).toMatchObject({ text: "Saved", undo: false })
    queue.undo()
    expect(pi.asked).toHaveLength(1)
  })

  it("is found in a whole block, and marked as set or cleared", () => {
    void queue.change({ text: "GitHub", set: { github: { ...pi.config.github, token: "abc" } } })
    expect(JSON.stringify(shown)).not.toContain("abc")
    expect(queue.tray).toMatchObject({ undo: false })
    void queue.change(token(""))
    expect(shown.secrets["github.token"]).toBe(false)
  })

  it("does not stop a block without one from being undone", () => {
    void queue.change({ text: "GitHub off", set: { github: { ...pi.config.github, enabled: false } } })
    expect(queue.tray).toMatchObject({ text: "GitHub off", undo: true })
  })
})

describe("the config of the Pi", () => {
  it("comes in under the changes that are still on their way", () => {
    void queue.change(every(20))
    pi.config = setAt(pi.config, "display.brightness", 0.4)
    shown = queue.adopt(pi.state())
    expect(value("display.brightness")).toBe(0.4)
    expect(value("shows.every_mins")).toBe(20)
  })
})

describe("a whole config file", () => {
  const file = (config: Config): SaveResponse => ({
    config,
    secrets: {},
    rev: "file",
    restart: "none",
    apply: "live",
  })
  it("takes the place of everything, and an answer that was on its way is too old", () => {
    const version = queue.version
    queue.replace(file(setAt(defaultConfig(), "display.brightness", 0.3)))
    expect(value("display.brightness")).toBe(0.3)
    expect(shown.rev).toBe("file")
    expect(queue.version).toBeGreaterThan(version)
  })
  it("tells what it was, so a restart can be followed", () => {
    const saved = vi.fn()
    const queue = new EditQueue({ send: pi.send, show: () => {}, saved })
    queue.adopt(pi.state(), [])
    const answer = file(setAt(defaultConfig(), "web.port", 9000))
    queue.replace(answer)
    expect(saved).toHaveBeenCalledExactlyOnceWith(answer, expect.objectContaining({ web: pi.config.web }))
  })
  it("does not undo over a value that the file changed", async () => {
    void queue.change(every(20))
    await pi.answer()
    queue.replace(file(setAt(defaultConfig(), "shows.every_mins", 40)))
    queue.undo()
    expect(value("shows.every_mins")).toBe(40)
    expect(queue.tray?.text).toContain("not undone")
  })
})
