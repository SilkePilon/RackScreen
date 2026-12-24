import { memo, useLayoutEffect, useRef } from "react"
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  type MotionStyle,
  type MotionValue,
} from "motion/react"
import { EyeOff, GripVertical, TriangleAlert } from "lucide-react"

import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { Roll } from "@/components/Roll/Roll"
import type { ScreenStatus } from "@/data/types"
import { Marker } from "./Marker"
import styles from "./Timeline.module.css"

/** What a drag moves by hand. */
export interface Handle {
  el: HTMLElement
  x: MotionValue<number>
  y: MotionValue<number>
}

export interface BlockProps {
  id: number
  name: string
  picture: string
  color: string
  secs: number
  /** Its time as it is drawn: between two stops while its edge is pulled. */
  drawn: number
  x: number
  y: number
  width: number
  height: number
  /** The width of the board. A block does not glide when that changes. */
  view: number
  tall: boolean
  label: string
  /** `passed`: the rack leaves it out for now. `empty`: it comes on the screen without data. */
  lack: "passed" | "empty" | null
  /** Picked up. A pointer then says where it is, the keys give it a place. */
  lifted: "pointer" | "keys" | null
  sizing: boolean
  /** Goes to its place at once, because a pointer has the edge of a block. */
  tight: boolean
  /** In the bubble above it, over its name. */
  tip: string | null
  open: boolean
  tabStop: boolean
  /** The report of its screen, while this is the block that is on. */
  status: ScreenStatus | null
  paused: boolean
  editable: boolean
  register: (id: number, handle: Handle | null) => void
}

/** One widget on a track. Every edit, undo and change from elsewhere makes it glide to its place. */
export const Block = memo(function Block(p: BlockProps) {
  const { id, x: toX, y: toY, width: toW, height: toH, view, lifted, tight, register } = p
  const ref = useRef<HTMLButtonElement>(null)
  const reduced = useReducedMotion()
  const x = useMotionValue(toX)
  const y = useMotionValue(toY)
  const w = useMotionValue(toW)
  const h = useMotionValue(toH)
  const last = useRef({ view, lifted })

  useLayoutEffect(() => {
    register(id, { el: ref.current!, x, y })
    return () => register(id, null)
  }, [id, register, x, y])

  useLayoutEffect(() => {
    const before = last.current
    last.current = { view, lifted }
    const goals: [MotionValue<number>, number][] = [
      [w, toW],
      [h, toH],
    ]
    if (lifted !== "pointer") goals.push([x, toX], [y, toY])
    if (reduced || tight || before.view !== view) {
      goals.forEach(([value, to]) => value.jump(to))
      return
    }
    // it lands over the others, not under them
    const el = ref.current
    if (before.lifted && !lifted && el) el.dataset.landing = ""
    const runs = goals
      .filter(([value, to]) => Math.abs(value.get() - to) > 0.1)
      .map(([value, to]) => animate(value, to, motionTokens.spring.smooth))
    void Promise.all(runs).then(() => delete el?.dataset.landing)
    return () => runs.forEach((r) => r.stop())
  }, [toX, toY, toW, toH, view, lifted, tight, reduced, x, y, w, h])

  const Mark = p.lack === "passed" ? EyeOff : TriangleAlert
  const fade = { duration: reduced ? 0 : motionTokens.duration.standard }
  return (
    <motion.button
      ref={ref}
      type="button"
      className={styles.block}
      style={{ x, y, width: w, height: h, "--c": p.color } as MotionStyle}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: reduced ? 0 : motionTokens.duration.exit } }}
      transition={fade}
      tabIndex={p.tabStop ? 0 : -1}
      aria-label={p.label}
      aria-describedby="timeline-keys"
      aria-haspopup="dialog"
      aria-expanded={p.open}
      data-block={id}
      data-now={(p.status !== null && !p.paused) || undefined}
      data-lack={p.lack ?? undefined}
      data-lifted={lifted ?? undefined}
      data-sizing={p.sizing || undefined}
      data-open={p.open || undefined}
      data-fixed={!p.editable || undefined}
    >
      {p.status && lifted === null && (
        <Marker
          status={p.status}
          secs={p.drawn}
          length={p.tall ? toH : toW}
          tall={p.tall}
          paused={p.paused}
        />
      )}
      <img className={styles.face} src={p.picture} alt="" width={56} height={56} draggable={false} />
      <span className={styles.words}>
        <b>{p.name}</b>
        <span className={styles.secs}>
          {p.lack && <Mark size={13} strokeWidth={2} aria-hidden="true" />}
          <Roll value={p.secs} unit="s" />
        </span>
      </span>
      {p.tall && p.editable && (
        <span className={styles.grip} data-hand="move" aria-hidden="true">
          <GripVertical size={18} strokeWidth={1.75} />
        </span>
      )}
      {p.editable && <span className={styles.edge} data-hand="size" aria-hidden="true" />}
      <span className={styles.tip} data-always={p.tip !== null || undefined} aria-hidden="true">
        {p.tip ?? `${p.name}, ${p.secs}\u00a0s`}
      </span>
    </motion.button>
  )
})
