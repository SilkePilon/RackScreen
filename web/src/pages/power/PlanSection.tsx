import type { ReactNode } from "react"
import { Info, TriangleAlert } from "lucide-react"

import { useLive } from "./live"
import { stepAt } from "./plan"
import { cardsOf, liveText, planText } from "./say"
import { Track } from "./Track"
import styles from "./Power.module.css"

export function Remark({
  tone = "warn",
  children,
}: {
  tone?: "warn" | "bad" | "plain"
  children: ReactNode
}) {
  const Mark = tone === "plain" ? Info : TriangleAlert
  return (
    <p className={styles.warning} data-tone={tone}>
      <Mark size={16} strokeWidth={2} aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}

const HEADS = {
  real: "The shutdown",
  dry: "The dry run",
  app_stop_test: "The app stop test",
}

export function PlanSection() {
  const { cfg, status, course, plan } = useLive()
  const cards = cardsOf(plan, cfg, status)
  const here = stepAt(plan, course.phase)
  const { kind } = course
  const warnings = status?.warnings ?? []
  const charging = warnings.find((w) => w.kind === "charging")
  const short = warnings.find((w) => w.kind === "not_enough_runtime")
  return (
    <section className={styles.section} aria-labelledby="power-plan">
      <h2 id="power-plan">
        {kind ? HEADS[kind] : course.out ? "This power failure" : "When the power fails"}
      </h2>
      <p className={styles.about}>
        {kind || course.out ? liveText(plan, cfg, status, course) : planText(plan, cfg, status)}
      </p>
      {plan.fits === false && cfg.mode !== "off" && plan.start?.by !== "failsafe" && (
        <Remark tone="bad">
          This does not fit in the battery. Machines can lose their power before they are off, so start the
          shutdown sooner.
        </Remark>
      )}
      {short && plan.fits !== false && (
        <Remark tone="bad">
          The battery does not last long enough for a shutdown right now.
          {status?.ups?.charging ? " It is charging." : ""}
        </Remark>
      )}
      {plan.overtaken && plan.fits !== false && (
        <Remark>
          If the apps take their longest, low battery comes first and powers the machines off while apps still
          run.
        </Remark>
      )}
      {charging && !short && (
        <Remark tone="plain">
          The battery is charging and at {Math.round(charging.pct)}%, so a later power failure lasts longer
          than drawn here.
        </Remark>
      )}
      <Track />
      {cards.length > 0 && (
        <ol className={styles.cards} style={{ ["--cards" as string]: cards.length }}>
          {cards.map((card, i) => (
            <li
              key={card.id}
              data-id={card.id}
              data-current={here?.id === card.id || undefined}
              aria-current={here?.id === card.id ? "step" : undefined}
            >
              {card.id === "back" ? null : <b aria-hidden="true">{i + 1}</b>}
              <div>
                <h3>{card.title}</h3>
                {(card.when || card.length) && (
                  <p className={styles.length}>
                    {card.when && <span>{card.when}</span>} {card.length && <span>{card.length}</span>}
                  </p>
                )}
                <p>{card.text}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
