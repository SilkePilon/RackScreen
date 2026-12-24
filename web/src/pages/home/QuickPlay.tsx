import { useState } from "react"

import { ShowTile } from "@/components/ShowTile/ShowTile"
import { useValue } from "@/data/changes"
import type { Playing } from "@/data/play"
import { useShows } from "@/data/queries"
import { quickShows, recentShows } from "@/data/recent-shows"
import styles from "./Home.module.css"

const COUNT = 6

/** Six shows at hand. Their order stays while the page is open, so a click moves nothing. */
export function QuickPlay({ playing, blocked }: { playing: Playing | null; blocked: string | null }) {
  const { data: shows } = useShows()
  const rotation = useValue<string[] | undefined>("shows.list")
  const [recent] = useState(recentShows)
  const all = shows ?? []
  const ids = quickShows(
    all.map((s) => s.id),
    rotation,
    recent,
    COUNT
  )
  return (
    <div className={styles.quick}>
      {ids.map((id) => (
        <ShowTile
          key={id}
          id={id}
          title={all.find((s) => s.id === id)?.title ?? id}
          left={playing?.kind === "show" && playing.id === id ? playing.left : null}
          blocked={blocked}
        />
      ))}
    </div>
  )
}
