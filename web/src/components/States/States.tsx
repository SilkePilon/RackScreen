// What a page shows when it has no content to show, or when what it shows does
// not work right now.

import type { ReactNode } from "react"

import { Alert } from "@/components/arc/alert/alert"
import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { EmptyState } from "@/components/arc/empty-state/empty-state"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { Coded } from "@/components/Coded/Coded"
import { startPanels } from "@/data/play"
import { useInfo, useStatus } from "@/data/queries"
import styles from "./States.module.css"

/** The four screens of the rack, dark, or with a character on each. */
export function Faces({ text = "    " }: { text?: string }) {
  return (
    <div className={styles.faces} aria-hidden="true">
      {[...text].map((char, i) => (
        <span key={i}>{char.trim()}</span>
      ))}
    </div>
  )
}

interface WholeProps {
  title: string
  description: ReactNode
  /** On the discs above the title, one character each. */
  faces?: string
  action?: ReactNode
}

/** A state that takes the whole page, with the page's heading. */
export function WholePage({ title, description, faces, action }: WholeProps) {
  return (
    <div className={styles.whole}>
      <title>{`${title} · RackScreen`}</title>
      <Faces text={faces} />
      <h1>{title}</h1>
      <p>{description}</p>
      {action}
    </div>
  )
}

/** The page before its data is there. It keeps out of sight for a moment, so a fast answer shows no flash. */
export function Loading({ shape = "rows" }: { shape?: "rack" | "rows" }) {
  return (
    <div className={styles.loading} role="status" aria-label="Loading">
      <span className={styles.title} />
      {shape === "rack" ? (
        <div className={styles.rack}>
          {[0, 1, 2, 3].map((i) => (
            <span key={i} style={{ animationDelay: `${i * 120}ms` }} />
          ))}
        </div>
      ) : (
        <div aria-hidden="true">
          <Skeleton lines={5} />
        </div>
      )}
    </div>
  )
}

interface EmptyProps {
  title: string
  /** Why it is empty. */
  description: string
  icon?: ReactNode
  /** The one next step. */
  action?: ReactNode
}
/** A part of a page that has nothing in it yet. */
export function Empty(props: EmptyProps) {
  return <EmptyState {...props} className={styles.empty} />
}

/** The Pi never answered, so there is nothing to show at all. */
export function Offline({ reason, busy, onRetry }: { reason?: string; busy: boolean; onRetry: () => void }) {
  return (
    <WholePage
      title="RackScreen does not answer"
      description={
        reason ?? "Check that the Pi is on and in the same network. This page opens as soon as it answers."
      }
      action={
        <Button loading={busy} onClick={onRetry}>
          Try again
        </Button>
      }
    />
  )
}

/** The service runs, but the panels do not. */
export function Stopped() {
  const { data: status } = useStatus()
  const state = status?.monitor.state
  const open = state === "stopped" || state === "error"
  const why = status?.monitor.error
  return (
    <Alert
      className={styles.alert}
      tone="warning"
      open={open}
      title={state === "error" ? "The panels could not start" : "The panels are stopped"}
    >
      <span className={styles.body}>
        <span>{why ? `The Pi says: ${why}` : "The screens stay dark until they are started."}</span>
        <Button size="sm" variant="secondary" onClick={() => void startPanels()}>
          Start the panels
        </Button>
      </span>
    </Alert>
  )
}

/** The config file cannot be written, so changes do not last. */
export function ReadOnly() {
  const { data: info } = useInfo()
  const hint = info?.fix_hint ?? `RackScreen may not write ${info?.config_path ?? "its config file"}.`
  const command = hint.split("`")[1]
  return (
    <Alert
      className={styles.alert}
      tone="warning"
      open={info?.config_writable === false}
      title="Changes cannot be saved"
    >
      <span className={styles.body}>
        <span>
          <Coded text={hint} />
        </span>
        {command && <CopyButton value={command} label="Copy command" />}
      </span>
    </Alert>
  )
}

/** What is wrong on every page, under its title. Nothing, as a rule. */
export function Notices() {
  return (
    <div className={styles.notices}>
      <Stopped />
      <ReadOnly />
    </div>
  )
}
