import { ChevronDown } from "lucide-react"

import { NumberField } from "@/components/arc/number-field/number-field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover"
import { Roll } from "@/components/Roll/Roll"
import { change } from "@/data/changes"
import { SETTINGS } from "@/data/settings"
import { lengthText, MAX_SECS, MIN_SECS } from "./layout"
import { useSettled } from "./settled"
import styles from "./Timeline.module.css"

interface Props {
  screen: number
  /** Its `cycle_secs`: for widgets without a time of their own. */
  secs: number
  /** How long one round takes; null when there is nothing to change to. */
  round: number | null
  /** The names of the widgets that follow the screen's time. */
  followers: string[]
  editable: boolean
  /** Without the name of the screen, where that is above it already. */
  short?: boolean
  id?: string
}

/** The screen in front of its track, with the length of its loop. It opens the time that its widgets have. */
export function ScreenTime({ screen, secs, round, followers, editable, short = false, id }: Props) {
  const name = `Screen ${screen + 1}`
  const length =
    round === null ? "Always on" : round < 100 ? <Roll value={round} unit="s" /> : lengthText(round)
  return (
    <Popover>
      <PopoverTrigger id={id} className={styles.screen} aria-label={`${name}, seconds per widget`}>
        {!short && <b>{name}</b>}
        <span>
          {length}
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
        </span>
      </PopoverTrigger>
      <PopoverContent align={short ? "end" : "start"} className={styles.time} aria-label={`${name}, time`}>
        <Time screen={screen} secs={secs} followers={followers} editable={editable} />
      </PopoverContent>
    </Popover>
  )
}

const names = (all: string[]) =>
  all.length > 3 ? `${all.length} widgets` : all.join(", ").replace(/, ([^,]*)$/, " and $1")

function Time({
  screen,
  secs,
  followers,
  editable,
}: Pick<Props, "screen" | "secs" | "followers" | "editable">) {
  const [shown, set] = useSettled(secs, (value) => {
    if (value !== secs)
      void change({
        text: `Screen ${screen + 1} shows a widget for ${value} s`,
        set: { [`screens.${screen}.cycle_secs`]: value },
        key: `cycle:${screen}`,
      })
  })
  return (
    <>
      <NumberField
        label={SETTINGS["screens.*.cycle_secs"].title}
        suffix=" s"
        min={MIN_SECS}
        max={MAX_SECS}
        largeStep={5}
        value={shown}
        onValueChange={set}
        disabled={!editable}
      />
      <p>
        {followers.length > 0
          ? `For ${names(followers)}, and for new widgets on Screen ${screen + 1}. A widget with a time of its own keeps it.`
          : `For new widgets. All that are on Screen ${screen + 1} now have a time of their own.`}
      </p>
    </>
  )
}
