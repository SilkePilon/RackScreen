import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { ArrowDown, Copy, Pause, Play, Trash2 } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { writeClipboard } from "@/components/arc/lib/use-copy-feedback"
import { SearchField } from "@/components/arc/search-field/search-field"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { useMedia } from "@/app/media"
import { failure, notice } from "@/data/changes"
import type { LogLevel } from "@/data/types"
import { count } from "@/data/words"
import { clock, lineText, matching, MAX_LINES, partsOf, windowOf, type Entry, type Least } from "./logbook"
import { useLogbook } from "./useLogbook"
import styles from "./Logs.module.css"
import page from "./Advanced.module.css"

const LEVELS: { value: Least; label: string }[] = [
  { value: "all", label: "All" },
  { value: "info", label: "Info" },
  { value: "warn", label: "Warnings" },
  { value: "error", label: "Errors" },
]
const NAMES: Record<LogLevel, string> = {
  TRACE: "Trace",
  DEBUG: "Debug",
  INFO: "Info",
  WARN: "Warning",
  ERROR: "Error",
}
const EDGE = 24
const shortTarget = (target: string) => target.replace(/^rackscreen(_|::)?/, "") || "rackscreen"

export function Logs() {
  const { entries, held, line, loaded, error, retry, pause, clear } = useLogbook()
  const [text, setText] = useState("")
  const [least, setLeast] = useState<Least>("all")
  const [paused, setPaused] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const shown = useMemo(() => matching(entries, least, text), [entries, least, text])
  const [errors, warnings] = useMemo(
    () => [
      entries.filter((l) => l.level === "ERROR").length,
      entries.filter((l) => l.level === "WARN").length,
    ],
    [entries]
  )

  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== "f" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      e.preventDefault()
      search.current?.focus()
      search.current?.select()
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [])

  const toggle = () => {
    pause(!paused)
    setPaused(!paused)
  }
  const copy = () =>
    writeClipboard(shown.map(lineText).join("\n")).then(
      () => notice(`${count(shown.length, "line")} copied`),
      () => failure("Not copied. The browser does not allow it.")
    )
  const since = entries[0] && clock(entries[0].unix_ms).slice(0, 5)
  return (
    <>
      <div className={styles.head}>
        <p role="status" className={styles.sum} data-line={paused ? "paused" : line}>
          {loaded && since
            ? errors + warnings === 0
              ? `Nothing went wrong since ${since}.`
              : `${[errors && count(errors, "error"), warnings && count(warnings, "warning")].filter(Boolean).join(" and ")} since ${since}.`
            : ""}{" "}
          <span>
            {paused ? "Paused" : line === "live" ? "Live" : line === "down" ? "Reconnecting" : "Connecting"}
          </span>
        </p>
        <div className={styles.tools}>
          <div className={styles.search}>
            <SearchField
              ref={search}
              label="Find in the log"
              placeholder="A word or a part of the service"
              value={text}
              onValueChange={setText}
            />
          </div>
          <SegmentedControl
            label="From which level"
            options={LEVELS}
            value={least}
            onValueChange={(v) => setLeast(v as Least)}
          />
          <div className={page.actions}>
            <Button variant={paused ? "primary" : "secondary"} onClick={toggle}>
              {paused ? (
                <Play size={16} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Pause size={16} strokeWidth={1.75} aria-hidden="true" />
              )}
              {paused ? (held ? `Go on, ${held} new` : "Go on") : "Pause"}
            </Button>
            <Button variant="secondary" disabled={!shown.length} onClick={() => void copy()}>
              <Copy size={16} strokeWidth={1.75} aria-hidden="true" />
              Copy
            </Button>
            <Button variant="ghost" disabled={!entries.length} onClick={clear}>
              <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
              Clear
            </Button>
          </div>
        </div>
      </div>
      {!loaded && error ? (
        <div className={page.failed}>
          <p>The log could not be read. {error}</p>
          <Button size="sm" variant="secondary" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : !loaded ? (
        <div className={styles.waiting}>
          <Skeleton lines={10} />
        </div>
      ) : shown.length === 0 ? (
        <div className={styles.nothing}>
          <p>
            {entries.length ? "No line has this in it." : "Nothing is written yet. New lines come in here."}
          </p>
          {entries.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setText("")
                setLeast("all")
              }}
            >
              Show every line
            </Button>
          )}
        </div>
      ) : (
        <Lines key={`${least} ${text}`} lines={shown} text={text} />
      )}
      <p className={page.quiet}>
        {shown.length === entries.length
          ? `${count(entries.length, "line")}.`
          : `${shown.length} of ${count(entries.length, "line")}.`}{" "}
        {entries.length >= MAX_LINES
          ? `This page keeps the last ${MAX_LINES}. `
          : "The Pi keeps the newest lines, and forgets them when the service restarts. "}
        Clear only empties this page.
      </p>
    </>
  )
}

/** The lines that can be seen, of a list that can be very long. Every row has the same height. */
function Lines({ lines, text }: { lines: Entry[]; text: string }) {
  const small = useMedia("(max-width: 820px)")
  const row = small ? 58 : 28
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: Number.MAX_SAFE_INTEGER, height: 600 })
  const [follow, setFollow] = useState(true)
  const [picked, setPicked] = useState<number | null>(null)

  const total = lines.length * row
  const top = Math.min(view.top, Math.max(0, total - view.height))
  const { from, to } = windowOf(lines.length, top, view.height, row)
  const at = picked === null ? -1 : lines.findIndex((l) => l.id === picked)

  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(() => setView((v) => ({ ...v, height: el.clientHeight })))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // lines that fall off at the beginning do not move the ones that are read
  const first = useRef(lines[0]?.id ?? 0)
  useLayoutEffect(() => {
    const el = box.current!
    const gone = (lines[0]?.id ?? 0) - first.current
    first.current = lines[0]?.id ?? 0
    if (follow) el.scrollTop = el.scrollHeight
    else if (gone > 0 && !text) el.scrollTop -= gone * row
  }, [lines, follow, row, text, view.height])

  const pick = (i: number) => {
    const line = lines[Math.min(lines.length - 1, Math.max(0, i))]
    setPicked(line.id)
    const el = box.current!
    const y = lines.indexOf(line) * row
    if (y < el.scrollTop) el.scrollTop = y
    else if (y + row > el.scrollTop + el.clientHeight) el.scrollTop = y + row - el.clientHeight
  }
  const key = (e: KeyboardEvent) => {
    const page = Math.floor(view.height / row) - 1
    const now = at < 0 ? lines.length : at
    const next = {
      ArrowDown: now + 1,
      ArrowUp: now - 1,
      PageDown: now + page,
      PageUp: now - page,
      Home: 0,
      End: lines.length - 1,
    }[e.key]
    if (e.key === "Escape" && picked !== null) {
      e.stopPropagation()
      return setPicked(null)
    }
    if (next === undefined || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    pick(next)
  }
  const chosen = at < 0 ? null : lines[at]
  return (
    <div className={styles.log}>
      <div
        ref={box}
        className={styles.lines}
        role="listbox"
        aria-label="Log lines"
        aria-activedescendant={at >= from && at < to ? `line-${lines[at].id}` : undefined}
        tabIndex={0}
        onKeyDown={key}
        onScroll={(e) => {
          const el = e.currentTarget
          setView({ top: el.scrollTop, height: el.clientHeight })
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < EDGE)
        }}
      >
        <div style={{ height: total }}>
          <div style={{ transform: `translateY(${from * row}px)` }}>
            {lines.slice(from, to).map((l, i) => (
              <div
                key={l.id}
                id={`line-${l.id}`}
                role="option"
                aria-selected={l.id === picked}
                aria-setsize={lines.length}
                aria-posinset={from + i + 1}
                className={styles.line}
                style={{ height: row }}
                data-level={l.level}
                data-restarted={l.restarted || undefined}
                onClick={() => setPicked(l.id === picked ? null : l.id)}
              >
                <time>{clock(l.unix_ms)}</time>
                <b>{NAMES[l.level]}</b>
                <span>{shortTarget(l.target)}</span>
                <p>{partsOf(l.msg, text).map((part, n) => (n % 2 ? <mark key={n}>{part}</mark> : part))}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
      {!follow && (
        <Button size="sm" className={styles.latest} onClick={() => setFollow(true)}>
          <ArrowDown size={14} strokeWidth={2} aria-hidden="true" />
          Newest lines
        </Button>
      )}
      {chosen && (
        <div className={styles.chosen}>
          <p>
            {new Date(chosen.unix_ms).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "medium" })},{" "}
            {NAMES[chosen.level].toLowerCase()} from {chosen.target}
          </p>
          <pre>{chosen.msg}</pre>
          <CopyButton value={lineText(chosen)} label="Copy this line" />
        </div>
      )}
    </div>
  )
}
