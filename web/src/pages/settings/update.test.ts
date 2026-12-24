import { describe, expect, it } from "vitest"

import type { UpdateState } from "@/data/types"
import { outcomeOf, progressOf } from "./update"

const state = (current: string, job: UpdateState["job"]): UpdateState => ({
  current,
  latest: "v0.26.0",
  newer: current !== "0.26.0",
  can_self_update: true,
  job,
})
const START = "$ sudo -n /usr/local/bin/rackscreen update"
const asked = { from: "0.25.0", to: "v0.26.0" }

it("follows the steps that the Pi prints", () => {
  expect(progressOf([START])).toEqual({ stage: 0, pct: null })
  const log = [
    START,
    ".. Check the latest release",
    "ok   v0.25.0 → v0.26.0",
    ".. Download rackscreen-aarch64",
  ]
  expect(progressOf(log)).toEqual({ stage: 1, pct: null })
  expect(progressOf([...log, "   30 %", "   60 %"])).toEqual({ stage: 1, pct: 60 })
  expect(progressOf([...log, "   100 %", ".. Verify the signature"])).toEqual({ stage: 1, pct: null })
  expect(progressOf([...log, ".. Restart the service"])).toEqual({ stage: 3, pct: null })
})

describe("how an update ended", () => {
  it("is the new version, after the restart", () => {
    const now = state("0.26.0", { state: "done", log: [START, "now running 0.26.0"] })
    expect(outcomeOf(now, asked)).toEqual({ state: "updated", version: "0.26.0" })
    expect(outcomeOf(now, null)).toBeNull()
  })
  it("is told when the version is the same", () => {
    const log = [START, ".. Check the latest release", "skip already up to date (v0.25.0)"]
    expect(outcomeOf(state("0.25.0", { state: "done", log }), asked)).toEqual({
      state: "same",
      version: "0.25.0",
    })
    const back = "the service restarted and still runs 0.25.0; the update did not finish"
    expect(outcomeOf(state("0.25.0", { state: "failed", log: [START, back] }), asked)).toEqual({
      state: "failed",
      version: "0.25.0",
      why: "The service restarted and still runs 0.25.0; the update did not finish.",
    })
  })
  it("says the step that failed", () => {
    const log = [START, ".. Verify the signature", "FAIL the download does not match", "update failed"]
    expect(outcomeOf(state("0.25.0", { state: "failed", log }), null)).toMatchObject({
      why: "The download does not match.",
    })
    const sudo = state("0.25.0", { state: "failed", log: [START, "error: No such file or directory"] })
    expect(outcomeOf(sudo, null)).toMatchObject({ why: "No such file or directory." })
  })
  it("is not known before the Pi says so", () => {
    expect(outcomeOf(state("0.25.0", { state: "idle", log: [] }), asked)).toBeNull()
  })
})
