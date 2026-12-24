import { useCallback, useEffect, useRef, useState } from "react"

/** A number that is stepped through is sent once: when it has not changed for this long. */
export const SETTLE_MS = 600

/** The value a field shows while it changes, and how to change it. What is left is sent when the field goes. */
export function useSettled(value: number, send: (value: number) => void): [number, (value: number) => void] {
  const [draft, setDraft] = useState<{ value: number; over: number } | null>(null)
  if (draft && draft.over !== value) setDraft(null)
  const wait = useRef<{ timer: ReturnType<typeof setTimeout>; value: number; over: number } | null>(null)
  const latest = useRef(send)
  useEffect(() => {
    latest.current = send
  })
  const flush = useCallback(() => {
    if (!wait.current) return
    clearTimeout(wait.current.timer)
    const { value } = wait.current
    wait.current = null
    latest.current(value)
  }, [])
  useEffect(() => flush, [flush])
  // it was changed somewhere else, which is newer than what waits here
  useEffect(() => {
    if (!wait.current || wait.current.over === value) return
    clearTimeout(wait.current.timer)
    wait.current = null
  }, [value])
  const set = (next: number) => {
    setDraft({ value: next, over: value })
    if (wait.current) clearTimeout(wait.current.timer)
    wait.current = { timer: setTimeout(flush, SETTLE_MS), value: next, over: value }
  }
  return [draft && draft.over === value ? draft.value : value, set]
}
