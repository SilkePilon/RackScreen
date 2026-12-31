import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react"
import * as Sheet from "@radix-ui/react-dialog"
import { Anchor } from "@radix-ui/react-popover"
import { Plus } from "lucide-react"
import { AnimatePresence } from "motion/react"

import { useMedia } from "@/app/media"
import { Button } from "@/components/arc/button/button"
import { Kbd } from "@/components/arc/kbd/kbd"
import { Popover, PopoverContent } from "@/components/arc/popover/popover"
import { Library, preloadLibrary } from "@/components/Library/Library"
import { useWidgetOf } from "@/data/catalog"
import { change, notice, useConfig } from "@/data/changes"
import { inTheWay, showWidget } from "@/data/play"
import { useInfo, usePower, useSources, useStatus } from "@/data/queries"
import type { RackScreen, RackState } from "@/data/rack"
import { entryRole } from "@/data/roles"
import { lackOf } from "@/data/trouble"
import { Block, type Handle } from "./Block"
import { Inspector } from "./Inspector"
import {
  across,
  clockText,
  detent,
  dropPlace,
  GAP,
  MAX_SECS,
  snapSecs,
  startsOf,
  stepSecs,
  tallScale,
  tallSizes,
  ticksOf,
  wideLength,
  wideScale,
} from "./layout"
import {
  editOf,
  follow,
  insert,
  itemOf,
  move,
  secsOf,
  setSecs,
  spotOf,
  without,
  type Item,
  type Loops,
} from "./loops"
import { ScreenTime } from "./ScreenTime"
import { SETTLE_MS } from "./settled"
import { usePointer, type Hand, type Reach } from "./usePointer"
import styles from "./Timeline.module.css"

const LANE = 88
const RULER = 40
const BLOCK = 72
const SHOW_SECS = 30

/** What is in hand, by a pointer or by the keys. The scale stands still for as long. */
type Grab = { id: number; by: "pointer" | "keys"; pps: number } & (
  | {
      kind: "move"
      screen: number
      /** The place it gets, counted without itself. */
      index: number
      /** It is the last one of its screen, and may not leave it. */
      refused: boolean
    }
  | { kind: "size"; secs: number; drawn: number }
)

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

interface Props {
  screens: RackScreen[]
  state: RackState
  /** One screen (0-based), from top to bottom. Without it all of them, from left to right. */
  only?: number
  /** Above the track of the one screen, next to the length of its loop. */
  heading?: ReactNode
}

/** The loops of the config with ids. An edit is in them at once, a moment before the config has it. */
function useBoard() {
  const { screens: cfg } = useConfig()
  const [board, setBoard] = useState(() => ({ cfg, loops: follow([], cfg) }))
  let { loops } = board
  if (board.cfg !== cfg) {
    loops = follow(loops, cfg)
    setBoard({ cfg, loops })
  }
  const edit = (next: Loops, text: string, key?: string) => {
    const set = editOf(loops, next)
    if (Object.keys(set).length === 0) return
    setBoard({ cfg, loops: next })
    void change({ text, set, key })
  }
  return { cfg, loops, edit }
}

/** The loops of the screens on one scale, to move, pull, add and take out. */
export function Timeline({ screens, state, only, heading }: Props) {
  const { cfg, loops, edit } = useBoard()
  const { homeassistant } = useConfig()
  const widgetOf = useWidgetOf()
  const { data: status } = useStatus()
  const { data: sources } = useSources()
  const { data: power } = usePower()
  const { data: info } = useInfo()
  const touch = useMedia("(pointer: coarse)")
  const editable = info?.config_writable !== false
  const blocked = inTheWay(status, power?.view?.takeover)
  const tall = only !== undefined

  const [grab, setGrab] = useState<Grab | null>(null)
  const inHand = useRef<Grab | null>(null)
  const take = (next: Grab | null) => {
    inHand.current = next
    setGrab(next)
  }
  const [open, setOpen] = useState<number | null>(null)
  const [adding, setAdding] = useState<{ screen: number; after: number | null } | null>(null)
  const [picking, setPicking] = useState(false)
  const [stop, setStop] = useState<number | null>(null)
  const [keys, setKeys] = useState(false)
  const [said, setSaid] = useState("")

  // ------------------------------------------------------------ where all is

  const area = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(0)
  useEffect(() => {
    const seen = new ResizeObserver(([e]) => setView(Math.floor(e.contentRect.width)))
    if (scroller.current) seen.observe(scroller.current)
    return () => seen.disconnect()
  }, [])

  const from = grab ? spotOf(loops, grab.id) : null
  // someone else took it out of the loop while it was in hand
  const held = from ? grab : null
  const shown = held?.kind === "move" && !held.refused ? move(loops, held.id, held) : loops
  const sizing = held?.kind === "size" ? held : null
  const secsAt = (item: Item, screen: number) =>
    sizing?.id === item.id ? sizing.secs : secsOf(item, cfg[screen])
  const drawnAt = (item: Item, screen: number) =>
    sizing?.id === item.id ? sizing.drawn : secsOf(item, cfg[screen])
  const lanes = tall ? [Math.min(only, cfg.length - 1)] : cfg.map((_, i) => i)
  const tracks = lanes.map((screen) => shown[screen].map((x) => drawnAt(x, screen)))
  const pps = held?.pps ?? (tall ? tallScale(tracks[0]) : wideScale(tracks, view))
  const sizesOf = (track: number[]) => (tall ? tallSizes(track, pps) : track.map((s) => s * pps))
  const length = tall ? (startsOf(sizesOf(tracks[0])).at(-1) ?? 0) : wideLength(tracks, pps, view)
  const longest = Math.max(...tracks.map((t) => t.reduce((a, b) => a + b, 0)))

  const rectOf = (lane: number, start: number, size: number): Rect =>
    tall
      ? { x: 0, y: start, width: view, height: size - GAP }
      : {
          x: start,
          y: RULER + lane * LANE + (LANE - BLOCK) / 2,
          width: Math.max(4, size - GAP),
          height: BLOCK,
        }
  const rects = new Map<number, Rect>()
  lanes.forEach((screen, lane) => {
    const sizes = sizesOf(tracks[lane])
    const starts = startsOf(sizes)
    shown[screen].forEach((x, i) => rects.set(x.id, rectOf(lane, starts[i], sizes[i])))
  })

  /** The screen and the place for a block with its beginning at `at`, over the track of `lane`. */
  const placeFor = (id: number, lane: number, at: number) => {
    const screen = lanes[Math.min(lanes.length - 1, Math.max(0, lane))]
    const others = loops[screen].filter((x) => x.id !== id).map((x) => secsOf(x, cfg[screen]))
    return { screen, index: dropPlace(sizesOf(others), at) }
  }
  const leaves = (id: number, screen: number) => {
    const spot = spotOf(loops, id)
    return spot !== null && spot.screen !== screen && loops[spot.screen].length === 1
  }

  // ------------------------------------------------------------ edits

  const nameOf = (item: Item) => widgetOf(entryRole(item.entry)).name
  const itemAt = (id: number) => {
    const spot = spotOf(loops, id)
    return spot && { ...spot, item: loops[spot.screen][spot.index] }
  }
  const refuse = (screen: number) => notice(`Screen ${screen + 1} needs one widget`)
  const settling = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const handles = useRef(new Map<number, Handle>())
  const register = useCallback((id: number, handle: Handle | null) => {
    if (handle) handles.current.set(id, handle)
    else handles.current.delete(id)
  }, [])
  const focus = (id: number | null) => {
    if (id !== null) handles.current.get(id)?.el.focus({ preventScroll: true })
  }

  /** With the seconds that are not sent yet, so another edit takes them along. */
  const pending = () => {
    clearTimeout(settling.current)
    const it = inHand.current
    if (it?.kind !== "size") return loops
    take(null)
    return setSecs(loops, it.id, it.secs)
  }
  const relocate = (id: number, to: { screen: number; index: number }) => {
    const was = itemAt(id)
    if (!was) return
    const next = move(pending(), id, to)
    const before = next[to.screen][to.index - 1]
    const name = nameOf(was.item)
    edit(
      next,
      was.screen !== to.screen
        ? `${name} moved to Screen ${to.screen + 1}`
        : before
          ? `${name} now comes after ${nameOf(before)}`
          : `${name} now comes first on Screen ${to.screen + 1}`
    )
  }
  const remove = (id: number) => {
    const was = itemAt(id)
    if (!was) return
    const loop = loops[was.screen]
    if (loop.length === 1) return refuse(was.screen)
    const heir = (loop[was.index + 1] ?? loop[was.index - 1]).id
    setStop(heir)
    setOpen(null)
    focus(heir)
    edit(without(pending(), id), `${nameOf(was.item)} removed from Screen ${was.screen + 1}`)
  }
  /** Puts down what is in hand: one edit, and one step back. */
  const drop = () => {
    clearTimeout(settling.current)
    const it = inHand.current
    if (!it) return
    take(null)
    const was = itemAt(it.id)
    if (!was) return
    if (it.kind === "size") {
      if (it.secs !== secsOf(was.item, cfg[was.screen]))
        edit(
          setSecs(loops, it.id, it.secs),
          `${nameOf(was.item)} now shows for ${it.secs} s`,
          `secs:${it.id}`
        )
    } else if (it.refused || leaves(it.id, it.screen)) refuse(was.screen)
    else if (was.screen === it.screen && was.index === it.index) {
      if (it.by === "keys") setSaid(`${nameOf(was.item)} stays where it was`)
    } else relocate(it.id, it)
  }
  const putBack = () => {
    clearTimeout(settling.current)
    const it = inHand.current
    if (!it) return
    take(null)
    const was = itemAt(it.id)
    if (was) setSaid(`${nameOf(was.item)} is back where it was`)
  }
  /** From the keys and the inspector: in view at once, sent when it stops changing. */
  const resize = (id: number, secs: number) => {
    const next = Math.min(MAX_SECS, secs)
    take({ kind: "size", id, by: "keys", pps, secs: next, drawn: next })
  }
  const dropLater = useRef(drop)
  useEffect(() => {
    dropLater.current = drop
  })
  useEffect(
    () => () => {
      clearTimeout(settling.current)
      if (inHand.current?.kind === "size") dropLater.current()
    },
    []
  )

  // ------------------------------------------------------------ the pointer

  const pointer = usePointer({
    area,
    scroller,
    enabled: editable,
    onLift: (id, hand) => {
      drop()
      setOpen(null)
      const spot = itemAt(id)
      if (!spot) return
      const secs = secsOf(spot.item, cfg[spot.screen])
      const { screen, index } = spot
      take(
        hand === "size"
          ? { kind: "size", id, by: "pointer", pps, secs, drawn: secs }
          : { kind: "move", id, by: "pointer", pps, screen, index, refused: false }
      )
    },
    onMove: (id: number, hand: Hand, at: Reach) => {
      const spot = itemAt(id)
      const handle = handles.current.get(id)
      if (!spot || !handle || !inHand.current) return
      if (hand === "size") {
        const pulled = tall ? at.y - at.fromY : at.x - at.fromX
        const raw = secsOf(spot.item, cfg[spot.screen]) + pulled / pps
        // a hand that is only just closed has not pulled yet
        const secs = Math.abs(pulled) < 4 ? secsOf(spot.item, cfg[spot.screen]) : snapSecs(raw)
        take({ kind: "size", id, by: "pointer", pps, secs, drawn: detent(raw) })
        return
      }
      const x = at.x - at.grabX
      const y = at.y - at.grabY
      const low = RULER + lanes.length * LANE - BLOCK
      const top = tall ? Math.max(-12, Math.min(length, y)) : Math.max(RULER / 2, Math.min(low, y))
      handle.x.jump(tall ? 0 : Math.max(-8, x))
      handle.y.jump(top)
      const lane = tall ? 0 : Math.floor((top + BLOCK / 2 - RULER) / LANE)
      const to = placeFor(id, lane, tall ? y : x)
      const refused = leaves(id, to.screen)
      const now = inHand.current
      if (
        now.kind !== "move" ||
        now.screen !== to.screen ||
        now.index !== to.index ||
        now.refused !== refused
      )
        take({ kind: "move", id, by: "pointer", pps, ...to, refused })
    },
    onDrop: drop,
    onCancel: putBack,
  })

  const escape = useRef(putBack)
  useEffect(() => {
    escape.current = () => {
      pointer.release()
      putBack()
    }
  })
  const loose = held?.kind === "move" || held?.by === "pointer"
  useEffect(() => {
    if (!loose) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.preventDefault()
      e.stopPropagation()
      escape.current()
    }
    addEventListener("keydown", onKey, true)
    return () => removeEventListener("keydown", onKey, true)
  }, [loose])

  // ------------------------------------------------------------ the keys

  const idOf = (target: EventTarget) => {
    const el = (target as HTMLElement).closest<HTMLElement>("[data-block]")
    return el ? Number(el.dataset.block) : null
  }
  const carry = (it: Extract<Grab, { kind: "move" }>, to: { screen: number; index: number }) => {
    if (leaves(it.id, to.screen)) return refuse(spotOf(loops, it.id)!.screen)
    take({ ...it, ...to, refused: false })
    const others = loops[to.screen].filter((x) => x.id !== it.id).length
    setSaid(`Place ${to.index + 1} of ${others + 1} on Screen ${to.screen + 1}`)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const id = idOf(e.target)
    const at = id === null ? null : itemAt(id)
    if (id === null || !at || e.ctrlKey || e.metaKey || e.altKey) return
    const { screen, index, item } = at
    const it = held?.kind === "move" && held.by === "keys" ? held : null
    const back = e.key === "ArrowLeft" || (tall && e.key === "ArrowUp")
    const on = e.key === "ArrowRight" || (tall && e.key === "ArrowDown")
    const way = back ? -1 : on ? 1 : 0
    const over = tall ? 0 : e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0
    const locked = () => {
      if (!editable) setSaid("Changes cannot be saved")
      return !editable
    }

    if (e.key === "Enter") {
      // the click that it makes opens the block
      if (!it) return
      drop()
    } else if (e.key === " ") {
      if (e.repeat || locked()) void 0
      else if (it) drop()
      else {
        drop()
        setOpen(null)
        take({ kind: "move", id, by: "keys", pps, screen, index, refused: false })
        setSaid(`${nameOf(item)} picked up. Arrows move it, Space puts it down, Escape puts it back.`)
      }
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (!it && !locked()) remove(id)
    } else if (e.key === "Insert" || e.key === "+") {
      if (!it && !locked()) add(screen, id)
    } else if (way && e.shiftKey) {
      if (it || locked()) return
      const secs = stepSecs(held?.kind === "size" ? held.secs : secsOf(item, cfg[screen]), way)
      resize(id, secs)
      setSaid(`${secs} seconds`)
    } else if (way && it) {
      const last = loops[it.screen].filter((x) => x.id !== id).length
      const to = Math.min(last, Math.max(0, it.index + way))
      if (to !== it.index) carry(it, { screen: it.screen, index: to })
    } else if (way) focus(loops[screen][index + way]?.id ?? null)
    else if (over) {
      const target = (it?.screen ?? screen) + over
      const rect = rects.get(id)
      if (!loops[target] || !rect) void 0
      else if (it) carry(it, placeFor(id, target, rect.x))
      else {
        const sizes = sizesOf(loops[target].map((x) => secsOf(x, cfg[target])))
        focus(loops[target][across(sizes, rect.x + rect.width / 2)]?.id ?? null)
      }
    } else if ((e.key === "Home" || e.key === "End") && !it) {
      focus(loops[screen].at(e.key === "Home" ? 0 : -1)?.id ?? null)
    } else return
    e.preventDefault()
  }
  const onKeyUp = (e: KeyboardEvent) => {
    // the click of the space bar
    if (e.key === " ") e.preventDefault()
    if (held?.kind === "size" && held.by === "keys" && open === null) drop()
  }
  const onFocus = (e: FocusEvent) => {
    const id = idOf(e.target)
    if (id === null) return
    setStop(id)
    setKeys(e.target.matches(":focus-visible"))
    handles.current.get(id)?.el.scrollIntoView({ block: "nearest", inline: "nearest" })
  }
  const onBlur = () => {
    setKeys(false)
    if (inHand.current?.by !== "keys" || open !== null) return
    if (inHand.current.kind === "size") drop()
    else putBack()
  }
  const place = held?.kind === "move" && held.by === "keys" ? `${held.screen} ${held.index}` : null
  useEffect(() => {
    if (place) slot.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" })
  }, [place])

  // ------------------------------------------------------------ opening and adding

  const onClick = (e: MouseEvent) => {
    const id = idOf(e.target)
    if (id === null || pointer.swallows(e)) return
    setStop(id)
    setOpen(openAtPress.current === id && e.detail !== 0 ? null : id)
  }
  /** A press outside closes the details before the click of that press comes. */
  const openAtPress = useRef<number | null>(null)
  const close = () => {
    drop()
    setOpen(null)
  }
  const add = (screen: number, after: number | null = null) => {
    setAdding({ screen, after })
    setPicking(true)
  }
  const fresh = useRef<number | null>(null)
  const added = useRef<number | null>(null)
  const pick = (role: string, name: string) => {
    if (!adding) return
    const { screen } = adding
    const after = loops[screen].findIndex((x) => x.id === adding.after)
    const item = itemOf(role)
    fresh.current = added.current = item.id
    edit(
      insert(pending(), item, { screen, index: after < 0 ? loops[screen].length : after + 1 }),
      `${name} added to Screen ${screen + 1}`
    )
  }
  useEffect(() => {
    if (fresh.current === null) return
    const el = handles.current.get(fresh.current)?.el
    fresh.current = null
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" })
  }, [loops])

  const opened = open === null ? null : itemAt(open)
  const details = opened && (
    <Details
      key={opened.item.id}
      {...{ screens: cfg.length, editable, blocked }}
      role={entryRole(opened.item.entry)}
      own={typeof opened.item.entry !== "string" && opened.item.entry.secs != null}
      screen={opened.screen}
      screenSecs={cfg[opened.screen].cycle_secs}
      alone={loops[opened.screen].length === 1}
      secs={secsAt(opened.item, opened.screen)}
      onSecs={(secs) => {
        resize(opened.item.id, secs)
        clearTimeout(settling.current)
        settling.current = setTimeout(() => dropLater.current(), SETTLE_MS)
      }}
      onFollow={() => {
        edit(
          setSecs(pending(), opened.item.id, null),
          `${nameOf(opened.item)} follows the time of Screen ${opened.screen + 1}`
        )
      }}
      onScreen={(screen) => relocate(opened.item.id, { screen, index: loops[screen].length })}
      onShow={() => {
        void showWidget(entryRole(opened.item.entry), opened.screen, SHOW_SECS)
        close()
      }}
      onRemove={() => remove(opened.item.id)}
    />
  )
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          (open === null ? undefined : handles.current.get(open)?.el.getBoundingClientRect()) ??
          new DOMRect(),
      },
    }),
    [open]
  )
  const back = (e: Event) => {
    e.preventDefault()
    // only when nothing else took it
    if (document.activeElement === document.body || document.activeElement === null)
      focus(stop !== null && handles.current.has(stop) ? stop : tabStop)
  }

  // ------------------------------------------------------------ drawing

  const lacks = new Map(
    [...new Set(loops.flat().map((x) => entryRole(x.entry)))].map((role) => [
      role,
      lackOf(widgetOf(role), sources, status, homeassistant.entities ?? []),
    ])
  )
  const passed = (item: Item) => lacks.get(entryRole(item.entry))?.passed ?? false
  const dark = state === "stopped" || state === "starting" || state === "loading"
  /** The block that is on, for each screen. */
  const current = new Map<number, RackScreen>()
  for (const s of screens) {
    const entry = s.status?.entry ?? null
    const item = entry === null ? undefined : loops[s.index]?.[entry]
    if (item && !dark && entryRole(item.entry) === s.entries[entry!]?.role) current.set(item.id, s)
  }
  const ids = lanes.flatMap((screen) => loops[screen].map((x) => x.id))
  const tabStop = stop !== null && ids.includes(stop) ? stop : ids[0]
  const target = held?.kind === "move" ? rects.get(held.id) : undefined

  const times = (screen: number, short = false) => {
    const loop = shown[screen]
    const round = loop.filter((x) => !passed(x)).reduce((a, x) => a + secsAt(x, screen), 0)
    return (
      <ScreenTime
        short={short}
        id={short ? "screens-cycle-secs" : undefined}
        screen={screen}
        secs={cfg[screen].cycle_secs}
        round={loop.length > 1 ? round : null}
        followers={loop.filter((x) => typeof x.entry === "string" || x.entry.secs == null).map(nameOf)}
        editable={editable}
      />
    )
  }

  const blocks = lanes.flatMap((screen) =>
    loops[screen].map((x, i) => {
      const role = entryRole(x.entry)
      const { name, picture, color } = widgetOf(role)
      const lack = lacks.get(role) ?? null
      const on = current.get(x.id)
      const mine = held?.id === x.id ? held : null
      const home = mine?.kind === "move" && !mine.refused ? mine.screen : screen
      const secs = secsAt(x, home)
      const rect = rects.get(x.id)!
      const where = `Screen ${screen + 1}, ${i + 1} of ${loops[screen].length}`
      return (
        <Block
          key={x.id}
          id={x.id}
          name={name}
          picture={picture}
          color={color}
          secs={secs}
          drawn={drawnAt(x, home)}
          {...rect}
          view={view}
          tall={tall}
          label={`${name}, ${secs} seconds, ${where}${on && !on.status?.hold && !on.status?.pinned && state === "on" ? ", on now" : ""}${lack ? `. ${lack.text}` : ""}`}
          lack={lack && (lack.passed ? "passed" : "empty")}
          lifted={mine?.kind === "move" ? mine.by : null}
          sizing={mine?.kind === "size"}
          tight={sizing?.by === "pointer"}
          tip={
            mine?.kind === "size"
              ? `${mine.secs}\u00a0s`
              : mine?.kind === "move" && mine.refused
                ? `Screen ${screen + 1} needs one widget`
                : null
          }
          open={open === x.id}
          tabStop={tabStop === x.id}
          status={on?.status ?? null}
          paused={state !== "on" || (on?.status?.hold ?? null) !== null || !!on?.status?.pinned}
          editable={editable}
          register={register}
        />
      )
    })
  )

  /** After the last block: how the loop goes on. */
  const ends = lanes.map((screen, lane) => {
    const loop = shown[screen]
    const sizes = sizesOf(tracks[lane])
    const start = startsOf(sizes).at(-1)!
    const first = loop.find((x) => !passed(x)) ?? loop[0]
    if (loop.length === 1) {
      if (!editable || held) return null
      const rect = tall ? rectOf(lane, start, 72) : rectOf(lane, start, Math.min(length - start, 15 * pps))
      return (
        <button
          key={screen}
          type="button"
          className={styles.blank}
          style={placed(rect)}
          onPointerEnter={preloadLibrary}
          onClick={() => add(screen)}
        >
          <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
          Add a widget
        </button>
      )
    }
    const room = tall ? 72 : Math.min(secsAt(first, screen) * pps, length - start)
    if (room < 60) return null
    return (
      <div key={screen} className={styles.again} style={placed(rectOf(lane, start, room))} aria-hidden="true">
        <img src={widgetOf(entryRole(first.entry)).picture} alt="" width={56} height={56} draggable={false} />
        <span>Starts again</span>
      </div>
    )
  })

  const track = (
    <div ref={scroller} className={styles.scroller} data-long={(!tall && length > view) || undefined}>
      <div
        ref={area}
        id={view > 0 ? "screens-roles" : undefined}
        className={styles.area}
        role="group"
        aria-label={tall ? `The loop of Screen ${lanes[0] + 1}` : "The loops of the screens"}
        data-tight={sizing?.by === "pointer" || undefined}
        data-busy={(held?.by === "pointer" && held.kind) || undefined}
        style={tall ? { height: length + 72 } : { width: length }}
        {...pointer.handlers}
        onPointerDownCapture={() => {
          openAtPress.current = open
        }}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {!tall && (
          <>
            <div className={styles.lines} aria-hidden="true">
              {lanes.map((screen, lane) => (
                <i key={screen} style={{ top: RULER + (lane + 1) * LANE - 1 }} />
              ))}
            </div>
            <div className={styles.ruler} aria-hidden="true">
              {view > 0 &&
                ticksOf(longest, pps).map((t) => (
                  <i key={t.at} data-major={t.major || undefined} style={{ left: t.at * pps }}>
                    {t.major && <span>{clockText(t.at)}</span>}
                  </i>
                ))}
            </div>
          </>
        )}
        {view > 0 && (
          <>
            {ends}
            {target && (
              <div
                ref={slot}
                className={styles.slot}
                data-keys={held?.by === "keys" || undefined}
                style={placed(target)}
                aria-hidden="true"
              />
            )}
            <AnimatePresence key={only} initial={false}>
              {blocks}
            </AnimatePresence>
          </>
        )}
      </div>
    </div>
  )

  const addButton = (screen: number, text?: string) => (
    <Button
      key={screen}
      variant="secondary"
      iconOnly={!text}
      aria-label={text ? undefined : `Add a widget to Screen ${screen + 1}`}
      onPointerEnter={preloadLibrary}
      onFocus={preloadLibrary}
      onClick={() => add(screen)}
    >
      <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
      {text}
    </Button>
  )

  return (
    <section
      aria-label="Timeline"
      style={{ "--lane": `${LANE}px`, "--ruler": `${RULER}px`, "--lanes": lanes.length } as CSSProperties}
    >
      <p id="timeline-keys" hidden>
        {editable
          ? "Arrows go to another widget. Enter opens it. Space picks it up to move it with the arrows. Shift with an arrow changes its time. Plus adds one after it. Delete removes it."
          : "Arrows go to another widget. Enter opens it."}
      </p>
      <p className="sr-only" role="status" data-said="">
        {said}
      </p>
      {tall ? (
        <>
          <div className={styles.tallHead}>
            {heading}
            {times(lanes[0], true)}
          </div>
          <div className={styles.tall}>
            <div className={styles.clocks} aria-hidden="true">
              {view > 0 && clocks(shown[lanes[0]], tracks[0], sizesOf(tracks[0]), passed)}
            </div>
            {track}
            {editable && loops[lanes[0]].length > 1 && (
              <div className={styles.more}>{addButton(lanes[0], "Add a widget")}</div>
            )}
          </div>
        </>
      ) : (
        <>
          <Hint keys={keys} held={held} touch={touch} editable={editable} />
          <div className={styles.wide}>
            <div id="screens-cycle-secs" className={styles.names}>
              {lanes.map((screen) => (
                <div
                  key={screen}
                  id={`screen-${screen + 1}`}
                  data-target={
                    (held?.kind === "move" && !held.refused && held.screen === screen) || undefined
                  }
                >
                  {times(screen)}
                </div>
              ))}
            </div>
            {track}
            <div className={styles.adds}>{editable && lanes.map((screen) => addButton(screen))}</div>
          </div>
        </>
      )}

      {tall ? (
        <Sheet.Root open={opened !== null} onOpenChange={(next) => !next && close()}>
          <Sheet.Portal>
            <Sheet.Overlay className={styles.scrim} />
            <Sheet.Content className={styles.sheet} aria-describedby={undefined} onCloseAutoFocus={back}>
              <Sheet.Title asChild>
                <span className="sr-only">{opened ? nameOf(opened.item) : "Widget"}</span>
              </Sheet.Title>
              {details}
            </Sheet.Content>
          </Sheet.Portal>
        </Sheet.Root>
      ) : (
        <Popover open={opened !== null} onOpenChange={(next) => !next && close()}>
          <Anchor virtualRef={anchor} />
          <PopoverContent
            side="top"
            align="center"
            sideOffset={12}
            collisionPadding={16}
            updatePositionStrategy="always"
            aria-label={opened ? nameOf(opened.item) : undefined}
            onCloseAutoFocus={back}
          >
            {details}
          </PopoverContent>
        </Popover>
      )}
      {adding && (
        <Library
          open={picking}
          onClose={() => setPicking(false)}
          title={`Add to Screen ${adding.screen + 1}`}
          description={`It comes ${comesAfter(loops[adding.screen], adding.after, nameOf)} and shows for ${cfg[adding.screen].cycle_secs} seconds.`}
          purpose="loop"
          onPick={(w) => pick(w.id, w.name)}
          next={() => (added.current === null ? null : (handles.current.get(added.current)?.el ?? null))}
        />
      )}
    </section>
  )
}

const placed = ({ x, y, width, height }: Rect): CSSProperties => ({
  transform: `translate(${x}px, ${y}px)`,
  width,
  height,
})

const comesAfter = (loop: Item[], after: number | null, nameOf: (item: Item) => string) =>
  `after ${nameOf(loop.find((x) => x.id === after) ?? loop[loop.length - 1])}`

/** On a tall track every block has the time at which it comes, from the start of the loop. */
function clocks(loop: Item[], secs: number[], sizes: number[], passed: (item: Item) => boolean) {
  const starts = startsOf(sizes)
  let time = 0
  const marks = loop.map((item, i) => {
    const mark = passed(item) ? null : { key: item.id, top: starts[i], text: clockText(time) }
    if (!passed(item)) time += secs[i]
    return mark
  })
  return [
    ...marks,
    loop.length > 1 ? { key: "end", top: starts[loop.length], text: clockText(time) } : null,
  ].map(
    (m) =>
      m && (
        <i key={m.key} style={{ transform: `translateY(${m.top}px)` }}>
          {m.text}
        </i>
      )
  )
}

type DetailsProps = Omit<Parameters<typeof Inspector>[0], "widget" | "lack"> & { role: string }

function Details({ role, ...rest }: DetailsProps) {
  const widget = useWidgetOf()(role)
  const { data: sources } = useSources()
  const { data: status } = useStatus()
  const { homeassistant } = useConfig()
  const lack = lackOf(widget, sources, status, homeassistant.entities ?? [])
  return <Inspector widget={widget} lack={lack} {...rest} />
}

/** What a hand or the keys can do here, for the one that is used. */
function Hint(p: { keys: boolean; held: Grab | null; touch: boolean; editable: boolean }) {
  let text: ReactNode = `${p.touch ? "Hold" : "Drag"} a widget to move it, pull its edge to change its time`
  if (!p.editable) text = null
  else if (p.held?.kind === "move" && p.held.by === "keys")
    text = (
      <>
        <Keys name="Move" keys={["left", "right", "up", "down"]} />
        <Keys name="Put down" keys={["space"]} />
        <Keys name="Put back" keys={["esc"]} />
      </>
    )
  else if (p.held?.by === "pointer" && !p.touch)
    text = (
      <>
        <Keys name="Put back" keys={["esc"]} />
      </>
    )
  else if (p.keys)
    text = (
      <>
        <Keys name="Open" keys={["enter"]} />
        <Keys name="Move" keys={["space"]} />
        <Keys name="Time" keys={["shift", "left", "right"]} />
        <Keys name="Add" keys={["plus"]} />
        <Keys name="Remove" keys={["delete"]} />
      </>
    )
  return (
    <div className={styles.hint} aria-hidden="true">
      {text}
    </div>
  )
}

const Keys = ({ name, keys }: { name: string; keys: string[] }) => (
  <span>
    <Kbd keys={keys} size="sm" />
    {name}
  </span>
)
