import { useRef, useState, type KeyboardEvent } from "react"
import { useReducedMotion } from "motion/react"

import { Button } from "@/components/arc/button/button"
import { Select } from "@/components/arc/select/select"
import Slider from "@/components/arc/slider/slider"
import { Anchor, Choice, useEditable } from "@/components/Field/Field"
import { usePower, useStatus } from "@/data/queries"
import { change, useValue } from "@/data/changes"
import { inTheWay, tryTransition } from "@/data/play"
import {
  DIRECTION_LABELS,
  effectiveDirection,
  formatSecs,
  MAX_SECS,
  MIN_SECS,
  STYLES,
  styleInfo,
  type TransitionDirection,
} from "@/data/transitions"
import type { ShowTransitionCfg, TransitionsCfg } from "@/data/types"
import { Moving } from "./Moving"
import { Section } from "./Section"
import styles from "./Settings.module.css"

/** Another style keeps the direction when it knows it, else it goes its own way. */
const directionFor = (style: string, direction: string) =>
  styleInfo(style).directions.includes(direction as TransitionDirection) ? direction : ""

const TILES = [
  ...STYLES,
  { id: "random", title: "Random", blurb: "Another style each time.", heavy: false },
] as const

export function Transitions() {
  const cfg = useValue<TransitionsCfg>("transitions")
  const editable = useEditable()
  const reduced = useReducedMotion()
  const [asked, setAsked] = useState(false)
  const [length, setLength] = useState<number | null>(null)
  const chosen = cfg.random ? "random" : cfg.style
  const secs = length ?? cfg.secs
  const info = TILES.find((t) => t.id === chosen) ?? TILES[0]

  const choose = (id: string) => {
    if (id === "random")
      void change({ text: "Every transition is a surprise", set: { "transitions.random": true } }).catch(
        () => {}
      )
    else
      void change({
        text: `Transition is ${styleInfo(id).title}`,
        set: {
          "transitions.style": id,
          "transitions.direction": directionFor(id, cfg.direction),
          "transitions.random": false,
        },
      }).catch(() => {})
  }

  return (
    <Section id="transitions" title="Transitions" about="How one widget makes room for the next.">
      <div className={styles.styles}>
        <div className={styles.chosen}>
          <Moving
            style={chosen}
            direction={cfg.direction}
            secs={secs}
            from="cpu"
            to="weather"
            detail={200}
            asked={asked}
          />
          <h3>{info.title}</h3>
          <p>{info.blurb}</p>
          <TryIt />
        </div>
        <div>
          <Tiles
            chosen={chosen}
            disabled={!editable}
            direction={cfg.direction}
            asked={asked}
            onChoose={choose}
          />
          {reduced && (
            <p className={styles.quiet}>
              The previews stand still, because your device asks for less motion.{" "}
              <button type="button" className={styles.link} onClick={() => setAsked(!asked)}>
                {asked ? "Stop them" : "Play them"}
              </button>
            </p>
          )}
          <fieldset className={styles.pair} disabled={!editable}>
            <Anchor path="transitions.direction">
              <Direction
                style={cfg.random ? null : cfg.style}
                value={cfg.direction}
                onChange={(direction, name) =>
                  void change({
                    text: `Transition goes ${name}`,
                    set: { "transitions.direction": direction },
                  }).catch(() => {})
                }
              />
            </Anchor>
            <Anchor path="transitions.secs">
              <Length
                label="Length"
                value={secs}
                disabled={!editable || chosen === "cut"}
                onDrag={setLength}
                onChange={(value) =>
                  change({
                    text: `A transition takes ${formatSecs(value)}`,
                    set: { "transitions.secs": value },
                    key: "transitions.secs",
                  })
                    .catch(() => {})
                    .finally(() => setLength(null))
                }
              />
            </Anchor>
          </fieldset>
          {info.heavy && (
            <p className={styles.quiet}>
              {info.title} redraws the whole picture in every frame. On a slow Pi it can stutter.
            </p>
          )}
        </div>
      </div>
      <Shows cfg={cfg} editable={editable} asked={asked} />
    </Section>
  )
}

function Tiles(props: {
  chosen: string
  direction: string
  disabled: boolean
  asked: boolean
  onChoose: (id: string) => void
}) {
  const { chosen, direction, disabled, asked, onChoose } = props
  const box = useRef<HTMLDivElement>(null)
  const key = (e: KeyboardEvent, i: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (step === undefined || disabled) return
    e.preventDefault()
    const to = (i + step + TILES.length) % TILES.length
    box.current?.querySelectorAll<HTMLElement>("[role=radio]")[to].focus()
    onChoose(TILES[to].id)
  }
  const tile = (i: number) => {
    const { id, title } = TILES[i]
    return (
      <button
        key={id}
        type="button"
        role="radio"
        aria-checked={id === chosen}
        aria-disabled={disabled || undefined}
        tabIndex={id === chosen ? 0 : -1}
        className={styles.tile}
        onClick={() => !disabled && onChoose(id)}
        onKeyDown={(e) => key(e, i)}
      >
        <Moving
          style={id}
          direction={id === chosen ? direction : ""}
          secs={0.8}
          from="cpu"
          to="weather"
          delay={i * 0.09}
          asked={asked}
        />
        {title}
      </button>
    )
  }
  return (
    <Anchor path="transitions.style">
      <div ref={box} className={styles.tiles} role="radiogroup" aria-label="Transition style">
        {STYLES.map((_, i) => tile(i))}
        <Anchor path="transitions.random">{tile(TILES.length - 1)}</Anchor>
      </div>
    </Anchor>
  )
}

/** The ways a style can go. `null` is random, which takes any. */
function Direction(props: {
  style: string | null
  value: string
  onChange: (direction: string, name: string) => void
}) {
  const { style, value, onChange } = props
  const ways = style ? styleInfo(style).directions : []
  if (!style || !ways.length)
    return (
      <div className={styles.noway} tabIndex={-1}>
        <span>Direction</span>
        <p>{style ? `${styleInfo(style).title} has no direction.` : "Random takes any direction."}</p>
      </div>
    )
  return (
    <Choice
      label="Direction"
      value={effectiveDirection(style, value)}
      options={ways.map((d) => ({ value: d, label: DIRECTION_LABELS[d] }))}
      onChange={(d) => onChange(d, DIRECTION_LABELS[d as TransitionDirection].toLowerCase())}
    />
  )
}

function Length(props: {
  label: string
  value: number
  disabled: boolean
  onDrag: (secs: number) => void
  onChange: (secs: number) => void
}) {
  const tidy = (v: number) => Math.round(v * 100) / 100
  return (
    <Slider
      label={props.label}
      value={props.value}
      min={MIN_SECS}
      max={MAX_SECS}
      step={0.05}
      format={formatSecs}
      disabled={props.disabled}
      onValueChange={(v) => props.onDrag(tidy(v))}
      onValueCommit={(v) => props.onChange(tidy(v))}
    />
  )
}

function TryIt() {
  const { data: status } = useStatus()
  const { data: power } = usePower()
  const [busy, setBusy] = useState(false)
  const still = status && !status.screens.some((s) => s.next !== null)
  const why =
    inTheWay(status, power?.ups?.on_battery) ??
    (still ? "Every screen has one widget, so nothing changes. Add another one on Screens." : null)
  return (
    <>
      <Button
        variant="secondary"
        loading={busy}
        disabled={!status || why !== null}
        onClick={() => {
          setBusy(true)
          void tryTransition()
            .catch(() => {})
            .finally(() => setBusy(false))
        }}
      >
        Try it on the rack
      </Button>
      {why && <p className={styles.quiet}>{why}</p>}
    </>
  )
}

const SHOW = "freight"
/** Of the length, between two screens (`STAGGER` in crates/core/src/transition.rs). */
const STAGGER = 0.25
const WIDGETS = ["cpu", "weather", "music", "health"]

function Shows({ cfg, editable, asked }: { cfg: TransitionsCfg; editable: boolean; asked: boolean }) {
  const own = cfg.shows ?? null
  const [length, setLength] = useState<number | null>(null)
  const { secs, direction } = own ?? cfg
  const style = own ? own.style : cfg.random ? "random" : cfg.style
  const shown = length ?? secs
  const ways = own ? styleInfo(own.style).directions : []
  // one screen after the other, but a plain fade is everywhere at once
  const sweeps = !["fade-black", "crossfade", "cut"].includes(style)
  const left = effectiveDirection(style, direction) === "left"
  const save = (text: string, next: ShowTransitionCfg | null, key?: string) =>
    change({ text, set: { "transitions.shows": next }, key })
  return (
    <div className={styles.shows}>
      <div className={styles.four} aria-hidden="true">
        {WIDGETS.map((widget, i) => (
          <Moving
            key={widget}
            style={style}
            direction={direction}
            secs={shown}
            from={widget}
            to={{ show: SHOW, screen: i }}
            delay={sweeps ? (left ? 3 - i : i) * shown * STAGGER : 0}
            asked={asked}
          />
        ))}
      </div>
      <fieldset className={styles.own} disabled={!editable}>
        <Anchor path="transitions.shows">
          <Choice
            label="Into a show, and back"
            options={[
              { value: "same", label: "The same" },
              { value: "own", label: "Its own style" },
            ]}
            value={own ? "own" : "same"}
            onChange={(v) =>
              void save(
                v === "own" ? "Shows have a transition of their own" : "Shows use the same transition",
                v === "own" ? { style: cfg.style, direction: cfg.direction, secs: cfg.secs } : null
              ).catch(() => {})
            }
          />
        </Anchor>
        {own && (
          <>
            <Select
              label="Style"
              value={own.style}
              disabled={!editable}
              options={STYLES.map((s) => ({ value: s.id, label: s.title }))}
              onValueChange={(id) =>
                void save(`Shows start with ${styleInfo(id).title}`, {
                  ...own,
                  style: id,
                  direction: directionFor(id, own.direction),
                }).catch(() => {})
              }
            />
            {ways.length > 0 && (
              <Direction
                style={own.style}
                value={own.direction}
                onChange={(direction, name) =>
                  void save(`The transition of shows goes ${name}`, { ...own, direction }).catch(() => {})
                }
              />
            )}
            <Length
              label="Length"
              value={shown}
              disabled={!editable || own.style === "cut"}
              onDrag={setLength}
              onChange={(value) =>
                void save(
                  `The transition of shows takes ${formatSecs(value)}`,
                  { ...own, secs: value },
                  "transitions.shows.secs"
                )
                  .catch(() => {})
                  .finally(() => setLength(null))
              }
            />
          </>
        )}
      </fieldset>
    </div>
  )
}
