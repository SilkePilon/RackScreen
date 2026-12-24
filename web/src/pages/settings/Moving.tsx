// A transition on a disc, drawn as the service does it, between two pictures.

import { useEffect, useRef, useState } from "react"
import { useReducedMotion } from "motion/react"

import { pictureOf } from "@/data/catalog"
import { CARD, showArt } from "@/data/show-art"
import { composite, effectiveDirection, STYLES } from "@/data/transitions"
import styles from "./Settings.module.css"

type Frame = Uint8ClampedArray
/** The picture of a widget, or a screen's part of a show. */
export type Picture = string | { show: string; screen: number }

const REST = 1.5
/** The moment that shows best what a style does, for a picture that stands still. */
const STILL: Partial<Record<string, number>> = { "fade-black": 0.24, cut: 0, crossfade: 0.42 }
const STILL_RANDOM = "blinds"
const RANDOM = STYLES.filter((s) => s.id !== "cut")

const loaded = new Map<string, Promise<Frame>>()
function frameOf(picture: Picture, w: number): Promise<Frame> {
  const key = `${JSON.stringify(picture)} ${w}`
  let frame = loaded.get(key)
  if (!frame) {
    frame = draw(picture, w)
    // a picture that did not load is asked for again the next time
    frame.catch(() => loaded.delete(key))
    loaded.set(key, frame)
  }
  return frame
}
async function draw(picture: Picture, w: number): Promise<Frame> {
  const img = new Image()
  img.src = typeof picture === "string" ? pictureOf(picture) : showArt(picture.show)
  await img.decode()
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = w
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  if (typeof picture === "string") ctx.drawImage(img, 0, 0, w, w)
  else {
    ctx.imageSmoothingEnabled = false
    // the four screens side by side in the picture, each a little further along
    const x = (picture.screen / 3) * (CARD.width - CARD.height)
    ctx.drawImage(img, x, 0, CARD.height, CARD.height, 0, 0, w, w)
  }
  return ctx.getImageData(0, 0, w, w).data
}

export interface MovingProps {
  /** `random` takes another style each time. */
  style: string
  direction?: string | null
  secs: number
  from: Picture
  to: Picture
  /** Seconds after the others. */
  delay?: number
  size?: number
  /** Pixels across; few for a small one, since each is drawn by hand. */
  detail?: number
  /** Someone asked for it, so it moves for people who want less motion too. */
  asked?: boolean
}

export function Moving(props: MovingProps) {
  const { style, direction = "", secs, from, to, delay = 0, size, detail = 112, asked = false } = props
  const reduced = useReducedMotion()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [frames, setFrames] = useState<[Frame, Frame] | null>(null)
  const pair = JSON.stringify([from, to])
  useEffect(() => {
    let gone = false
    const [a, b] = JSON.parse(pair) as [Picture, Picture]
    Promise.all([frameOf(a, detail), frameOf(b, detail)]).then(
      (both) => !gone && setFrames(both),
      () => {}
    )
    return () => {
      gone = true
    }
  }, [pair, detail])

  const still = reduced === true && !asked
  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext("2d")
    if (!el || !ctx || !frames) return
    const image = ctx.createImageData(detail, detail)
    const paint = (a: Frame, b: Frame, t: number, turn: number) => {
      const one = style !== "random" ? style : still ? STILL_RANDOM : RANDOM[(turn * 7) % RANDOM.length].id
      composite(one, effectiveDirection(one, direction), a, b, image.data, t, detail)
      ctx.putImageData(image, 0, 0)
    }
    const [a, b] = frames
    if (still) {
      paint(a, b, STILL[style] ?? 0.5, 0)
      return
    }
    let seen = false
    let request = 0
    let last = ""
    const tick = () => {
      request = requestAnimationFrame(tick)
      // one clock for all of them, so they move together
      const at = performance.now() / 1000 - delay
      const turn = Math.floor(at / (secs + REST))
      const t = Math.min(1, Math.max(0, (at - turn * (secs + REST)) / secs))
      const key = `${turn} ${t}`
      if (key === last) return
      last = key
      if (turn % 2) paint(b, a, t, turn)
      else paint(a, b, t, turn)
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting === seen) return
      seen = entry.isIntersecting
      if (seen) tick()
      else cancelAnimationFrame(request)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(request)
    }
  }, [frames, style, direction, secs, delay, detail, still])

  return (
    <span className={styles.moving} style={size ? { width: size } : undefined} aria-hidden="true">
      <canvas ref={canvas} width={detail} height={detail} />
    </span>
  )
}
