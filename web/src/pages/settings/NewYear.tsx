import { Play } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { Select } from "@/components/arc/select/select"
import { Anchor, SwitchRow, useEditable } from "@/components/Field/Field"
import { ShowArt } from "@/components/ShowArt/ShowArt"
import { change, useConfig, useValue } from "@/data/changes"
import { inTheWay, playShow } from "@/data/play"
import { usePower, useStatus } from "@/data/queries"
import type { NewYearCfg } from "@/data/types"
import { Section } from "./Section"
import page from "./Settings.module.css"
import styles from "./NewYear.module.css"

const RIGHTMOST = "last"
/** Hours before midnight. */
const STARTS: Record<number, string> = {
  99: "4 days before",
  48: "2 days before",
  24: "All of New Year's Eve",
  12: "At noon",
  6: "At 18:00",
  3: "At 21:00",
  1: "At 23:00",
}

/** The countdown on the last day of the year, and a look at what midnight brings. */
export function NewYear() {
  const cfg = useValue<NewYearCfg>("new_year")
  const { screens } = useConfig()
  const { data: status } = useStatus()
  const { data: power } = usePower()
  const editable = useEditable()
  const why = inTheWay(status, power?.view?.takeover)
  const starts = STARTS[cfg.hours] ? STARTS : { ...STARTS, [cfg.hours]: `${cfg.hours} hours before midnight` }

  return (
    <Section
      id="new-year"
      title="New Year"
      about="One screen counts down on New Year's Eve. The last minute and the fireworks are on every screen, also when they are asleep."
    >
      <div className={styles.row}>
        <div className={styles.art}>
          <ShowArt id="new-year" />
          <Button
            variant="secondary"
            disabled={!status || why !== null}
            onClick={() => void playShow("new-year")}
          >
            <Play size={16} strokeWidth={1.75} aria-hidden="true" /> Play the last minute
          </Button>
          {why && <p className={page.quiet}>{why}</p>}
        </div>
        <fieldset className={styles.fields} disabled={!editable}>
          <Anchor path="new_year.enabled">
            <SwitchRow
              label="Count down to the new year"
              checked={cfg.enabled}
              disabled={!editable}
              onChange={(on) =>
                void change({
                  text: on ? "The New Year countdown is on" : "The New Year countdown is off",
                  set: { "new_year.enabled": on },
                }).catch(() => {})
              }
            />
          </Anchor>
          <Anchor path="new_year.screen">
            <Select
              label="Screen"
              disabled={!editable || !cfg.enabled}
              value={cfg.screen == null ? RIGHTMOST : String(cfg.screen)}
              onValueChange={(v) =>
                void change({
                  text: `The countdown is on ${v === RIGHTMOST ? "the rightmost screen" : `Screen ${Number(v) + 1}`}`,
                  set: { "new_year.screen": v === RIGHTMOST ? null : Number(v) },
                }).catch(() => {})
              }
              options={[
                { value: RIGHTMOST, label: "The rightmost" },
                ...screens.map((_, i) => ({ value: String(i), label: `Screen ${i + 1}` })),
              ]}
            />
          </Anchor>
          <Anchor path="new_year.hours">
            <Select
              label="Starts"
              disabled={!editable || !cfg.enabled}
              value={String(cfg.hours)}
              onValueChange={(v) =>
                void change({
                  text: `The countdown starts: ${starts[Number(v)].toLowerCase()}`,
                  set: { "new_year.hours": Number(v) },
                }).catch(() => {})
              }
              options={Object.entries(starts)
                .sort(([a], [b]) => Number(b) - Number(a))
                .map(([value, label]) => ({ value, label }))}
            />
          </Anchor>
        </fieldset>
      </div>
    </Section>
  )
}
