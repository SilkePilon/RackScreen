import { useEffect, useRef, useState } from "react"
import { Play, Plus, Square } from "lucide-react"
import { useNavigate } from "react-router"

import { Alert } from "@/components/arc/alert/alert"
import { Button } from "@/components/arc/button/button"
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu"
import { ask } from "@/components/Ask"
import { Disc } from "@/components/Disc/Disc"
import { Anchor, useEditable } from "@/components/Field/Field"
import { Roll } from "@/components/Roll/Roll"
import { Empty } from "@/components/States/States"
import { change, configNow, useConfig } from "@/data/changes"
import { formatMb } from "@/data/gif-memory"
import { playGif, stop, type Playing } from "@/data/play"
import { useStatus } from "@/data/queries"
import { onlyOn, screensWith } from "@/data/roles"
import type { GifCfg, GifStatus } from "@/data/types"
import { count, screenNames } from "@/data/words"
import { AddGif } from "./AddGif"
import { ChangeGif } from "./GifForm"
import { removed, roleOf } from "./gifs"
import { Memory } from "./Memory"
import { usePress } from "./usePress"
import styles from "./Shows.module.css"

/** The saved GIFs. Each one is a widget too, so a screen can have it in its loop. */
export function Gifs({ playing, why }: { playing: Playing | null; why: string | null }) {
  const config = useConfig()
  const { data: status } = useStatus()
  const editable = useEditable()
  const navigate = useNavigate()
  const gifs = config.gifs ?? []
  const [adding, setAdding] = useState(false)
  const [changing, setChanging] = useState<{ gif: GifCfg; atLink: boolean } | null>(null)
  const section = useRef<HTMLElement>(null)

  /** The place in the row that gets the keyboard, after what was there is deleted. */
  const next = useRef<number | null>(null)
  useEffect(() => {
    if (next.current === null) return
    const stops = section.current?.querySelectorAll<HTMLElement>("[data-gif], [data-add]")
    stops?.[Math.min(next.current, stops.length - 1)]?.focus()
    next.current = null
  }, [gifs.length])

  const remove = async ({ name }: GifCfg) => {
    const { config } = configNow()
    const alone = onlyOn(config, roleOf(name))
    if (alone.length) {
      const go = await ask({
        title: `${screenNames(alone)} ${alone.length > 1 ? "have" : "has"} only ${name}`,
        text: "A screen needs at least one widget. Add another one there first, then you can delete this GIF.",
        go: "Open Screens",
      })
      if (go) void navigate("/screens")
      return
    }
    const screens = screensWith(config, roleOf(name))
    if (screens.length) {
      const go = await ask({
        title: `Delete ${name}?`,
        text: `${screenNames(screens)} ${screens.length > 1 ? "show" : "shows"} it. It leaves ${screens.length > 1 ? "those loops" : "that loop"} too.`,
        go: "Delete",
        danger: true,
      })
      if (!go) return
    }
    const now = configNow().config
    const at = (now.gifs ?? []).findIndex((g) => g.name === name)
    if (at < 0) return
    next.current = at
    void change({ text: `${name} deleted`, set: removed(now, name) })
  }

  const failed = gifs.flatMap((gif) => {
    const report = status?.gifs.find((g) => g.name === gif.name)
    return report?.state === "error" ? [{ gif, error: report.error }] : []
  })
  return (
    <section ref={section} className={styles.section} aria-labelledby="gifs-title">
      <div className={styles.head}>
        <div>
          <h2 id="gifs-title">Saved GIFs</h2>
          <p>Play one on every screen for 10 s, or give it a place in a loop on the Screens page.</p>
        </div>
      </div>
      {failed.length > 0 && (
        <div className={styles.failed}>
          {failed.map(({ gif, error }) => (
            <Alert key={gif.name} tone="danger" title={`${gif.name} did not load`}>
              <span className={styles.fix}>
                <span>{error ? `The Pi says: ${error}` : "The Pi does not say why."}</span>
                {editable && (
                  <Button size="sm" variant="secondary" onClick={() => setChanging({ gif, atLink: true })}>
                    Change the link
                  </Button>
                )}
              </span>
            </Alert>
          ))}
        </div>
      )}
      <Anchor path="gifs">
        {gifs.length === 0 ? (
          <Empty
            title="No GIFs yet"
            description="Search GIPHY or paste a link. A saved GIF is a widget for any screen."
            action={
              editable && (
                <Button data-add="" onClick={() => setAdding(true)}>
                  Add a GIF
                </Button>
              )
            }
          />
        ) : (
          <ul className={styles.gifs}>
            {gifs.map((gif, i) => (
              <Gif
                // its place, so the keyboard stays on it when it gets another name
                key={i}
                gif={gif}
                screens={screensWith(config, roleOf(gif.name))}
                report={status?.gifs.find((g) => g.name === gif.name)}
                left={playing?.kind === "gif" && playing.id === roleOf(gif.name) ? playing.left : null}
                off={why}
                editable={editable}
                onChange={() => setChanging({ gif, atLink: false })}
                onDelete={() => void remove(gif)}
              />
            ))}
            {editable && (
              <li className={styles.more}>
                <button
                  type="button"
                  data-add=""
                  className={styles.add}
                  aria-label="Add a GIF"
                  onClick={() => setAdding(true)}
                >
                  <Plus size={24} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <span aria-hidden="true">Add a GIF</span>
              </li>
            )}
          </ul>
        )}
      </Anchor>
      {gifs.length > 0 && <Memory />}
      <AddGif open={adding} onClose={() => setAdding(false)} />
      <ChangeGif
        gif={changing?.gif ?? null}
        atLink={changing?.atLink ?? false}
        onClose={() => setChanging(null)}
      />
    </section>
  )
}

function stateOf(report: GifStatus | undefined, screens: number[]): string {
  const where = screens.length ? screenNames(screens) : "Not on a screen"
  switch (report?.state) {
    case "loading":
      return `Loading, ${where}`
    case "error":
      return `Did not load, ${where}`
    default:
      return where
  }
}

interface GifProps {
  gif: GifCfg
  screens: number[]
  report: GifStatus | undefined
  /** Seconds left while it is on every screen, else null. */
  left: number | null
  /** Why it cannot play now. */
  off: string | null
  editable: boolean
  onChange: () => void
  onDelete: () => void
}
function Gif({ gif, screens, report, left, off, editable, onChange, onDelete }: GifProps) {
  const press = usePress()
  const { name, url } = gif
  const on = left !== null
  const blocked = !on && off !== null
  const size =
    report?.state === "ready" && report.bytes !== null
      ? `${formatMb(report.bytes / 1024 / 1024)}, ${count(report.frames ?? 0, "frame")}`
      : null
  const row = useRef<HTMLLIElement>(null)
  /** After the menu has gone. Its button has the focus then, and gets it back from a dialog. */
  const later = (run: () => void) => {
    setTimeout(() => {
      row.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus()
      run()
    }, 0)
  }
  return (
    <li ref={row} className={styles.gif}>
      <button
        type="button"
        data-gif=""
        data-on={on || undefined}
        aria-label={on ? `Stop ${name}` : `Play ${name} on every screen`}
        aria-disabled={blocked || undefined}
        title={blocked ? off : undefined}
        onClick={() => {
          if (!blocked) press(on ? "stop" : "play", on ? stop : () => playGif(name))
        }}
      >
        <Disc widget={roleOf(name)} />
        <span className={styles.badge} aria-hidden="true">
          {on ? (
            <Square size={16} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={18} fill="currentColor" strokeWidth={0} />
          )}
        </span>
      </button>
      <DropdownMenu
        label={name}
        items={[
          ...(editable ? [{ label: "Change the name or link", onSelect: () => later(onChange) }] : []),
          { label: "Open the link", onSelect: () => window.open(url, "_blank", "noopener,noreferrer") },
          ...(editable
            ? [{ label: "Delete", destructive: true, separatorBefore: true, onSelect: () => later(onDelete) }]
            : []),
        ]}
      />
      <small data-bad={report?.state === "error" || undefined}>
        {on ? <Roll value={left} unit="s left" /> : stateOf(report, screens)}
      </small>
      {size && <small>{size}</small>}
    </li>
  )
}
