// What goes on right now, with the way to stop it, always in view.

import { useState } from "react"

import { Button } from "@/components/arc/button/button"
import { errorMessage } from "@/data/api"
import { change, failure } from "@/data/changes"
import { count, exact } from "@/data/words"
import { cancelOf } from "./ask"
import { act, useLive, type Live } from "./live"
import { nextOf } from "./say"
import styles from "./Power.module.css"

const PATIENCE_MS = 3000

/** The step in a few words, with its count when there is one. */
function stepOf({ status, course, cfg }: Live, back: boolean): { text: string; part: number | null } {
  const p = status?.view?.progress
  const { phase, kind } = course
  if (phase === "apps") {
    if (kind === "dry") return { text: "Writing down which apps would stop", part: null }
    if (!p?.apps_total) return { text: "Finding the apps to stop", part: null }
    return {
      text: `${p.apps_stopped} of ${count(p.apps_total, "app")} stopped`,
      part: p.apps_stopped / p.apps_total,
    }
  }
  if (phase === "volumes") {
    if (kind === "dry") return { text: "Checking the volumes", part: null }
    // it is 0 until the first look, so it does not mean that they are free
    return {
      text: p?.volumes_left ? `${count(p.volumes_left, "volume")} still in use` : "Checking the volumes",
      part: null,
    }
  }
  if (phase === "signal" && kind === "real" && p)
    return {
      text: status?.fsd_error
        ? `The signal failed: ${status.fsd_error}`
        : `${p.hosts_expected - p.hosts_up} of ${count(p.hosts_expected, "machine")} signed off`,
      part:
        status?.fsd_error || !p.hosts_expected ? null : (p.hosts_expected - p.hosts_up) / p.hosts_expected,
    }
  if (phase === "signal") return { text: "The dry run is over", part: null }
  if (phase === "restoring")
    return back && p?.apps_total
      ? {
          text: `${p.apps_stopped} of ${count(p.apps_total, "app")} are back`,
          part: p.apps_stopped / p.apps_total,
        }
      : { text: "Bringing the apps back", part: null }
  if (phase === "failed") return { text: "The apps are still stopped", part: null }
  return { text: cfg.mode === "off" ? "Automatic shutdown is off" : "Running on battery", part: null }
}

/**
 * Whether the count is of the apps that are back. The Pi uses the same one as
 * for stopping, and it only means this after it began again.
 */
function useBack({ status, course }: Live): boolean {
  const restoring = course.phase === "restoring"
  const done = status?.view?.progress.apps_stopped ?? 0
  const [was, setWas] = useState({ restoring, done, back: false })
  if (was.restoring !== restoring || was.done !== done)
    setWas({ restoring, done, back: restoring && was.restoring && (was.back || done < was.done) })
  return was.back
}

export function LiveBar() {
  const live = useLive()
  const { status, course, plan, cfg, stale } = live
  const [busy, setBusy] = useState(false)
  const back = useBack(live)
  if (!status || course.phase === "calm" || course.phase === "back") return null
  const { phase, kind, now, out } = course
  const { text, part } = stepOf(live, back)
  const next = nextOf(status, course, plan)
  const cancel = cancelOf(cfg, status, course)
  const real = kind === "real"

  const press = async (work: () => Promise<unknown>) => {
    setBusy(true)
    await work()
    setBusy(false)
  }
  const stop = () => act("cancel")
  /** Disarms first, or the trigger starts it again. A save that hangs does not hold up the cancel. */
  const stopForGood = async () => {
    const saving = change({ text: "Automatic shutdown is a dry run", set: { "power.mode": "dry" } }).then(
      () => true,
      (e: unknown) => {
        failure(`It is still armed, so the shutdown can start again. ${errorMessage(e)}`)
        return false
      }
    )
    const soon = await Promise.race([
      saving,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), PATIENCE_MS)),
    ])
    await act("cancel")
    if (soon === null && (await saving)) await act("cancel")
  }
  return (
    <section
      className={styles.bar}
      data-tone={real && phase !== "failed" ? "bad" : out ? "warn" : "plain"}
      data-test={kind === "app_stop_test" || kind === "dry" || undefined}
      aria-label="What goes on now"
    >
      <div className={styles.going}>
        <p>
          {kind === "dry" && <em>Dry run</em>}
          {kind === "app_stop_test" && <em>Test</em>}
          <strong>{text}</strong>
        </p>
        <p className={styles.counts}>
          {stale && <span>The last report. What happens now is not known.</span>}
          {next && next.secs !== null && (
            <span>
              {next.text} {next.secs === 0 ? "a moment" : exact(next.secs)}
            </span>
          )}
          {now !== null && (
            <span>
              {out ? "On battery for" : "Going on for"} {exact(now)}
            </span>
          )}
        </p>
        {part !== null && (
          <i className={styles.part} aria-hidden="true">
            <i style={{ scale: `${part} 1` }} />
          </i>
        )}
      </div>
      <div className={styles.actions}>
        {cancel?.again ? (
          <>
            <Button loading={busy} onClick={() => void press(stopForGood)}>
              Cancel and disarm
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void press(stop)}>
              Cancel once
            </Button>
          </>
        ) : cancel ? (
          <Button variant={real ? "primary" : "secondary"} loading={busy} onClick={() => void press(stop)}>
            Cancel
          </Button>
        ) : phase === "failed" ? (
          <Button loading={busy} onClick={() => void press(() => act("restore"))}>
            Bring the apps back
          </Button>
        ) : null}
      </div>
      {cancel?.again && (
        <p className={styles.why}>
          The trigger still holds, so after Cancel once the shutdown starts again at once. Cancel and disarm
          also sets automatic shutdown to dry run.
        </p>
      )}
      {phase === "signal" && real && !status.fsd_error && (
        <p className={styles.why}>The machines have the signal, so this cannot be cancelled any more.</p>
      )}
    </section>
  )
}
