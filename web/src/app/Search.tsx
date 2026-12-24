import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import * as Dialog from "@radix-ui/react-dialog"
import { ArrowLeft, Moon, MonitorPlay, Plus, SlidersHorizontal, Sun } from "lucide-react"
import { useNavigate } from "react-router"

import { CommandPalette, type CommandItem } from "@/components/arc/command-palette/command-palette"
import { SourceLogo } from "@/components/SourceLogo/SourceLogo"
import { places, sourceInfo, sources, useWidgets, type Widget } from "@/data/catalog"
import { change, useConfig } from "@/data/changes"
import { playGif, playShow, showWidget } from "@/data/play"
import { useShows } from "@/data/queries"
import { entryRole } from "@/data/roles"
import { showArt } from "@/data/show-art"
import { ITEMS } from "./items"
import { useTheme } from "./theme"
import styles from "./Search.module.css"

const ICON = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const
const HOLD_SECS = 30

interface Entry extends CommandItem {
  run: () => void
  /** It leads to more choices, so the search stays open. */
  stays?: boolean
}

const Picture = ({ src, dim }: { src: string; dim?: boolean }) => (
  <img className={styles.picture} data-dim={dim || undefined} src={src} alt="" loading="lazy" />
)

/** Where a setting is, for the line next to its name. */
function pageName(page: string): string {
  if (page.startsWith("/settings/advanced")) return "Settings, Advanced"
  if (page.startsWith("/sources")) return "Sources"
  return ITEMS.find((i) => i.to === page)?.name ?? ""
}

/** Everything there is to open, show or set. Picking a widget asks where. */
function useEntries(go: (to: string) => void, pick: (widget: Widget) => void): Entry[] {
  const widgets = useWidgets()
  const { data: shows } = useShows()
  const { gifs } = useConfig()
  const { shown, setTheme } = useTheme()
  return useMemo(() => {
    const other = shown === "dark" ? "light" : "dark"
    const pages = ITEMS.map(({ id, name, to, icon: Icon }) => ({
      id: `page:${id}`,
      label: name,
      icon: <Icon {...ICON} />,
      run: () => go(to),
    }))
    return [
      ...pages.map((p) => ({ ...p, group: "Go to" })),
      {
        id: "theme",
        group: "Go to",
        label: `Use ${other} theme`,
        keywords: ["appearance", "mode", "dark", "light"],
        icon: other === "light" ? <Sun {...ICON} /> : <Moon {...ICON} />,
        run: () => setTheme(other),
      },
      ...widgets.map((w) => ({
        id: `widget:${w.id}`,
        group: "Show a widget",
        label: w.name,
        description: w.needs ? `Set up ${sourceInfo(w.source).name} first` : (w.reason ?? w.about),
        keywords: [w.category, sourceInfo(w.source).name, "widget"],
        icon: <Picture src={w.picture} dim={w.needs !== null || !w.available} />,
        stays: w.needs === null,
        run: () => (w.needs ? go(`/sources/${w.source}`) : pick(w)),
      })),
      ...(shows ?? []).map((s) => ({
        id: `show:${s.id}`,
        group: "Play a show",
        label: s.title,
        keywords: ["show", "play", "pixel"],
        icon: <Picture src={showArt(s.id, false)} />,
        run: () => void playShow(s.id),
      })),
      ...(gifs ?? []).map((g) => ({
        id: `gif:${g.name}`,
        group: "Play a GIF",
        label: g.name,
        description: "On every screen for 10 s",
        keywords: ["gif", "play"],
        icon: <MonitorPlay {...ICON} />,
        run: () => void playGif(g.name),
      })),
      ...sources.map((s) => ({
        id: `source:${s.id}`,
        group: "Open a source",
        label: s.name,
        description: s.about,
        keywords: ["source"],
        icon: <SourceLogo id={s.id} size={16} />,
        run: () => go(`/sources/${s.id}`),
      })),
      ...Object.entries(places).map(([path, p]) => ({
        id: `setting:${path}`,
        group: "Change a setting",
        label: p.label,
        description: pageName(p.page),
        keywords: p.keywords,
        icon: <SlidersHorizontal {...ICON} />,
        run: () => go(`${p.page}#${p.anchor}`),
      })),
    ]
  }, [widgets, shows, gifs, shown, setTheme, go, pick])
}

/** What to do with one widget: show it now, or put it in the loop of a screen. */
function useWidgetEntries(widget: Widget | null, back: () => void): Entry[] {
  const { screens } = useConfig()
  const widgets = useWidgets()
  if (!widget) return []
  const icon: ReactNode = <Picture src={widget.picture} />
  const loops = screens.map((s) => s.roles.map(entryRole))
  const nameOf = (role: string) => widgets.find((w) => w.id === role)?.name ?? role
  // a screen that has it in its loop is the likely one
  const order = [...screens.keys()].sort(
    (a, b) => Number(loops[b].includes(widget.id)) - Number(loops[a].includes(widget.id))
  )
  return [
    ...order.map((i) => ({
      id: `now:${i}`,
      group: `Show ${widget.name} now`,
      label: `On Screen ${i + 1} for ${HOLD_SECS} s`,
      icon,
      run: () => void showWidget(widget.id, i, HOLD_SECS),
    })),
    {
      id: "now:all",
      group: `Show ${widget.name} now`,
      label: `On every screen for ${HOLD_SECS} s`,
      icon,
      run: () => void showWidget(widget.id, undefined, HOLD_SECS),
    },
    ...screens.map((s, i) => ({
      id: `add:${i}`,
      group: "Put it on a screen",
      label: `Add to Screen ${i + 1}`,
      description: `After ${nameOf(loops[i][loops[i].length - 1])}`,
      icon: <Plus {...ICON} />,
      run: () =>
        void change({
          text: `${widget.name} added to Screen ${i + 1}`,
          set: { [`screens.${i}.roles`]: [...s.roles, widget.id] },
        }),
    })),
    {
      id: "back",
      group: "Search",
      label: "Back to search",
      icon: <ArrowLeft {...ICON} />,
      stays: true,
      run: back,
    },
  ]
}

/** Finds pages, widgets, shows, sources and settings by name, and does the thing. */
export default function Search({
  open,
  from,
  onClose,
}: {
  open: boolean
  /** What had the focus before, and gets it back; unless a page was opened, which then has it. */
  from: HTMLElement | null
  onClose: () => void
}) {
  const left = useRef(false)
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={styles.scrim} />
        <Dialog.Content
          className={styles.dialog}
          aria-describedby={undefined}
          onOpenAutoFocus={() => (left.current = false)}
          onCloseAutoFocus={() => {
            if (!left.current) from?.focus({ preventScroll: true })
          }}
          // the palette itself answers Escape: it clears the text first
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <Palette
            onClose={onClose}
            onLeave={() => {
              left.current = true
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Palette({ onClose, onLeave }: { onClose: () => void; onLeave: () => void }) {
  const navigate = useNavigate()
  const [widget, setWidget] = useState<Widget | null>(null)
  const actions = useMemo(
    () => ({
      go: (to: string) => {
        onLeave()
        void navigate(to)
      },
      back: () => setWidget(null),
    }),
    [navigate, onLeave]
  )
  const all = useEntries(actions.go, setWidget)
  const forWidget = useWidgetEntries(widget, actions.back)
  const entries = widget ? forWidget : all

  const escape = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return
    if (widget) setWidget(null)
    else onClose()
  }
  return (
    <div onKeyDown={escape}>
      <CommandPalette
        autoFocus
        label="Search"
        placeholder={widget ? `Where to show ${widget.name}` : "Search widgets, shows and settings"}
        items={entries}
        onSelect={({ id }) => {
          const entry = entries.find((e) => e.id === id)
          entry?.run()
          if (!entry?.stays) onClose()
        }}
        onClose={widget ? actions.back : onClose}
      />
    </div>
  )
}
