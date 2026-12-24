import { beforeEach, describe, expect, it } from "vitest"

import type { LogLevel, LogLine } from "@/data/types"
import { Logbook, matching, MAX_LINES, partsOf, windowOf } from "./logbook"

const line = (seq: number, unix_ms = seq * 1000, level: LogLevel = "INFO"): LogLine => ({
  seq,
  unix_ms,
  level,
  target: "rackscreen_web::api",
  msg: `line ${seq}`,
})
const lines = (from: number, to: number, start = 0) =>
  Array.from({ length: to - from + 1 }, (_, i) => line(from + i, start + (from + i) * 1000))

let book: Logbook
const seqs = () => book.entries.map((e) => e.seq)
beforeEach(() => {
  book = new Logbook()
})

describe("the lines on the page", () => {
  it("are the old ones and the ones of the stream, each once", () => {
    book.push(line(5))
    book.load(lines(5, 7))
    book.push(line(7))
    book.push(line(8))
    expect(seqs()).toEqual([5, 6, 7, 8])
  })
  it("go on after the connection was lost", () => {
    book.load(lines(1, 3))
    book.load(lines(1, 6))
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 6])
  })
  it("start over with the service, and keep what was there", () => {
    book.load(lines(1, 5))
    expect(book.push(line(1, 90_000))).toBe(false)
    book.load([line(1, 90_000), line(2, 91_000)])
    expect(seqs()).toEqual([1, 2, 3, 4, 5, 1, 2])
    expect(book.entries.map((e) => !!e.restarted)).toEqual([false, false, false, false, false, true, false])
    expect(new Set(book.entries.map((e) => e.id)).size).toBe(7)
  })
  it("start over, also when the new service has said more by now", () => {
    book.load(lines(1, 3))
    book.load(lines(1, 6, 50_000))
    expect(seqs()).toEqual([1, 2, 3, 1, 2, 3, 4, 5, 6])
  })
  it("wait while the view is paused", () => {
    book.load(lines(1, 2))
    book.pause(true)
    book.push(line(3))
    book.push(line(4))
    expect(seqs()).toEqual([1, 2])
    expect(book.held).toBe(2)
    book.pause(false)
    expect(seqs()).toEqual([1, 2, 3, 4])
    expect(book.held).toBe(0)
  })
  it("do not come back after they were cleared", () => {
    book.load(lines(1, 4))
    book.clear()
    book.load(lines(1, 5))
    expect(seqs()).toEqual([5])
  })
  it("are not kept without end", () => {
    book.load(lines(1, MAX_LINES + 5))
    expect(book.entries).toHaveLength(MAX_LINES)
    expect(seqs()[0]).toBe(6)
  })
})

it("filters by level and by text", () => {
  book.load([line(1), line(2, 2, "WARN"), line(3, 3, "ERROR"), line(4, 4, "DEBUG")])
  expect(matching(book.entries, "warn", "").map((e) => e.seq)).toEqual([2, 3])
  expect(matching(book.entries, "all", "LINE 4").map((e) => e.seq)).toEqual([4])
  expect(matching(book.entries, "all", " web::api ")).toHaveLength(4)
  expect(matching(book.entries, "all", "")).toBe(book.entries)
})

it("marks what was searched for, whatever is in it", () => {
  expect(partsOf("GET /a?b (200)", "?B (")).toEqual(["GET /a", "?b (", "200)"])
  expect(partsOf("nothing", "")).toEqual(["nothing"])
})

it("draws the rows that can be seen", () => {
  expect(windowOf(10_000, 5000, 560, 28, 10)).toEqual({ from: 168, to: 209 })
  expect(windowOf(5, 0, 560, 28)).toEqual({ from: 0, to: 5 })
})
