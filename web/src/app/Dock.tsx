import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
} from "react"
import { Search as SearchIcon } from "lucide-react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { Link, useLocation } from "react-router"

import { motionTokens } from "@/components/arc/lib/motion-tokens"
import { undo } from "@/data/changes"
import { useUpdate } from "@/data/queries"
import { Connection } from "./Connection"
import { ITEMS } from "./items"
import { useMedia } from "./media"
import { pageOf, preload } from "./pages"
import { NowPlaying } from "./NowPlaying"
import { Tray } from "./Tray"
import styles from "./Dock.module.css"

const loadSearch = () => import("./Search")
const Search = lazy(loadSearch)

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
const inDialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null

/** `/` and Ctrl+K open search, Ctrl+Z takes the last change back; not while typing or in a dialog. */
function useShortcuts(openSearch: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || inDialog()) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if ((mod && key === "k") || (!mod && key === "/" && !typing(e.target))) {
        e.preventDefault()
        openSearch()
      } else if (mod && key === "z" && !e.shiftKey && !typing(e.target)) {
        e.preventDefault()
        undo()
      }
    }
    addEventListener("keydown", onKey)
    return () => removeEventListener("keydown", onKey)
  }, [openSearch])
}

/** Tells the page how much of its bottom the dock and what is above it cover. */
function useCover() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement
    const seen = new ResizeObserver(() => root.style.setProperty("--dock-height", `${el.offsetHeight}px`))
    seen.observe(el)
    return () => {
      seen.disconnect()
      root.style.removeProperty("--dock-height")
    }
  }, [])
  return ref
}

/** The name of an item, unfolded next to its icon. */
function Name({ open, text }: { open: boolean; text: string }) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.span
          className={styles.name}
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: "auto", opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={reduced ? { duration: 0 } : motionTokens.spring.morph}
        >
          <span>{text}</span>
        </motion.span>
      )}
    </AnimatePresence>
  )
}

/** The way around the app. It floats over every page, with what just changed and what plays now. */
export function Dock() {
  const { pathname } = useLocation()
  const page = pageOf(pathname)
  const here = page === "advanced" ? "settings" : page
  const [near, setNear] = useState<string | null>(null)
  const [search, setSearch] = useState<{ open: boolean; from: HTMLElement | null } | null>(null)
  const openSearch = useCallback(() => {
    const from = document.activeElement
    setSearch({ open: true, from: from instanceof HTMLElement ? from : null })
  }, [])
  const closeSearch = useCallback(() => setSearch((s) => s && { ...s, open: false }), [])
  const cover = useCover()
  const reduced = useReducedMotion()
  // no room next to the items: what plays goes above the dock, and one name unfolds at a time
  const compact = useMedia("(max-width: 820px)")
  const phone = useMedia("(max-width: 640px)")
  useShortcuts(openSearch)
  const { data: update } = useUpdate()
  /** A new version, said where it is installed. */
  const fresh = update?.newer && update.latest ? `version ${update.latest.replace(/^v/, "")} is ready` : null

  const open = (id: string) => near === id || (id === here && (!phone || near === null))
  const point = (id: string, load: () => void) => ({
    onPointerEnter: (e: PointerEvent) => {
      load()
      if (e.pointerType !== "touch") setNear(id)
    },
    onFocus: (e: FocusEvent) => {
      if (!e.currentTarget.matches(":focus-visible")) return
      load()
      setNear(id)
    },
    onBlur: () => setNear(null),
  })

  return (
    <>
      <motion.div ref={cover} className={styles.stack} layoutRoot>
        <Tray />
        <Connection />
        {compact && <NowPlaying />}
        <nav className={styles.dock} aria-label="Main" onPointerLeave={() => setNear(null)}>
          {ITEMS.map(({ id, name, to, icon: Icon }) => {
            const news = id === "settings" ? fresh : null
            return (
              <Link
                key={id}
                to={news && here !== id ? `${to}#updates` : to}
                className={styles.item}
                aria-label={news ? `${name}, ${news}` : name}
                title={news ? news.replace(/^v/, "V") : undefined}
                data-news={news ? "" : undefined}
                aria-current={here === id ? "page" : undefined}
                data-open={open(id) || undefined}
                {...point(id, () => preload(id))}
              >
                {here === id && (
                  <motion.span
                    className={styles.here}
                    layoutId="dock-here"
                    layoutDependency={here}
                    transition={reduced ? { duration: 0 } : motionTokens.spring.morph}
                  />
                )}
                <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                <Name open={open(id)} text={name} />
              </Link>
            )
          })}
          <span className={styles.rule} aria-hidden="true" />
          <button
            type="button"
            className={styles.item}
            aria-label="Search"
            aria-haspopup="dialog"
            aria-keyshortcuts="/ Control+K Meta+K"
            data-open={open("search") || undefined}
            onClick={openSearch}
            {...point("search", () => void loadSearch().catch(() => {}))}
          >
            <SearchIcon size={20} strokeWidth={1.75} aria-hidden="true" />
            <Name open={open("search")} text="Search" />
          </button>
          {!compact && <NowPlaying inDock />}
        </nav>
      </motion.div>
      {search && (
        <Suspense>
          <Search {...search} onClose={closeSearch} />
        </Suspense>
      )}
    </>
  )
}
