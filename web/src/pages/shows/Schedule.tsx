import { Anchor, SwitchRow, TextField, useEditable } from "@/components/Field/Field"
import { change, useValue } from "@/data/changes"
import { useStatus } from "@/data/queries"
import type { ShowsCfg } from "@/data/types"
import { nextShow, readMinutes, type Rack } from "./rotation"
import styles from "./Shows.module.css"

/** Whether shows come by themselves, how often, and when the next one does. */
export function Schedule({ rack }: { rack: Rack }) {
  const shows = useValue<ShowsCfg>("shows")
  const { data: status } = useStatus()
  const editable = useEditable()
  return (
    <fieldset className={styles.schedule} disabled={!editable} aria-label="Schedule">
      <Anchor path="shows.enabled">
        <SwitchRow
          label="Play shows by themselves"
          hint={nextShow(shows, rack, status?.next_show_secs)}
          checked={shows.enabled}
          disabled={!editable}
          onChange={(on) =>
            void change({
              text: on ? `A show plays every ${shows.every_mins} min` : "No show plays by itself",
              set: { "shows.enabled": on },
            })
          }
        />
      </Anchor>
      <Anchor path="shows.every_mins">
        <TextField
          label="Minutes between shows"
          value={String(shows.every_mins)}
          unit="min"
          numeric
          bare
          read={readMinutes}
          save={(mins) => change({ text: `A show every ${mins} min`, set: { "shows.every_mins": mins } })}
        />
      </Anchor>
    </fieldset>
  )
}
