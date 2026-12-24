import { useEffect, useState } from "react"
import { ArrowRight, Check, CircleAlert } from "lucide-react"

import { useLost } from "@/app/lost"
import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { Kept } from "@/components/Ask"
import { Outside } from "@/components/Field/Field"
import { api, errorMessage } from "@/data/api"
import { failure, useSecret } from "@/data/changes"
import { useUpdate } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import { expectLogin } from "@/data/restart"
import { steady } from "@/data/steady"
import type { UpdateState } from "@/data/types"
import { Section } from "./Section"
import { outcomeOf, STAGES, type Asked, type Progress } from "./update"
import styles from "./Settings.module.css"
import own from "./Updates.module.css"

const RELEASES = "https://github.com/SilkePilon/RackScreen/releases"
const COMMAND = "sudo rackscreen update"
const KEY = "rackscreen-update"
/** After this a restart is not a normal one. */
const AWAY_MS = 90_000

function readAsked(): Asked | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Asked | null
  } catch {
    return null
  }
}
function keepAsked(asked: Asked | null) {
  if (asked) sessionStorage.setItem(KEY, JSON.stringify(asked))
  else sessionStorage.removeItem(KEY)
}

const plain = (tag: string) => tag.replace(/^v/, "")
const notes = (version: string) => `${RELEASES}/tag/v${plain(version)}`

export function Updates() {
  const { data, error, refetch } = useUpdate()
  return (
    <Section id="updates" title="Updates">
      {data ? (
        <Body update={data} />
      ) : error ? (
        <div className={styles.failed}>
          <p>The version could not be read. {errorMessage(error)}</p>
          <Button size="sm" variant="secondary" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <Skeleton lines={3} />
      )}
    </Section>
  )
}

function Body({ update }: { update: UpdateState }) {
  const [asked, setAsked] = useState(readAsked)
  const [busy, setBusy] = useState<"check" | "start" | null>(null)
  const [hidden, setHidden] = useState(false)
  const password = useSecret("web.password")
  const lost = useLost()
  const outcome = hidden ? null : outcomeOf(update, asked)
  const { current, latest, newer, can_self_update } = update

  useEffect(() => {
    if (!asked || !outcome || outcome.state === "running") return
    // the page is still the one of the old version
    if (outcome.state === "updated" && !asked.fresh) {
      keepAsked({ ...asked, fresh: true })
      location.reload()
    } else keepAsked(null)
  }, [asked, outcome])

  const check = () => {
    setBusy("check")
    api
      .update(true)
      .then((next) => queryClient.setQueryData(keys.update, next))
      .catch((e: unknown) => failure(`Not checked. ${errorMessage(e)}`))
      .finally(() => setBusy(null))
  }
  const start = async () => {
    setBusy("start")
    const next = { from: current, to: latest }
    try {
      // it ends with a restart
      await steady(["restart"])
      await api.startUpdate()
      keepAsked(next)
      setAsked(next)
      setHidden(false)
      if (password) expectLogin()
      await queryClient.invalidateQueries({ queryKey: keys.update })
    } catch (e) {
      if (!(e instanceof Kept)) failure(`The update did not start. ${errorMessage(e)}`)
    } finally {
      setBusy(null)
    }
  }

  if (outcome?.state === "running")
    return (
      <Running
        from={current}
        to={asked?.to ?? latest}
        progress={outcome.progress}
        away={lost}
        log={update.job.log}
      />
    )

  const target = newer && latest ? plain(latest) : null
  return (
    <div className={own.update}>
      <Versions from={current} to={target} />
      <div className={own.side}>
        {outcome && (
          <div className={own.outcome} data-state={outcome.state} role="status">
            {outcome.state === "failed" ? (
              <CircleAlert size={18} strokeWidth={2} aria-hidden="true" />
            ) : (
              <Check size={18} strokeWidth={2} aria-hidden="true" />
            )}
            <div>
              {outcome.state === "updated" && (
                <>
                  <b>RackScreen is now {outcome.version}</b>
                  <p>
                    <Outside href={notes(outcome.version)}>What is new</Outside>
                  </p>
                </>
              )}
              {outcome.state === "same" && (
                <>
                  <b>Nothing changed</b>
                  <p>{outcome.version} is the newest version, and it was here already.</p>
                </>
              )}
              {outcome.state === "failed" && (
                <>
                  <b>The last update did not work</b>
                  <p>
                    {outcome.why} RackScreen {outcome.version} runs as before.
                  </p>
                  <Log lines={update.job.log} />
                </>
              )}
            </div>
            {outcome.state === "failed" && (
              <Button size="sm" variant="ghost" onClick={() => setHidden(true)}>
                Hide
              </Button>
            )}
          </div>
        )}
        {target ? (
          <>
            {outcome?.state !== "failed" && <h3>Version {target} is ready</h3>}
            <p>
              <Outside href={notes(target)}>What is new in {target}</Outside>
            </p>
            {can_self_update ? (
              <>
                <p className={styles.quiet}>
                  It takes a few minutes. RackScreen restarts at the end, so the screens are dark for a few
                  seconds.{password && " Then you log in again."}
                </p>
                <div className={styles.actions}>
                  <Button loading={busy === "start"} disabled={busy !== null} onClick={() => void start()}>
                    {outcome?.state === "failed" ? "Try the update again" : `Update to ${target}`}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p>RackScreen may not update itself on this Pi. Run this on it, over SSH:</p>
                <code>{COMMAND}</code>
                <CopyButton value={COMMAND} label="Copy command" />
              </>
            )}
          </>
        ) : (
          <>
            {!outcome && (
              <>
                <h3>{latest === null ? "The newest version is not known" : "This is the newest version"}</h3>
                <p>
                  {latest === null ? (
                    "GitHub did not answer. Check that the Pi can reach the internet."
                  ) : (
                    <Outside href={notes(current)}>What is new in {current}</Outside>
                  )}
                </p>
              </>
            )}
            <div className={styles.actions}>
              <Button variant="secondary" loading={busy === "check"} onClick={check}>
                Check again
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function Versions({ from, to }: { from: string; to: string | null }) {
  return (
    <p className={own.versions}>
      <span data-old={to !== null || undefined}>{from}</span>
      {to && (
        <>
          <ArrowRight size={28} strokeWidth={1.5} role="img" aria-label="to" />
          <span>{to}</span>
        </>
      )}
    </p>
  )
}

const DOING = ["Looking at the release", "Downloading", "Installing", "RackScreen restarts"]

function Running(props: {
  from: string
  to: string | null
  progress: Progress
  away: boolean
  log: string[]
}) {
  const { from, to, progress, away, log } = props
  // the service goes away under its own update
  const stage = away ? Math.max(progress.stage, 3) : progress.stage
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!away) return
    const timer = setTimeout(() => setLate(true), AWAY_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [away])
  const pct = stage === 1 ? progress.pct : null
  const text = `${DOING[stage]}${pct === null ? "" : `, ${pct}%`}`
  return (
    <div className={own.update} data-running="">
      <Versions from={from} to={to && plain(to) !== from ? plain(to) : null} />
      <div className={own.side}>
        <h3 role="status">{text}</h3>
        <ol className={own.stages}>
          {STAGES.map((name, i) => (
            <li key={name} data-state={i < stage ? "done" : i === stage ? "now" : undefined}>
              <span>
                <i style={i === stage && pct !== null ? { scale: `${pct / 100} 1` } : undefined} />
              </span>
              {name}
            </li>
          ))}
        </ol>
        <p className={styles.quiet} role={late ? "alert" : undefined}>
          {late
            ? "The Pi has been away for longer than normal. If it stays away, look at it over SSH: journalctl -u rackscreen@*"
            : stage === 3
              ? "The screens are dark for a moment. This page goes on by itself."
              : "You can leave this page. The update goes on."}
        </p>
        <Log lines={log} />
      </div>
    </div>
  )
}

const Log = ({ lines }: { lines: string[] }) => (
  <details className={styles.details}>
    <summary>What the Pi says</summary>
    <pre>{lines.join("\n")}</pre>
  </details>
)
