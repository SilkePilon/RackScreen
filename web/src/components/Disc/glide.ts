import { useLayoutEffect, type RefObject } from "react"
import { useReducedMotion } from "motion/react"

import { motionTokens } from "@/components/arc/lib/motion-tokens"

const GLIDE_MS = 550
const EASE = `cubic-bezier(${motionTokens.ease.standard.join()})`

/** Where discs were when the page that had them went, for the page that takes its place. */
const left = new Map<number, DOMRect>()

function glide(el: HTMLElement, from: DOMRect) {
  const to = el.getBoundingClientRect()
  const x = from.x + from.width / 2 - (to.x + to.width / 2)
  const y = from.y + from.height / 2 - (to.y + to.height / 2)
  const seen = from.bottom > 0 && from.top < innerHeight
  if (!seen || !to.width || Math.abs(x) + Math.abs(y) < 1) return
  el.animate(
    [{ transform: `translate(${x}px, ${y}px) scale(${from.width / to.width})` }, { transform: "none" }],
    { duration: GLIDE_MS, easing: EASE }
  )
}

/**
 * The disc of a screen moves from its place on the last page to its place on
 * this one. A navigation in the middle of a move goes on from where the disc is.
 */
export function useGlide(ref: RefObject<HTMLElement | null>, screen: number | undefined) {
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || screen === undefined) return
    const from = left.get(screen)
    if (from && !reduced) glide(el, from)
    return () => {
      left.set(screen, el.getBoundingClientRect())
      // the next page is drawn in the same go; later than that, nothing takes the disc over
      queueMicrotask(() => left.delete(screen))
    }
  }, [ref, screen, reduced])
}
