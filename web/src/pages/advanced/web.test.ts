import { describe, expect, it } from "vitest"

import { outcomeOf, readPort, waysIn } from "./web"

const web = { enabled: true, bind: "0.0.0.0", port: 8740, password: null }
const around = {
  here: { protocol: "http:", hostname: "192.168.1.5", origin: "http://192.168.1.5:8740" },
  addresses: ["http://192.168.1.5:8740", "http://100.64.0.1:8740"],
  password: true,
  shared: false,
  path: "/etc/rackscreen/config.yaml",
}

describe("what another web address does", () => {
  it("goes along to another port", () => {
    const to = outcomeOf(web, { ...web, port: 9000 }, around)
    expect(to.danger).toBe(false)
    expect(to.text).toMatch(
      "answers at http://192.168.1.5:9000. This page goes there by itself. You log in again there."
    )
    expect(outcomeOf(web, { ...web, port: 9000 }, { ...around, password: false }).text).not.toMatch("log in")
  })
  it("warns for every way to be locked out, with the way back", () => {
    for (const next of [
      { ...web, bind: "127.0.0.1" },
      { ...web, bind: "192.168.1.99" },
      { ...web, enabled: false },
    ]) {
      const to = outcomeOf(web, next, around)
      expect(to.danger).toBe(true)
      expect(to.text).toMatch("/etc/rackscreen/config.yaml")
    }
  })
  it("tells that the address with HTTPS ends", () => {
    expect(outcomeOf(web, { ...web, port: 9000 }, { ...around, shared: true }).text).toMatch("HTTPS stops")
    const here = { protocol: "https:", hostname: "rack.ts.net", origin: "https://rack.ts.net" }
    expect(outcomeOf(web, { ...web, port: 9000 }, { ...around, here, shared: true })).toMatchObject({
      danger: true,
    })
  })
})

it("knows which addresses open it", () => {
  const open = (bind: string) => waysIn({ ...web, bind }, around.addresses).map((w) => w.open)
  expect(open("0.0.0.0")).toEqual([true, true, true])
  expect(open("192.168.1.5")).toEqual([true, false, false])
  expect(open("127.0.0.1")).toEqual([false, false, true])
  expect(open("192.168.1.99")).toEqual([false, false, false])
})

it("reads a port", () => {
  expect(readPort("8740")).toEqual({ value: 8740 })
  for (const text of ["", "0", "65536", "80a", "8.5"]) expect(readPort(text).error).toBeTruthy()
})
