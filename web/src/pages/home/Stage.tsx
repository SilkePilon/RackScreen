import { useRef, useState } from "react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useNavigate } from "react-router"

import { useCaption } from "@/app/caption"
import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Disc } from "@/components/Disc/Disc"
import { Library, preloadLibrary } from "@/components/Library/Library"
import { LoopLine } from "@/components/LoopLine/LoopLine"
import { Roll } from "@/components/Roll/Roll"
import { showWidget, type Playing } from "@/data/play"
import type { RackScreen, RackState } from "@/data/rack"
import { StopButton, useFocusAfter } from "./Health"
import styles from "./Home.module.css"

const HOLD_SECS = 30

interface Props {
  screen: RackScreen
  state: RackState
  playing: Playing | null
  /** Why nothing can go on the screen now. */
  blocked: string | null
}

/** One screen as it is now, with what it shows and what comes. A click shows something else on it. */
export function Stage({ screen, state, playing, blocked }: Props) {
  const [picking, setPicking] = useState(false)
  const navigate = useNavigate()
  const { name, left, then, held, several } = useCaption(screen, state, playing)
  const reduced = useReducedMotion()
  const disc = useRef<HTMLButtonElement>(null)
  useFocusAfter(held, disc)
  return (
    <li className={styles.stage}>
      <button
        ref={disc}
        type="button"
        className={styles.disc}
        aria-haspopup="dialog"
        aria-label={`${screen.name}${name ? ` shows ${name}` : ""}. Show something else`}
        onClick={() => setPicking(true)}
        onPointerEnter={preloadLibrary}
        onFocus={preloadLibrary}
      >
        <Disc screen={screen.index} />
        <span className={styles.hint} aria-hidden="true">
          Show something else
        </span>
      </button>
      <div className={styles.caption}>
        <div className={styles.name}>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.h3
              key={name}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduced ? 0 : motionTokens.duration.standard }}
            >
              {name || "\u00a0"}
            </motion.h3>
          </AnimatePresence>
          {left !== null && (
            <span className={styles.left}>
              {typeof left === "number" ? <Roll value={left} unit="s" /> : left}
            </span>
          )}
        </div>
        <LoopLine screen={screen} idle={state !== "on" && state !== "show"} />
        <div className={styles.then}>
          <p>{then || "\u00a0"}</p>
          {held && <StopButton label={several ? "Stop all" : "Stop"} />}
        </div>
      </div>
      <Library
        open={picking}
        onClose={() => setPicking(false)}
        title={`Show on ${screen.name}`}
        description={`For ${HOLD_SECS} seconds, then its own loop goes on.`}
        purpose="now"
        blocked={blocked}
        onPick={(widget) => void showWidget(widget.id, screen.index, HOLD_SECS)}
        footer={(close) => (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              close()
              void navigate(`/screens#screen-${screen.index + 1}`)
            }}
          >
            Edit {screen.name}
          </Button>
        )}
      />
    </li>
  )
}
