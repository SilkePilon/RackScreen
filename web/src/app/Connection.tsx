import { CircleAlert, LoaderCircle } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"

import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { useRestart, type Restart } from "@/data/restart"
import { useLost } from "./lost"
import styles from "./Connection.module.css"

const RESTART: Record<Restart["state"], string> = {
  waiting: "RackScreen restarts. This takes a few seconds.",
  back: "RackScreen is back. Loading the page again.",
  lost: "RackScreen did not come back. Check that the Pi is on.",
  off: "The web page is switched off. Switch it on again in the config file on the Pi.",
}

/** Why the page stands still: the Pi does not answer, or the service restarts. */
export function Connection() {
  const lost = useLost()
  const restart = useRestart()
  const reduced = useReducedMotion()
  const text = restart
    ? RESTART[restart.state]
    : lost
      ? "Reconnecting. This is what the rack last said."
      : null
  const over = restart?.state === "lost" || restart?.state === "off"
  const Mark = over ? CircleAlert : LoaderCircle
  return (
    <>
      <p className="sr-only" role="status">
        {text}
      </p>
      <AnimatePresence>
        {text && (
          <motion.div
            key="connection"
            className={styles.connection}
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, transition: { duration: reduced ? 0 : motionTokens.duration.exit } }}
            transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
          >
            <Mark size={16} strokeWidth={2} className={over ? styles.mark : styles.busy} aria-hidden="true" />
            <p>
              {text}
              {restart?.url && restart.state !== "off" && (
                <>
                  {" "}
                  <a href={restart.url}>Open the new address</a>
                </>
              )}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
