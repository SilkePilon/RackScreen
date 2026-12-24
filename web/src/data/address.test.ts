import { describe, expect, it } from "vitest"

import { destination, isIp, openAt, reachOf, urlOf } from "./address"

const web = (bind: string, port = 8740, enabled = true) => ({ enabled, bind, port, password: null })
const at = (origin: string) => {
  const { protocol, hostname } = new URL(origin)
  return { protocol, hostname, origin }
}

it("knows an IP address from a name", () => {
  expect(["10.0.0.1", "0.0.0.0", "::", "::1", "fd00::1"].every(isIp)).toBe(true)
  expect(["10.0.0", "10.0.0.256", "fd00:::1", "nas", ""].some(isIp)).toBe(false)
})

describe("who can open the page", () => {
  const known = ["192.168.1.172", "100.101.102.103", "fd7a::1"]
  it("knows every network, the Pi itself, and one address", () => {
    expect(reachOf("0.0.0.0", known)).toBe("all")
    expect(reachOf("::", known)).toBe("all")
    expect(reachOf("127.0.0.1", known)).toBe("pi")
    expect(reachOf("::1", known)).toBe("pi")
    expect(reachOf(" 192.168.1.172 ", known)).toBe("one")
    expect(reachOf("FD7A::1", known)).toBe("one")
  })
  it("does not trust an address that the Pi does not have", () => {
    expect(reachOf("192.168.1.99", known)).toBe("unknown")
  })
  it("leaves out the addresses that it does not listen on", () => {
    const all = ["http://192.168.1.172:8740", "http://100.101.102.103:8740"]
    expect(openAt(all, "0.0.0.0")).toEqual(all)
    expect(openAt(all, "100.101.102.103")).toEqual([all[1]])
    expect(openAt(all, "127.0.0.1")).toEqual([])
  })
})

describe("where the page goes after a change", () => {
  const here = at("http://rackscreen.lan:8740")
  it("stays at the name that was typed", () => {
    expect(destination(web("0.0.0.0", 9000), here)).toEqual({ how: "go", url: "http://rackscreen.lan:9000" })
    expect(destination(web("0.0.0.0", 80), here)).toEqual({ how: "go", url: "http://rackscreen.lan" })
  })
  it("goes to the one address it listens on", () => {
    expect(destination(web("192.168.1.173"), here)).toEqual({ how: "go", url: "http://192.168.1.173:8740" })
    expect(urlOf("fd7a::1", 8740)).toBe("http://[fd7a::1]:8740")
  })
  it("cannot follow to the Pi itself, unless it is there already", () => {
    expect(destination(web("127.0.0.1"), here)).toEqual({ how: "pi", url: null })
    expect(destination(web("127.0.0.1", 9000), at("http://localhost:8740"))).toEqual({
      how: "go",
      url: "http://localhost:9000",
    })
    expect(destination(web("0.0.0.0", 9000), at("http://[::1]:8740"))).toEqual({
      how: "go",
      url: "http://[::1]:9000",
    })
  })
  it("leaves the address that Tailscale shares, which leads to the old port", () => {
    const shared = at("https://rackscreen.tail1234.ts.net")
    expect(destination(web("0.0.0.0", 9000), shared, ["http://192.168.1.172:8740"])).toEqual({
      how: "leave",
      url: "http://192.168.1.172:9000",
    })
    expect(destination(web("127.0.0.1", 9000), shared)).toEqual({ how: "leave", url: null })
  })
  it("has nowhere to go when the page is switched off", () => {
    expect(destination(web("0.0.0.0", 8740, false), here)).toEqual({ how: "off", url: null })
  })
})
