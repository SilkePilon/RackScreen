import { useEffect, useRef, type RefObject } from "react"
import { useLocation } from "react-router"

import { pageOf } from "./pages"

/** How long a page gets to draw the setting that the address names. */
const WAIT_MS = 5000
const SETTLE_MS = 120
const CONTROL = "input, button, select, textarea, a[href], [tabindex='0']"

function nameOf(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1))
  } catch {
    return ""
  }
}

function arrive(id: string): boolean {
  const el = document.getElementById(id)
  if (!el) return false
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches
  const scroll = () => el.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" })
  scroll()
  // fields that are new on the page measure themselves in the first frames,
  // and Motion puts the scroll position back after that
  setTimeout(scroll, SETTLE_MS)
  const control = el.matches(CONTROL) ? el : el.querySelector<HTMLElement>(CONTROL)
  control?.focus({ preventScroll: true })
  el.dataset.found = ""
  setTimeout(() => delete el.dataset.found, 2000)
  return true
}

/**
 * Where a navigation ends: at the top of a new page, for the keyboard and for
 * screen readers too, or at the setting after the `#`, lit up for a moment.
 */
export function useArrival(main: RefObject<HTMLElement | null>) {
  const { pathname, hash, key } = useLocation()
  const page = pageOf(pathname) ?? pathname
  const last = useRef(page)

  useEffect(() => {
    if (last.current === page) return
    last.current = page
    main.current?.focus({ preventScroll: true })
  }, [page, main])

  useEffect(() => {
    const id = nameOf(hash)
    if (!id || arrive(id)) return
    const seek = new MutationObserver(() => {
      if (arrive(id)) seek.disconnect()
    })
    seek.observe(document.body, { childList: true, subtree: true })
    const timer = setTimeout(() => seek.disconnect(), WAIT_MS)
    return () => {
      seek.disconnect()
      clearTimeout(timer)
    }
  }, [hash, key])
}
