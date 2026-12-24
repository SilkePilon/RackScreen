// The hands on the timeline: a mouse that pulls, a finger that holds first, and
// a page that scrolls along near its edges. What a drag means is up to the
// timeline; this only says where the pointer is.

import { useEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from "react"

/** A mouse that moves less than this has clicked. */
const CLICK_PX = 4
/** A finger that moves more than this before the hold is over is scrolling. */
const SCROLL_PX = 8
const HOLD_MS = 240
/** This close to an edge the page moves along, up to so many pixels in a frame. */
const EDGE_PX = 72
const FASTEST = 16

export type Hand = "move" | "size"

/** Where the pointer is, in the coordinates of the track area. */
export interface Reach {
  x: number
  y: number
  /** From where it took the block: its top left corner is at `x - grabX`. */
  grabX: number
  grabY: number
  /** Where it went down. */
  fromX: number
  fromY: number
}

interface Press {
  pointer: number
  id: number
  hand: Hand
  el: HTMLElement
  down: { x: number; y: number }
  last: { x: number; y: number }
  reach: Omit<Reach, "x" | "y">
  /** A finger on the block itself: holding lifts it, moving scrolls the page. */
  waits: boolean
  timer?: ReturnType<typeof setTimeout>
  lifted: boolean
  /** Ends what listens to the pointer. */
  over: AbortController
}

interface Options {
  area: RefObject<HTMLElement | null>
  /** Scrolls sideways, when the board does. */
  scroller: RefObject<HTMLElement | null>
  enabled: boolean
  onLift: (id: number, hand: Hand) => void
  onMove: (id: number, hand: Hand, reach: Reach) => void
  onDrop: () => void
  onCancel: () => void
}

/**
 * How far to scroll in this frame, for a pointer at `at` between two edges. It
 * has to go towards an edge first: what is picked up near one stays in view.
 */
function pull(at: number, from: number, start: number, end: number): number {
  const over = at < start + EDGE_PX ? at - start - EDGE_PX : at > end - EDGE_PX ? at - end + EDGE_PX : 0
  if (over * (at - from) <= 0) return 0
  return Math.sign(over) * Math.min(1, Math.abs(over) / EDGE_PX) ** 2 * FASTEST
}

export function usePointer(options: Options) {
  const { area, scroller, enabled } = options
  const press = useRef<Press | null>(null)
  const frame = useRef(0)
  /** The click that comes after a drag means nothing. */
  const deaf = useRef(false)
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  useEffect(() => {
    const el = area.current
    // the page would take the finger back as soon as it moves
    const stay = (e: TouchEvent) => {
      if (press.current?.lifted && e.cancelable) e.preventDefault()
    }
    el?.addEventListener("touchmove", stay, { passive: false })
    return () => {
      el?.removeEventListener("touchmove", stay)
      clearTimeout(press.current?.timer)
      press.current?.over.abort()
      cancelAnimationFrame(frame.current)
      press.current = null
    }
  }, [area])

  const follow = () => {
    const p = press.current
    const box = area.current?.getBoundingClientRect()
    if (!p?.lifted || !box) return
    latest.current.onMove(p.id, p.hand, { ...p.reach, x: p.last.x - box.left, y: p.last.y - box.top })
  }
  const creep = () => {
    const p = press.current
    const box = area.current?.getBoundingClientRect()
    const side = scroller.current
    if (!p?.lifted || !box) return
    const covered = parseFloat(document.documentElement.style.getPropertyValue("--dock-height")) || 0
    const bottom = innerHeight - covered - 20
    const dy = pull(p.last.y, p.down.y, 0, bottom)
    const before = scrollY + (side?.scrollLeft ?? 0)
    if ((dy < 0 && box.top < EDGE_PX) || (dy > 0 && box.bottom > bottom - 24)) scrollBy(0, dy)
    if (side && side.scrollWidth > side.clientWidth) {
      const { left, right } = side.getBoundingClientRect()
      side.scrollBy({ left: pull(p.last.x, p.down.x, left, right), behavior: "instant" })
    }
    if (scrollY + (side?.scrollLeft ?? 0) !== before) follow()
    frame.current = requestAnimationFrame(creep)
  }
  const lift = (p: Press) => {
    p.lifted = true
    deaf.current = true
    p.el.setPointerCapture(p.pointer)
    latest.current.onLift(p.id, p.hand)
    follow()
    frame.current = requestAnimationFrame(creep)
  }
  const release = () => {
    const p = press.current
    press.current = null
    clearTimeout(p?.timer)
    p?.over.abort()
    cancelAnimationFrame(frame.current)
    return p?.lifted ?? false
  }

  // On the window: the block loses the pointer when an edit from elsewhere
  // moves it in the page, and the hand may let go anywhere.
  const listen = (p: Press) => {
    const on = (
      type: "pointermove" | "pointerup" | "pointercancel",
      fn: (e: globalThis.PointerEvent) => void
    ) =>
      addEventListener(type, (e) => e.pointerId === p.pointer && press.current === p && fn(e), {
        signal: p.over.signal,
      })
    const cancel = () => {
      if (release()) latest.current.onCancel()
    }
    on("pointermove", (e) => {
      // it was let go where nobody could tell, such as in a menu
      if (e.pointerType === "mouse" && e.buttons === 0) return cancel()
      p.last = { x: e.clientX, y: e.clientY }
      if (p.lifted) return follow()
      const far = Math.hypot(p.last.x - p.down.x, p.last.y - p.down.y)
      if (p.waits) {
        if (far > SCROLL_PX) release()
      } else if (far >= CLICK_PX) lift(p)
    })
    on("pointerup", () => {
      if (release()) latest.current.onDrop()
    })
    on("pointercancel", cancel)
  }
  return {
    /** Lets go without a drop: Escape. */
    release,
    /** Whether this click belongs to a drag that just ended. */
    swallows: (e: MouseEvent) => {
      const was = deaf.current && e.detail !== 0
      deaf.current = false
      return was
    },
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        if (press.current) return
        deaf.current = false
        const target = e.target as HTMLElement
        const el = target.closest<HTMLElement>("[data-block]")
        const box = area.current?.getBoundingClientRect()
        if (!enabled || e.button !== 0 || !el || !box) return
        const hand = target.closest<HTMLElement>("[data-hand]")?.dataset.hand as Hand | undefined
        const at = el.getBoundingClientRect()
        const down = { x: e.clientX, y: e.clientY }
        const p: Press = {
          pointer: e.pointerId,
          id: Number(el.dataset.block),
          hand: hand ?? "move",
          el,
          down,
          last: down,
          reach: {
            grabX: e.clientX - at.left,
            grabY: e.clientY - at.top,
            fromX: e.clientX - box.left,
            fromY: e.clientY - box.top,
          },
          waits: e.pointerType === "touch" && hand === undefined,
          lifted: false,
          over: new AbortController(),
        }
        press.current = p
        listen(p)
        if (p.waits)
          p.timer = setTimeout(() => {
            if (press.current === p) lift(p)
          }, HOLD_MS)
      },
      // a long press would open the menu of the browser
      onContextMenu: (e: MouseEvent) => {
        if (press.current) e.preventDefault()
      },
    },
  }
}
