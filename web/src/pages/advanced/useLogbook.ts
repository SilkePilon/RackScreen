import { useEffect, useRef, useState } from "react"

import { api, errorMessage } from "@/data/api"
import { openLogStream } from "@/data/live"
import type { LogLine } from "@/data/types"
import { Logbook, MAX_LINES, PAGE } from "./logbook"

/** Everything the Pi still has, asked page by page. */
async function kept(): Promise<LogLine[]> {
  const all: LogLine[] = []
  let after = 0
  for (;;) {
    const { lines } = await api.logs(after, PAGE)
    all.push(...lines)
    const last = lines.at(-1)?.seq ?? after
    if (lines.length < PAGE || last <= after) return all
    after = last
  }
}

export type Line = "connecting" | "live" | "down"

export function useLogbook() {
  const [book] = useState(() => new Logbook())
  const [, draw] = useState(0)
  const [line, setLine] = useState<Line>("connecting")
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const again = useRef<() => void>(() => {})

  useEffect(() => {
    let gone = false
    let loading = false
    let frame = 0
    /** The last time that the lines were asked, the Pi did not give them. */
    let failed = false
    let early: LogLine[] = []
    // many lines in one moment are drawn once
    const soon = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0
        draw((n) => n + 1)
      })
    }
    const load = async () => {
      if (loading) return
      loading = true
      try {
        const lines = await kept()
        if (gone) return
        failed = false
        book.load(lines)
        setError(null)
        setLoaded(true)
      } catch (e) {
        if (gone) return
        failed = true
        setError(errorMessage(e))
      }
      loading = false
      // they wait for the next line, or for Retry: asking at once again would never stop
      if (failed) return
      const waiting = early
      early = []
      waiting.forEach(take)
      soon()
    }
    const take = (l: LogLine) => {
      if (loading || failed) {
        early = [...early.slice(1 - MAX_LINES), l]
        if (!loading) void load()
      } else if (book.push(l)) soon()
      else {
        early.push(l)
        void load()
      }
    }
    again.current = () => void load()

    const stream = openLogStream()
    let opened = false
    stream.onopen = () => {
      setLine("live")
      // what was written while it was away
      if (opened) void load()
      opened = true
    }
    stream.onerror = () => setLine("down")
    stream.addEventListener("log", (e) => {
      setLine("live")
      try {
        take(JSON.parse(e.data as string) as LogLine)
      } catch {
        // half a line is no line
      }
    })
    void load()
    return () => {
      gone = true
      cancelAnimationFrame(frame)
      stream.close()
    }
  }, [book])

  return {
    book,
    entries: book.entries,
    held: book.held,
    line,
    loaded,
    error,
    retry: () => again.current(),
    pause: (on: boolean) => {
      book.pause(on)
      draw((n) => n + 1)
    },
    clear: () => {
      book.clear()
      draw((n) => n + 1)
    },
  }
}
