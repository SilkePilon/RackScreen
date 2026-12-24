import { useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { ArrowRight, X } from "lucide-react"
import { useNavigate } from "react-router"

import { useMedia } from "@/app/media"
import { Button } from "@/components/arc/button/button"
import { ChipGroup } from "@/components/arc/chip-group/chip-group"
import { SearchField } from "@/components/arc/search-field/search-field"
import { CATEGORIES, useWidgets, type Category } from "@/data/catalog"
import { useConfig } from "@/data/changes"
import { useRoles, useSources } from "@/data/queries"
import { entryRole } from "@/data/roles"
import type { LibraryProps } from "./Library"
import { itemOf, shelf, step, type Item } from "./shelf"
import styles from "./Library.module.css"

export default function LibraryDialog({ open, onClose, next, ...rest }: LibraryProps) {
  const left = useRef(false)
  const opener = useRef<Element | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const touch = useMedia("(pointer: coarse)")
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.scrim} />
        <Dialog.Content
          ref={box}
          className={styles.dialog}
          aria-describedby={undefined}
          // the first Escape in a filled field empties it
          onEscapeKeyDown={(e) => {
            if (search.current?.value && document.activeElement === search.current) e.preventDefault()
          }}
          onOpenAutoFocus={(e) => {
            left.current = false
            opener.current = document.activeElement
            e.preventDefault()
            // a keyboard over the pictures is not what a tap asked for
            if (touch) box.current?.focus()
            else search.current?.focus()
          }}
          // a source that was opened has the focus from there on
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            if (left.current) return
            if (opener.current?.isConnected && opener.current instanceof HTMLElement) opener.current.focus()
            else next?.()?.focus()
          }}
        >
          <Shelves {...rest} onClose={onClose} search={search} onLeave={() => (left.current = true)} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

const CHIPS = CATEGORIES.map((c) => ({ value: c, label: c }))

interface ShelvesProps extends Omit<LibraryProps, "open" | "next"> {
  search: RefObject<HTMLInputElement | null>
  onLeave: () => void
}

function Shelves({
  title,
  description,
  purpose,
  blocked = null,
  footer,
  onPick,
  onClose,
  onLeave,
  search,
}: ShelvesProps) {
  const navigate = useNavigate()
  const widgets = useWidgets()
  const roles = useRoles()
  const { data: sources } = useSources()
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState<Category | null>(null)
  /** The tile that the pointer or the keyboard is on; the line at the bottom tells about it. */
  const [near, setNear] = useState<Item | null>(null)
  const [stop, setStop] = useState(0)
  const body = useRef<HTMLDivElement>(null)

  const { ready, later } = useMemo(
    () =>
      shelf(
        widgets.map((w) => itemOf(w, sources, purpose)),
        query,
        category
      ),
    [widgets, sources, purpose, query, category]
  )
  const all = [...ready, ...later]
  const tabStop = Math.min(stop, all.length - 1)

  const narrow = (set: () => void) => {
    set()
    setStop(0)
    setNear(null)
    body.current?.scrollTo({ top: 0 })
  }
  const choose = ({ widget, why }: Item) => {
    if (why !== null) {
      onLeave()
      onClose()
      void navigate(`/sources/${widget.source}`)
    } else if (blocked === null) {
      onClose()
      onPick(widget)
    }
  }

  const tiles = () => [...(body.current?.querySelectorAll<HTMLElement>("[data-tile]") ?? [])]
  const focus = (i: number) => {
    setStop(i)
    tiles()[i]?.focus()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const list = tiles()
    const at = list.indexOf(document.activeElement as HTMLElement)
    if (at < 0 || e.ctrlKey || e.metaKey || e.altKey) return
    const rows: number[] = []
    list.forEach((tile, i) => {
      if (i > 0 && tile.offsetTop === list[i - 1].offsetTop) rows[rows.length - 1]++
      else rows.push(1)
    })
    const to = step(e.key, at, rows)
    if (to !== null) {
      e.preventDefault()
      focus(to)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      search.current?.focus()
    } else if (e.key.length === 1 && e.key !== " " && !blocked) {
      // typing goes on in the search field
      search.current?.focus()
    }
  }

  const tile = (item: Item, i: number) => (
    <Tile
      key={item.widget.id}
      item={item}
      off={blocked !== null}
      tabStop={i === tabStop}
      onChoose={() => choose(item)}
      onNear={(on) => setNear(on ? item : null)}
      onFocus={() => setStop(i)}
    />
  )

  return (
    <>
      <header className={styles.head}>
        <div>
          <Dialog.Title className={styles.title}>{title}</Dialog.Title>
          {(blocked ?? description) && (
            <p className={styles.description} role={blocked ? "status" : undefined}>
              {blocked ? `${blocked} You can pick a widget after that.` : description}
            </p>
          )}
        </div>
        <Dialog.Close asChild>
          <Button variant="ghost" size="sm" iconOnly aria-label="Close">
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
        </Dialog.Close>
      </header>
      <div className={styles.tools}>
        <SearchField
          ref={search}
          label="Search widgets"
          placeholder="Search widgets"
          autoComplete="off"
          value={query}
          onValueChange={(text) => narrow(() => setQuery(text))}
          onKeyDown={(e) => {
            if (e.key === "Escape" && query) {
              e.preventDefault()
              narrow(() => setQuery(""))
            } else if (e.key === "ArrowDown" && all.length) {
              e.preventDefault()
              focus(0)
            } else if (e.key === "Enter" && query.trim() && all.length) {
              e.preventDefault()
              choose(all[0])
            }
          }}
        />
        <div className={styles.chips}>
          <ChipGroup
            label="Category"
            options={CHIPS}
            multiple={false}
            value={category ? [category] : []}
            onValueChange={([next]) => narrow(() => setCategory((next as Category | undefined) ?? null))}
          />
        </div>
      </div>
      <div ref={body} className={styles.body} onKeyDown={onKeyDown}>
        {!roles.data ? (
          roles.isError ? (
            <None title="The widgets did not load" text="RackScreen does not answer.">
              <Button size="sm" variant="secondary" onClick={() => void roles.refetch()}>
                Try again
              </Button>
            </None>
          ) : (
            <ul className={styles.grid} aria-busy="true" aria-label="Loading">
              {Array.from({ length: 12 }, (_, i) => (
                <li key={i} className={styles.ghost} />
              ))}
            </ul>
          )
        ) : all.length === 0 ? (
          <None
            title={query ? `No widget matches “${query.trim()}”` : `Nothing in ${category}`}
            text="Try another word, or the name of a source."
          >
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                narrow(() => {
                  setQuery("")
                  setCategory(null)
                })
                search.current?.focus()
              }}
            >
              Show all widgets
            </Button>
          </None>
        ) : (
          <>
            {ready.length > 0 && <ul className={styles.grid}>{ready.map(tile)}</ul>}
            {later.length > 0 && (
              <section aria-labelledby="library-later">
                <h3 id="library-later" className={styles.later}>
                  {purpose === "now" ? "Nothing to show yet" : "Set up first"}
                </h3>
                <ul className={styles.grid}>{later.map((item, i) => tile(item, ready.length + i))}</ul>
              </section>
            )}
          </>
        )}
      </div>
      <footer className={styles.foot}>
        <About item={near} />
        {footer?.(onClose)}
      </footer>
    </>
  )
}

interface TileProps {
  item: Item
  off: boolean
  tabStop: boolean
  onChoose: () => void
  onNear: (on: boolean) => void
  onFocus: () => void
}
function Tile({ item: { widget, from, why, note }, off, tabStop, onChoose, onNear, onFocus }: TileProps) {
  return (
    <li>
      <button
        type="button"
        data-tile=""
        className={styles.tile}
        data-later={why !== null || undefined}
        aria-disabled={(off && why === null) || undefined}
        tabIndex={tabStop ? 0 : -1}
        onClick={onChoose}
        onPointerEnter={(e) => e.pointerType !== "touch" && onNear(true)}
        onPointerLeave={() => onNear(false)}
        onFocus={() => {
          onFocus()
          onNear(true)
        }}
        onBlur={() => onNear(false)}
      >
        <img src={widget.picture} alt="" width={480} height={480} loading="lazy" draggable={false} />
        <span className={styles.name}>{widget.name}</span>
        <span className={styles.from}>
          {why ?? note ?? from}
          {why !== null && <ArrowRight size={12} strokeWidth={2} aria-hidden="true" />}
        </span>
      </button>
    </li>
  )
}

const list = (items: number[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : String(items[0])

/** What the widget shows, and the screens that have it already. */
function About({ item }: { item: Item | null }) {
  const { screens } = useConfig()
  if (!item) return <p className={styles.about} />
  const on = screens.flatMap((s, i) => (s.roles.some((r) => entryRole(r) === item.widget.id) ? [i + 1] : []))
  const where = on.length ? ` On ${on.length > 1 ? "Screens" : "Screen"} ${list(on)}.` : ""
  return <p className={styles.about}>{`${item.widget.about.replace(/\.$/, "")}.${where}`}</p>
}

function None({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  return (
    <div className={styles.none}>
      <p role="status">{title}</p>
      <p>{text}</p>
      {children}
    </div>
  )
}
