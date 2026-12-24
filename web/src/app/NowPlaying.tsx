import { useState } from "react"
import { Square } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { ShowArt } from "@/components/ShowArt/ShowArt"
import { stop, usePlaying, type Playing } from "@/data/play"
import styles from "./NowPlaying.module.css"

/** What runs over the loops now, with its picture and seconds. The whole of it is the stop button. */
export function NowPlaying({ inDock = false }: { inDock?: boolean }) {
  const playing = usePlaying()
  const reduced = useReducedMotion()
  const away = inDock ? { width: 0, opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }
  const there = inDock ? { width: "auto", opacity: 1 } : { opacity: 1, y: 0, scale: 1 }
  return (
    <AnimatePresence initial={false}>
      {playing && (
        <motion.div
          key="playing"
          className={styles.playing}
          data-in-dock={inDock || undefined}
          initial={away}
          animate={there}
          exit={away}
          transition={reduced ? { duration: 0 } : motionTokens.spring.morph}
        >
          <Pill key={`${playing.kind}:${playing.id}`} {...playing} />
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Pill({ kind, id, title, left, picture }: Playing) {
  const [stopping, setStopping] = useState(false)
  return (
    <button
      type="button"
      className={styles.pill}
      aria-label={`Stop ${title}`}
      aria-disabled={stopping || undefined}
      onClick={() => {
        if (stopping) return
        setStopping(true)
        stop().catch(() => setStopping(false))
      }}
    >
      {kind === "show" ? (
        <ShowArt id={id} playing className={styles.strip} />
      ) : (
        <img className={styles.round} src={picture} alt="" width={32} height={32} draggable={false} />
      )}
      <span className={styles.title}>{title}</span>
      <span className={styles.left}>{left} s</span>
      <Square size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
    </button>
  )
}
