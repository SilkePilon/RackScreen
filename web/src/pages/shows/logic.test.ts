import { describe, expect, it } from "vitest"

import { defaultConfig } from "@/data/mock/config"
import type { Config } from "@/data/types"
import { added, edited, linkIn, linkProblem, removed, savedAs, tidyName, titleIn, wordsIn } from "./gifs"
import {
  nextShow,
  orderOf,
  readGap,
  readMinutes,
  rotationOf,
  shifted,
  storedOrder,
  toggled,
  whyNot,
} from "./rotation"

describe("the rotation", () => {
  const all = ["a", "b", "c"]
  it("has every show when the list is empty or names none that exists", () => {
    expect(rotationOf(all, undefined)).toEqual(all)
    expect(rotationOf(all, [])).toEqual([])
    expect(rotationOf(all, ["c", "gone", "a"])).toEqual(["a", "c"])
  })
  it("takes a show in and out, but never the last one", () => {
    expect(toggled(all, undefined, "b")).toEqual(["a", "c"])
    expect(toggled(all, [], "b")).toEqual(["b"])
    expect(toggled(all, ["c"], "a")).toEqual(["a", "c"])
    expect(toggled(all, ["b"], "b")).toBeNull()
  })
})

describe("when a show plays", () => {
  const rack = { state: "on" as const, lost: false, screens: 4 }
  const cfg = { enabled: true, every_mins: 15 }
  it("says what keeps it from starting", () => {
    expect(whyNot(rack)).toBeNull()
    expect(whyNot({ ...rack, state: "show" })).toBeNull()
    expect(whyNot({ ...rack, state: "asleep" })).toMatch(/asleep/)
    expect(whyNot({ ...rack, state: "stopped" })).toMatch(/stopped/)
    expect(whyNot({ ...rack, lost: true })).toMatch(/does not answer/)
    expect(whyNot({ ...rack, screens: 1 })).toMatch(/two screens/)
  })
  it("says when the next one comes", () => {
    expect(nextShow(cfg, rack, 540)).toBe("The next one comes in 9 min.")
    expect(nextShow(cfg, rack, 0)).toMatch(/about to start/)
    expect(nextShow(cfg, { ...rack, state: "asleep" }, null)).toMatch(/15 min after the screens wake up/)
    expect(nextShow({ ...cfg, enabled: false }, rack, null)).toMatch(/^Off/)
    expect(nextShow(cfg, { ...rack, state: "show" }, null)).toBe("One plays now.")
    expect(nextShow({ ...cfg, list: [] }, rack, null)).toMatch(/^No show is in the rotation/)
  })
  it("reads the minutes and the millimetres", () => {
    expect(readMinutes(" 20 ")).toEqual({ value: 20 })
    for (const bad of ["", "1", "2.5", "1441", "soon"]) expect(readMinutes(bad).error).toBeDefined()
    expect(readGap("24,5")).toEqual({ value: 24.5 })
    for (const bad of ["", "-1", "201"]) expect(readGap(bad).error).toBeDefined()
  })
})

it("keeps the order of the screens", () => {
  expect(orderOf(3, null)).toEqual([0, 1, 2])
  expect(orderOf(3, [2, 0, 1])).toEqual([2, 0, 1])
  expect(orderOf(4, [2, 0, 1])).toEqual([0, 1, 2, 3])
  expect(orderOf(3, [0, 0, 1])).toEqual([0, 1, 2])
  expect(shifted([0, 1, 2], 2, -1)).toEqual([0, 2, 1])
  expect(shifted([0, 1, 2], 2, 1)).toEqual([0, 1, 2])
  expect(storedOrder([0, 1, 2])).toBeNull()
  expect(storedOrder([1, 0, 2])).toEqual([1, 0, 2])
})

describe("a link to a GIF", () => {
  it("is told from words", () => {
    expect(linkIn(" giphy.com/gifs/dance-abc ")).toBe("https://giphy.com/gifs/dance-abc")
    expect(linkIn("http://giphy.com/gifs/abc")).toBe("https://giphy.com/gifs/abc")
    expect(linkIn("HTTPS://example.com/a.gif")).toBe("https://example.com/a.gif")
    expect(linkIn("https://example.com/my cat.gif")).toBe("https://example.com/my%20cat.gif")
    for (const words of ["", "cat", "mr. bean", "tom & jerry", "24/7", "c++", "yes/no", "u.s.a."])
      expect(linkIn(words)).toBeNull()
  })
  it("sends words GIPHY reads", () => {
    expect(wordsIn("  happy \n cat ")).toBe("happy cat")
    expect([...wordsIn("🎉".repeat(80))]).toHaveLength(50)
  })
  it("gives a name", () => {
    expect(titleIn("https://giphy.com/gifs/party-parrot-l3q2zVr6cu95nF6O4")).toBe("party parrot")
    expect(titleIn("https://giphy.com/gifs/l3q2zVr6cu95nF6O4")).toBe("")
    expect(titleIn("https://media1.giphy.com/media/v1.abc/l3q2/giphy.gif")).toBe("")
    expect(titleIn("https://tenor.com/view/nod-yes-gif-12345678")).toBe("nod yes")
    expect(titleIn("https://example.com/a/My%20Cat.gif?x=1")).toBe("My Cat")
    expect(titleIn("https://example.com/100%.gif")).toBe("100%")
    expect(tidyName(" Happy  Cat ")).toBe("happy-cat")
  })
  it("is only saved once, however it is written", () => {
    const gifs = [{ name: "party", url: "https://giphy.com/gifs/party-parrot-l3q2" }]
    expect(savedAs(gifs, "https://i.giphy.com/l3q2.gif")?.name).toBe("party")
    expect(linkProblem("https://media.giphy.com/media/l3q2/giphy.gif", gifs)).toMatch(/as party/)
    expect(linkProblem("https://giphy.com/gifs/other-abc", gifs)).toBeNull()
    expect(linkProblem("https://example.com/cat.png", gifs)).toMatch(/\.gif/)
    expect(linkProblem(" ", gifs)).toBe("Paste a link.")
  })
})

describe("a change to the saved GIFs", () => {
  const config = (): Config => {
    const c = defaultConfig()
    c.screens[0].roles = ["cpu", { role: "gif:party", secs: 20 }]
    return c
  }
  it("puts a new one at the end of a loop", () => {
    const set = added(config(), { name: "new", url: "u" }, 1)
    expect((set.gifs as unknown[]).length).toBe(3)
    expect((set["screens.1.roles"] as unknown[]).at(-1)).toBe("gif:new")
    expect(Object.keys(added(config(), { name: "new", url: "u" }, null))).toEqual(["gifs"])
  })
  it("renames and deletes it in the loops too", () => {
    expect(edited(config(), "party", { name: "fun", url: "u" })["screens.0.roles"]).toEqual([
      "cpu",
      { role: "gif:fun", secs: 20 },
    ])
    expect(Object.keys(edited(config(), "party", { name: "party", url: "u" }))).toEqual(["gifs"])
    expect(removed(config(), "party")).toMatchObject({ "screens.0.roles": ["cpu"] })
    expect(Object.keys(removed(config(), "nod"))).toEqual(["gifs"])
  })
})
