import { useEffect, useRef, useState, type FocusEvent } from "react"
import { Check, LoaderCircle, TriangleAlert, X } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { Button } from "@/components/arc/button/button"
import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Coded } from "@/components/Coded/Coded"
import { dismiss, undo, useTray, type Tray as Message } from "@/data/changes"
import styles from "./Tray.module.css"

const STAY_MS = 8000
/** What is left of it after the pointer or the focus went away. */
const LINGER_MS = 4000

const MARKS = { saving: LoaderCircle, saved: Check, failed: TriangleAlert }

/** Says what just changed, above the dock, with the way back or another try. */
export function Tray() {
  const tray = useTray()
  const failed = tray?.state === "failed"
  return (
    <>
      <p className="sr-only" role="status">
        {failed ? "" : tray?.text}
      </p>
      <p className="sr-only" role="alert">
        {failed ? tray.text : ""}
      </p>
      <AnimatePresence>{tray && <Card key="tray" {...tray} />}</AnimatePresence>
    </>
  )
}

/** It goes by itself, but not under a pointer or the focus, and a failure waits for an answer. */
function useStay(id: number, state: Message["state"]) {
  const [held, setHeld] = useState(false)
  const wasHeld = useRef(0)
  useEffect(() => {
    if (held) {
      wasHeld.current = id
      return
    }
    if (state !== "saved") return
    const timer = setTimeout(() => dismiss(id), wasHeld.current === id ? LINGER_MS : STAY_MS)
    return () => clearTimeout(timer)
  }, [id, state, held])
  return setHeld
}

function Card({ id, text, state, undo: canUndo, retry }: Message) {
  const setHeld = useStay(id, state)
  const reduced = useReducedMotion()
  /** What had the focus before the tray; it gets it back when a button here has done its work. */
  const before = useRef<HTMLElement | null>(null)
  const Mark = MARKS[state]
  const smooth = reduced ? { duration: 0 } : motionTokens.spring.smooth
  const fade = {
    initial: { opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
    transition: { duration: reduced ? 0 : motionTokens.duration.fast },
  }

  const answer = (act: () => void) => {
    before.current?.focus({ preventScroll: true })
    setHeld(false)
    act()
  }
  const inside = (e: FocusEvent) => e.currentTarget.contains(e.relatedTarget)

  return (
    <motion.div
      layout
      layoutDependency={`${text}${state}${canUndo}`}
      className={styles.tray}
      data-state={state}
      data-plain={(!canUndo && state !== "failed") || undefined}
      style={{ borderRadius: 24 }}
      initial={{ opacity: 0, y: 16, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 10, transition: { duration: reduced ? 0 : motionTokens.duration.exit } }}
      transition={smooth}
      onPointerEnter={(e) => e.pointerType !== "touch" && setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={(e) => {
        if (inside(e)) return
        before.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null
        setHeld(true)
      }}
      onBlur={(e) => {
        if (!inside(e)) setHeld(false)
      }}
    >
      <motion.span layout="position" transition={smooth} className={styles.mark} aria-hidden="true">
        <AnimatePresence initial={false}>
          <motion.span key={state} {...fade}>
            <Mark size={16} strokeWidth={2} />
          </motion.span>
        </AnimatePresence>
      </motion.span>
      <motion.div layout="position" transition={smooth} className={styles.text}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.p key={text} {...fade}>
            <Coded text={text} />
          </motion.p>
        </AnimatePresence>
      </motion.div>
      <motion.div layout="position" transition={smooth} className={styles.actions}>
        {canUndo && state !== "failed" && (
          <Button
            size="sm"
            variant="secondary"
            aria-keyshortcuts="Control+Z Meta+Z"
            onClick={() => answer(undo)}
          >
            Undo
          </Button>
        )}
        {state === "failed" && retry && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              answer(() => {
                dismiss(id)
                retry()
              })
            }
          >
            Try again
          </Button>
        )}
        {state === "failed" && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Close this message"
            onClick={() => answer(() => dismiss(id))}
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </Button>
        )}
      </motion.div>
    </motion.div>
  )
}
