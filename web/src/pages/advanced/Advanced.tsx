import { useEffect, useState } from "react"
import { Link, Navigate, useBlocker, useNavigate, useParams } from "react-router"

import { Button } from "@/components/arc/button/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/arc/tabs/tabs"
import { ask, AskDialog } from "@/components/Ask"
import { useEditable } from "@/components/Field/Field"
import { Page } from "@/components/Page/Page"
import { count, list } from "@/data/words"
import { Calibration } from "./Calibration"
import { Configuration } from "./Configuration"
import { discard, editFile, namesOf, saveDraft, unsaved, useDraft, useFileEdit } from "./draft"
import { Logs } from "./Logs"
import { Rendering } from "./Rendering"
import { TABS, type Tab } from "./tabs"
import { Thresholds } from "./Thresholds"
import { troubleIn } from "./wiring"
import styles from "./Advanced.module.css"

const BODY: Record<Tab["id"], () => React.ReactNode> = {
  calibration: Calibration,
  rendering: Rendering,
  thresholds: Thresholds,
  configuration: Configuration,
  logs: Logs,
}
const HERE = "/settings/advanced"

export default function Advanced() {
  const { tab } = useParams()
  const navigate = useNavigate()
  const now = TABS.find((t) => t.id === tab)
  useLeaving()
  if (!now) return <Navigate to={`${HERE}/${TABS[0].id}`} replace />
  const Body = BODY[now.id]
  return (
    <>
      <Page title="Advanced">
        <title>{`${now.name} · RackScreen`}</title>
        <Tabs
          value={now.id}
          onValueChange={(id) => void navigate(`${HERE}/${id}`, { preventScrollReset: true })}
        >
          <div className={styles.top}>
            <TabsList aria-label="Advanced">
              {TABS.map(({ id, name }) => (
                <TabsTrigger key={id} value={id}>
                  {name}
                </TabsTrigger>
              ))}
            </TabsList>
            <Link to="/settings">Back to Settings</Link>
          </div>
          <TabsContent key={now.id} value={now.id} forceMount className={styles.body} tabIndex={-1}>
            <Body />
          </TabsContent>
        </Tabs>
        <Waiting />
      </Page>
      <AskDialog />
    </>
  )
}

/** The changes that are not saved yet, whatever tab is open. */
function Waiting() {
  const { config, values, count: waiting } = useDraft()
  const editable = useEditable()
  const [busy, setBusy] = useState(false)
  if (!waiting) return null
  const wrong = troubleIn(config.screens)
  const names = namesOf(values)
  return (
    <div
      className={styles.bar}
      data-wrong={wrong.length > 0 || undefined}
      role="region"
      aria-label="Not saved yet"
    >
      <div>
        <strong>{count(waiting, "change")} not saved</strong>
        <p>
          {wrong.length > 0
            ? `Correct the wiring of Screen ${list([...new Set(wrong.map((t) => t.screen + 1))])} first. This cannot work.`
            : `${names.length > 3 ? "" : `${names.join(", ")}. `}The panels restart, so the screens are dark for a few seconds.`}
        </p>
      </div>
      <div className={styles.actions}>
        <Button variant="ghost" disabled={busy} onClick={discard}>
          Discard
        </Button>
        <Button
          loading={busy}
          disabled={!editable || wrong.length > 0}
          onClick={() => {
            setBusy(true)
            void saveDraft()
              .catch(() => {})
              .finally(() => setBusy(false))
          }}
        >
          Save and restart the panels
        </Button>
      </div>
    </div>
  )
}

/** Asks before unsaved work is lost: by a link to another page, or by closing this one. */
function useLeaving() {
  const blocker = useBlocker(({ nextLocation }) => unsaved() && !nextLocation.pathname.startsWith(HERE))
  useEffect(() => {
    if (blocker.state !== "blocked") return
    void ask({
      title: "Leave without saving?",
      text: "What you changed on Advanced is not saved, and will be gone.",
      go: "Leave",
      danger: true,
    }).then((yes) => {
      if (!yes) return blocker.reset()
      discard()
      editFile(null)
      blocker.proceed()
    })
  }, [blocker])
  const { count } = useDraft()
  const edited = useFileEdit() !== null
  const dirty = count > 0 || edited
  useEffect(() => {
    if (!dirty) return
    const stay = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener("beforeunload", stay)
    return () => window.removeEventListener("beforeunload", stay)
  }, [dirty])
}
