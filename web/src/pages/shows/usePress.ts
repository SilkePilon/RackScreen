import { useRef } from "react"

/** The rack reports once a second; by then the button says something else. */
const EFFECT_MS = 1000

/** Sends a request, and not the same one again before its effect can be seen. */
export function usePress() {
  const last = useRef<string | null>(null)
  return (what: string, request: () => Promise<void>) => {
    if (last.current === what) return
    last.current = what
    void request()
      .catch(() => {})
      .finally(() =>
        setTimeout(() => {
          if (last.current === what) last.current = null
        }, EFFECT_MS)
      )
  }
}
