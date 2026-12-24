import { useEffect, useRef } from "react"
import { ChevronDown } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { useLocation } from "react-router"

import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Disc } from "@/components/Disc/Disc"
import { SourceLogo } from "@/components/SourceLogo/SourceLogo"
import { sourceInfo } from "@/data/catalog"
import type { SourceStatus } from "@/data/types"
import { screenNames } from "./disconnect"
import { Settings } from "./Settings"
import { Story, useFaces, useFeeds } from "./Story"
import styles from "./Sources.module.css"

interface Props {
  source: SourceStatus
  open: boolean
  onToggle: () => void
  onTry: () => void
}

/** Who has nothing in hand: the page itself, or nothing because what had it is gone. */
export const idle = () =>
  !document.activeElement ||
  document.activeElement === document.body ||
  document.activeElement.tagName === "MAIN"

/** One source: its name, its widgets, the screens they are on. It opens to all there is to it. */
export function Row({ source, open, onToggle, onTry }: Props) {
  const { id, state, detail } = source
  const info = sourceInfo(id)
  const off = state === "off"
  const { all, on, screens } = useFeeds(id)
  const reduced = useReducedMotion()
  const button = useRef<HTMLButtonElement>(null)
  const { hash, state: how } = useLocation()
  const linked = open && !(how as { toggled?: boolean } | null)?.toggled

  // Someone who came for this source, or whose row moved to another list, goes on from here.
  const first = useRef(true)
  useEffect(() => {
    const fresh = first.current
    first.current = false
    if (!open || !(linked || (fresh && idle()))) return
    const frame = requestAnimationFrame(() => {
      const el = button.current
      if (!el || (hash && !idle())) return
      // after a navigation the page itself has the keyboard, as everywhere
      if (document.activeElement?.tagName !== "MAIN") el.focus({ preventScroll: true })
      el.scrollIntoView({ block: hash ? "nearest" : "start", behavior: reduced ? "auto" : "smooth" })
    })
    return () => cancelAnimationFrame(frame)
  }, [open, linked, hash, reduced])

  const feeds = [...on.values()].flat()
  const where = [...new Set(feeds)].sort()
  return (
    <li id={`source-${id}`} className={styles.item}>
      <h3>
        <button
          ref={button}
          type="button"
          className={styles.row}
          aria-expanded={open}
          aria-label={[
            info.name,
            off ? "Not set up" : detail,
            where.length ? `On ${screenNames(where)}` : null,
          ]
            .filter(Boolean)
            .join(". ")}
          onClick={onToggle}
        >
          <span className={styles.who}>
            <SourceLogo id={id} />
            <span>
              <b>{info.name}</b>
              <small>{off ? info.about : detail}</small>
            </span>
          </span>
          <span className={styles.feeds}>
            {all.map((w) => (
              <span key={w.id} data-idle={!on.has(w.id) || undefined} title={w.name}>
                <Disc widget={w.id} />
              </span>
            ))}
            {all.length === 1 && <em>{all[0].name}</em>}
            {all.length === 0 && <em>{id === "homeassistant" ? "No entities yet" : "For Shows"}</em>}
          </span>
          {off ? <span className={styles.setUp}>Set up</span> : <Places on={on} screens={screens} />}
          <ChevronDown className={styles.chevron} size={20} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </h3>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            className={styles.body}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
          >
            <Open source={source} onTry={onTry} />
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  )
}

function Open({ source, onTry }: { source: SourceStatus; onTry: () => void }) {
  const { all } = useFeeds(source.id)
  /** Room for a good look at each. */
  const few = all.length <= 2
  if (source.state !== "off")
    return (
      <div className={styles.open}>
        <Story source={source.id} />
        <Settings source={source} onTry={onTry} />
      </div>
    )
  return (
    <div className={styles.open} data-setup="">
      <div>
        <h4>What you get</h4>
        {all.length > 0 && (
          <ul className={styles.get} data-few={few || undefined}>
            {all.map((w) => (
              <li key={w.id}>
                <Disc widget={w.id} size={few ? 168 : 72} />
                <span>{w.name}</span>
                {few && <small>{w.about}</small>}
              </li>
            ))}
          </ul>
        )}
        {source.id === "homeassistant" && (
          <p className={styles.quiet}>
            Any sensor, light, lock or switch as a widget: the temperature of a room, the door, the washing
            machine.
          </p>
        )}
        {source.id === "gif-search" && (
          <p className={styles.quiet}>
            Search GIPHY and Tenor on Shows, and play what you find on all the screens. One key is enough.
          </p>
        )}
      </div>
      <Settings source={source} onTry={onTry} />
    </div>
  )
}

/** The screens from left to right, with a face on the ones that show something of the source. */
function Places({ on, screens }: { on: Map<string, number[]>; screens: number }) {
  const faces = useFaces(on, screens)
  return (
    <span className={styles.places}>
      {faces.map((face, i) => (
        <span key={i}>{face ? <Disc widget={face} /> : <i>{i + 1}</i>}</span>
      ))}
    </span>
  )
}
