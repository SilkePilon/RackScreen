import { useState, type CSSProperties, type KeyboardEvent } from "react"
import { motion, useReducedMotion } from "motion/react"
import { useLocation } from "react-router"

import { useCaption } from "@/app/caption"
import { useMedia } from "@/app/media"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Disc } from "@/components/Disc/Disc"
import { Page } from "@/components/Page/Page"
import { Roll } from "@/components/Roll/Roll"
import { Timeline } from "@/components/timeline/Timeline"
import { usePlaying, type Playing } from "@/data/play"
import { useRack, type RackScreen, type RackState } from "@/data/rack"
import styles from "./Screens.module.css"

/** The loops of all screens, or on a phone of one of them. */
export default function Screens() {
  const { screens, state } = useRack()
  const playing = usePlaying()
  const narrow = useMedia("(max-width: 820px)")
  const [selected, select] = useSelected(screens.length)
  if (!narrow)
    return (
      <Page title="Screens">
        <ol className={styles.heads} style={{ "--screens": screens.length } as CSSProperties}>
          {screens.map((s) => (
            <li key={s.index}>
              <Disc screen={s.index} size="var(--disc)" />
              <Now screen={s} state={state} playing={playing} />
            </li>
          ))}
        </ol>
        <Timeline key="all" screens={screens} state={state} />
      </Page>
    )
  return (
    <Page title="Screens">
      {screens.length > 1 && <Tabs screens={screens} selected={selected} onSelect={select} />}
      <div role="tabpanel" aria-labelledby={`screen-${selected + 1}`}>
        <Timeline
          key={selected}
          only={selected}
          screens={screens}
          state={state}
          heading={<Now screen={screens[selected]} state={state} playing={playing} />}
        />
      </div>
    </Page>
  )
}

/** The screen in the address, until another one is chosen. */
function useSelected(count: number): [number, (screen: number) => void] {
  const { hash, key } = useLocation()
  const [pick, setPick] = useState({ key: "", screen: 0 })
  const asked = /^#screen-(\d+)$/.exec(hash)
  const screen = asked && pick.key !== key ? Number(asked[1]) - 1 : pick.screen
  return [Math.min(count - 1, Math.max(0, screen)), (screen) => setPick({ key, screen })]
}

/** What a screen shows, and for how long still. */
function Now(props: { screen: RackScreen; state: RackState; playing: Playing | null }) {
  const { name, left, then, held } = useCaption(props.screen, props.state, props.playing)
  const covered = held || props.state === "show"
  return (
    <div className={styles.now}>
      <h2>{name || "\u00a0"}</h2>
      <p>{typeof left === "number" ? <Roll value={left} unit="s left" /> : (left ?? then) || "\u00a0"}</p>
      {covered && left !== null && <p>{then}</p>}
    </div>
  )
}

interface TabsProps {
  screens: RackScreen[]
  selected: number
  onSelect: (screen: number) => void
}

function Tabs({ screens, selected, onSelect }: TabsProps) {
  const reduced = useReducedMotion()
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const last = screens.length - 1
    const to = {
      ArrowLeft: selected === 0 ? last : selected - 1,
      ArrowRight: selected === last ? 0 : selected + 1,
      Home: 0,
      End: last,
    }[e.key]
    if (to === undefined) return
    e.preventDefault()
    onSelect(to)
    e.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[to]?.focus()
  }
  return (
    <div
      className={styles.tabs}
      role="tablist"
      aria-label="Screens"
      style={{ "--screens": screens.length } as CSSProperties}
      onKeyDown={onKeyDown}
    >
      {screens.map(({ index, name }) => (
        <button
          key={index}
          id={`screen-${index + 1}`}
          type="button"
          role="tab"
          aria-selected={index === selected}
          tabIndex={index === selected ? 0 : -1}
          onClick={() => onSelect(index)}
        >
          {index === selected && (
            <motion.i
              layoutId="screen-tab"
              style={{ borderRadius: 18 }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.morph}
            />
          )}
          <Disc screen={index} size="min(100%, 112px)" />
          <span>{name}</span>
        </button>
      ))}
    </div>
  )
}
