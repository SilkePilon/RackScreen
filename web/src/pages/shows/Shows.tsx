import { useRef, useState } from "react"

import { useLost } from "@/app/lost"
import { AskDialog } from "@/components/Ask"
import { Notices } from "@/components/States/States"
import { useValue } from "@/data/changes"
import { inTheWay, usePlaying } from "@/data/play"
import { useShows, useStatus } from "@/data/queries"
import { useRack } from "@/data/rack"
import { recentShows } from "@/data/recent-shows"
import { Arrangement } from "./Arrangement"
import { Gallery } from "./Gallery"
import { Gifs } from "./Gifs"
import { Hero } from "./Hero"
import { rotationOf, whyNot } from "./rotation"
import { Schedule } from "./Schedule"
import styles from "./Shows.module.css"

/** Pixel shows and GIFs: play one, and choose what plays by itself. */
export default function Shows() {
  const { data: shows = [] } = useShows()
  const { data: status } = useStatus()
  const list = useValue<string[] | undefined>("shows.list")
  const { screens, state } = useRack()
  const lost = useLost()
  const playing = usePlaying()
  const rack = { state, lost, screens: screens.length }

  const all = shows.map((s) => s.id)
  const on = playing?.kind === "show" ? playing.id : null
  const [chosen, setChosen] = useState<string | null>(null)
  // a show that starts takes the stage, whoever started it
  const [last, setLast] = useState<string | null>(null)
  if (on !== last) {
    setLast(on)
    if (on !== null) setChosen(on)
  }
  const [first] = useState(
    () => recentShows().find((id) => all.includes(id)) ?? rotationOf(all, list)[0] ?? all[0] ?? null
  )
  const staged = shows.find((s) => s.id === chosen) ?? shows.find((s) => s.id === first) ?? shows[0]

  const play = useRef<HTMLButtonElement>(null)
  const stage = (id: string) => {
    setChosen(id)
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches
    window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" })
    play.current?.focus({ preventScroll: true })
  }

  const why = whyNot(rack)
  // a GIF also plays on a rack of one screen
  const covered = lost ? "RackScreen does not answer." : inTheWay(status, state === "outage")
  return (
    <div className={styles.page}>
      <title>Shows · RackScreen</title>
      <h1 className="sr-only">Shows</h1>
      <div className={styles.notices}>
        <Notices />
      </div>
      {staged && (
        <Hero
          show={staged}
          shows={shows}
          screens={screens.length}
          playing={playing}
          why={why}
          button={play}
          onChoose={setChosen}
        />
      )}
      <Schedule rack={rack} />
      <Gallery shows={shows} staged={staged?.id ?? null} playing={playing} why={why} onStage={stage} />
      <Gifs playing={playing} why={covered} />
      {screens.length > 1 && <Arrangement screens={screens.length} why={covered} />}
      <AskDialog />
    </div>
  )
}
