import { useRef, useState } from "react"
import { ArrowRight, CircleAlert } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog"
import { useAsked } from "@/components/Ask"
import { errorMessage } from "@/data/api"
import { useConfig, useSecret } from "@/data/changes"
import { useInfo, useTailscale } from "@/data/queries"
import type { ApplyKind, PowerCfg, WebCfg } from "@/data/types"
import { count } from "@/data/words"
import { outcomeOf } from "./web"
import type { Change } from "./yaml"
import styles from "./Configuration.module.css"
import page from "./Advanced.module.css"

export interface Proposal {
  yaml: string
  /** The name of an uploaded file; null for the editor. */
  from: string | null
  apply: ApplyKind
  /** The shutdown by this file, as the Pi reads it. */
  power: PowerCfg
  changes: Change[]
  /** A message without the secrets of the file. */
  scrub: (message: string) => string
}

const WHAT: Record<ApplyKind, string> = {
  none: "Nothing restarts.",
  live: "The screens keep running.",
  monitor: "The panels restart, so the screens are dark for a few seconds.",
  process: "The service restarts, so the screens are dark for a few seconds.",
}

/** What will be different, before it is. There is no undo after it. */
export function Review(props: {
  proposal: Proposal | null
  /** The Pi has another file than the one that was edited. */
  moved: boolean
  onClose: () => void
  onSave: (proposal: Proposal) => Promise<void>
}) {
  const { proposal, moved, onClose, onSave } = props
  const [last, setLast] = useState(proposal)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const stay = useRef<HTMLButtonElement>(null)
  if (proposal && proposal !== last) {
    setLast(proposal)
    setError(null)
  }
  const shown = proposal ?? last
  // what the shutdown has to ask takes its place, and gives it back
  const asked = useAsked() !== null
  const warning = useWarning(shown)
  if (!shown) return null
  const gone = shown.changes.filter((c) => c.from === null && c.what === "removed")
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSave(shown)
    } catch (e) {
      setError(shown.scrub(errorMessage(e)))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={proposal !== null && !asked} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className={styles.review}
        title={`${count(shown.changes.length, "setting")} will change`}
        description={`${WHAT[shown.apply]} There is no undo for this.`}
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          stay.current?.focus()
        }}
      >
        <ul className={styles.changes} tabIndex={0} aria-label="What will change">
          {shown.changes.map((c) => (
            <li key={c.path}>
              <b>{c.name}</b>
              {c.from === null ? (
                <span>{SECRET[c.what]}</span>
              ) : (
                <span>
                  <s>{c.from}</s>
                  <ArrowRight size={14} strokeWidth={2} role="img" aria-label="becomes" />
                  <ins>{c.to}</ins>
                </span>
              )}
            </li>
          ))}
        </ul>
        {gone.length > 0 && (
          <Warning>
            {count(gone.length, "password or token", "passwords and tokens")} will be gone, because the file
            does not have {gone.length > 1 ? "them" : "it"}.
          </Warning>
        )}
        {moved && !shown.from && (
          <Warning>
            The config was changed somewhere else after you began. What is in this list and you did not change
            goes back to how it was.
          </Warning>
        )}
        {warning && <Warning bad={warning.danger}>{warning.text}</Warning>}
        {error && (
          <p className={page.bad} role="alert">
            Not saved. {error}
          </p>
        )}
        <div className={page.actions}>
          <Button loading={busy} variant={warning?.danger ? "danger" : "primary"} onClick={() => void save()}>
            {shown.apply === "live" ? "Save" : "Save and restart"}
          </Button>
          <Button ref={stay} variant="ghost" disabled={busy} onClick={onClose}>
            Do not save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const SECRET = { changed: "Gets another value", added: "Is set", removed: "Is removed" }

function Warning({ bad, children }: { bad?: boolean; children: React.ReactNode }) {
  return (
    <p className={page.warning} data-tone={bad ? "bad" : undefined}>
      <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}

/** A file can move the web page too, or take its password away. */
function useWarning(proposal: Proposal | null) {
  const { web } = useConfig()
  const password = useSecret("web.password")
  const { data: info } = useInfo()
  const { data: tailscale } = useTailscale()
  if (!proposal || proposal.apply !== "process") return null
  const to = (path: string) => proposal.changes.find((c) => c.path === path)
  const next: WebCfg = {
    ...web,
    enabled: to("web.enabled") ? to("web.enabled")!.to === "On" : web.enabled,
    bind: to("web.bind")?.to ?? web.bind,
    port: Number(to("web.port")?.to ?? web.port),
  }
  const secret = to("web.password")
  const login = secret ? secret.what !== "removed" : password
  if (next.enabled === web.enabled && next.bind === web.bind && next.port === web.port)
    return {
      danger: false,
      text: login
        ? "After that everyone logs in again, with the password of this file."
        : "After that anyone in your network can open this page.",
    }
  return outcomeOf(web, next, {
    here: location,
    addresses: info?.addresses ?? [],
    password: login,
    shared: tailscale?.serve.on ?? false,
    path: info?.config_path ?? "the config file",
  })
}
