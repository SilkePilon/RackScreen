import { AskDialog } from "@/components/Ask"
import { Page } from "@/components/Page/Page"
import { useEditable } from "@/components/Field/Field"
import { Act } from "./Act"
import { Hero } from "./Hero"
import { LiveBar } from "./LiveBar"
import { LiveProvider, useReport } from "./live"
import { Log } from "./Log"
import { Machines } from "./Machines"
import { More } from "./More"
import { PlanSection } from "./PlanSection"
import { Setup } from "./Setup"
import { Triggers } from "./Triggers"
import styles from "./Power.module.css"

/** The UPS and the safe shutdown: how it is now, what happens when the power fails, and what does it. */
export default function Power() {
  const live = useReport()
  const editable = useEditable()
  return (
    <LiveProvider value={live}>
      <Page title="Power">
        <LiveBar />
        <Hero />
        <PlanSection />
        <fieldset className={styles.set} disabled={!editable}>
          <Triggers />
        </fieldset>
        <Machines />
        <Act />
        <Setup />
        <Log />
        <More />
      </Page>
      <AskDialog />
    </LiveProvider>
  )
}
