import { useState, type CSSProperties } from "react"

import { RadioCards } from "@/components/arc/radio-cards/radio-cards"
import Slider from "@/components/arc/slider/slider"
import { Disc } from "@/components/Disc/Disc"
import { Anchor, useEditable } from "@/components/Field/Field"
import { change, useValue } from "@/data/changes"
import { inTheWay, setNight } from "@/data/play"
import { useStatus } from "@/data/queries"
import type { NightCfg, NightMode, Status } from "@/data/types"
import { duration } from "@/data/words"
import { clockSays, minutesOf } from "./night"
import { Night } from "./Night"
import { useMinute } from "./useMinute"
import styles from "./Settings.module.css"

const percent = (v: number) => `${Math.round(v)}%`

/** What the screens do now and why, and when that changes. `asked` was clicked, and the Pi has not said it yet. */
function stateOf(
  status: Status | undefined,
  asked: NightMode | null,
  night: NightCfg,
  now: number
): { title: string; text: string } {
  if (!status) return { title: "Display", text: "The Pi has not said yet what the screens do." }
  const { state } = status.monitor
  if (state === "stopped" || state === "error")
    return { title: "The screens are off", text: "The panels are stopped, so nothing can be seen on them." }
  if (state === "starting") return { title: "The screens start", text: "They are on in a few seconds." }
  const { active } = status.night
  const mode = asked ?? status.night.mode
  if (mode === "on")
    return {
      title: "The screens are asleep",
      text: "You turned them down. They stay asleep until you change that.",
    }
  if (mode === "off")
    return { title: "The screens are awake", text: "They stay awake, also at night, until you change that." }
  const title = active ? "The screens are asleep" : "The screens are awake"
  const [start, end] = [minutesOf(night.start), minutesOf(night.end)]
  const says = start === null || end === null ? null : clockSays(now, start, end)
  if (!night.enabled || !says) return { title, text: "There is no night, so they are always on." }
  // the clock of the Pi may be another one than the one here
  const when = says.asleep === active ? `, in ${duration(says.left * 60)}` : ""
  return {
    title,
    text: active ? `They wake at ${night.end}${when}.` : `They go to sleep at ${night.start}${when}.`,
  }
}

/** The first thing on the page: how bright the screens are, and whether they sleep. */
export function Display() {
  const { data: status } = useStatus()
  const brightness = useValue<number>("display.brightness")
  const night = useValue<NightCfg>("night")
  const editable = useEditable()
  const [draft, setDraft] = useState<number | null>(null)
  const [asked, setAsked] = useState<NightMode | null>(null)
  const now = useMinute()
  const shown = draft ?? brightness * 100
  const { title, text } = stateOf(status, asked, night, now)
  const mode = asked ?? status?.night.mode ?? "auto"
  const off = status?.monitor.state === "stopped" || status?.monitor.state === "error"

  return (
    <section id="display" className={styles.display} aria-label="Display">
      <div className={styles.hero}>
        <div className={styles.dim} style={{ "--dim": shown / 100 } as CSSProperties}>
          <Disc screen={0} label={`Screen 1 at ${percent(shown)} brightness`} />
        </div>
        <div className={styles.lead}>
          <h2>{title}</h2>
          <p>{text}</p>
          <Anchor path="display.brightness">
            <Slider
              label="Brightness"
              value={shown}
              min={10}
              max={100}
              step={5}
              format={percent}
              disabled={!editable}
              onValueChange={setDraft}
              onValueCommit={(v) => {
                change({
                  text: `Brightness is ${percent(v)}`,
                  set: { "display.brightness": Math.round(v) / 100 },
                  key: "display.brightness",
                })
                  .catch(() => {})
                  .finally(() => setDraft(null))
              }}
            />
          </Anchor>
        </div>
        <div className={styles.mode}>
          <h3 id="night-mode">Sleep</h3>
          <RadioCards
            layout="list"
            aria-labelledby="night-mode"
            value={mode}
            disabled={!status || off}
            onValueChange={(value) => {
              const mode = value as NightMode
              setAsked(mode)
              setNight(mode)
                .catch(() => {})
                .finally(() => setTimeout(() => setAsked((a) => (a === mode ? null : a)), 1500))
            }}
            options={[
              {
                value: "auto",
                label: "Follow the schedule",
                description: night.enabled
                  ? `Asleep from ${night.start} to ${night.end}.`
                  : "Always on: there is no night.",
              },
              { value: "on", label: "Asleep", description: "A dim moon on every screen, from now." },
              { value: "off", label: "Awake", description: "No sleep, also not at night." },
            ]}
          />
          <p className={styles.quiet}>
            {off
              ? inTheWay(status)
              : mode === "auto"
                ? "Asleep and Awake last until you change them, or RackScreen restarts."
                : "This lasts until you change it, or RackScreen restarts."}
          </p>
        </div>
      </div>
      <Night now={now} />
    </section>
  )
}
