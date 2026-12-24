import { useState } from "react"

import { Button } from "@/components/arc/button/button"
import { restartPanels, startPanels } from "@/data/play"
import { useStatus } from "@/data/queries"
import { File } from "./File"
import { WebAddress } from "./WebAddress"
import page from "./Advanced.module.css"

export function Configuration() {
  return (
    <>
      <WebAddress />
      <File />
      <Restart />
    </>
  )
}

function Restart() {
  const { data: status } = useStatus()
  const [busy, setBusy] = useState(false)
  const state = status?.monitor.state
  const off = state === "stopped" || state === "error"
  return (
    <section className={page.section} aria-labelledby="restart">
      <h2 id="restart">{off ? "Start the panels" : "Restart the panels"}</h2>
      <p className={page.about}>
        For a screen that stays dark or shows garbage. The screens are dark for a few seconds, and every
        source connects again. This page stays.
      </p>
      <div className={page.actions}>
        <Button
          variant="secondary"
          loading={busy || state === "starting"}
          disabled={!status}
          onClick={() => {
            setBusy(true)
            void (off ? startPanels() : restartPanels()).catch(() => {}).finally(() => setBusy(false))
          }}
        >
          {off ? "Start them" : "Restart them"}
        </Button>
      </div>
    </section>
  )
}
