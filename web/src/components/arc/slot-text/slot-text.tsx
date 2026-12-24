"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import { AnimatePresence, animate, motion, useMotionValue, usePresence, useReducedMotion, useTransform, useVelocity } from "motion/react";
import styles from "./slot-text.module.css";
import { motionTokensV2 as motionTokens } from "../lib/motion-tokens";

/**
 * Text and numbers that spin into their new value like slot machine reels. Every character is a reel; digits count through
 * the wheel in the direction the number moved, letters shuffle through the alphabet, and reels stop one after another from
 * left to right with a soft, overshoot-free landing. Use it for prices, stats, and launch moments where a change deserves a beat.
 */
export interface SlotTextProps {
  /** The value to show. Numbers pass through format; strings render as they are. */
  value: string | number;
  /** Formats a number value. Defaults to en-US grouping, so 12480 reads 12,480. */
  format?: (value: number) => string;
  /** Seconds the first reel spins. Later reels add stagger. */
  duration?: number;
  /** Seconds between reels stopping, left to right. */
  stagger?: number;
  /** Extra full turns a digit makes before it lands. 0 rolls straight to the new digit. */
  spins?: number;
  /** Which end reels are matched from when the length changes. Numbers default to end, so 999 to 1,000 grows on the left. */
  align?: "start" | "end";
  /** Announce new values politely to screen readers. */
  announce?: boolean;
  className?: string;
  style?: CSSProperties;
}

const DIGITS = "0123456789";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = LOWER.toUpperCase();
/** Fast out, long soft landing, never past the target. */
const LANDING = [.12, .8, .16, 1] as const;
const subscribe = () => () => {};
/** Cell pitch in em. Keep in sync with .cell in the stylesheet. */
const CELL = 1.6;

function useReducedFlag() {
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
  return !!useReducedMotion() && hydrated;
}

const classOf = (char: string) => DIGITS.includes(char) ? DIGITS : LOWER.includes(char) ? LOWER : UPPER.includes(char) ? UPPER : null;

/** Deterministic shuffle so the same change always spins the same letters. */
function seeded(seed: number) {
  let state = seed >>> 0 || 1;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
}

/** The cells a reel passes through, from what is visible now to the target. */
function buildSequence(from: string, to: string, spins: number, rising: boolean, seed: number) {
  if (from === to) return [to];
  const set = classOf(to);
  if (!set) return [from, to];
  if (set === DIGITS && classOf(from) === DIGITS) {
    const a = Number(from), b = Number(to);
    const steps = spins * 10 + (rising ? (b - a + 10) % 10 : (a - b + 10) % 10);
    return Array.from({ length: steps + 1 }, (_, i) => String((a + (rising ? i : -i) + 100) % 10));
  }
  const random = seeded(seed);
  const fillers = Array.from({ length: Math.max(2, spins * 5 + 2) }, () => set.charAt(Math.floor(random() * set.length)));
  return [from, ...fillers, to];
}

interface ReelState { char: string; strip: string[]; from: number; to: number; grow: boolean; time: number }

/**
 * Lays a sequence out as a reel. A rising value stacks it top to bottom and the strip moves up, so new digits arrive from
 * below; a falling value stacks it bottom to top and the strip moves down, so new digits arrive from above. `offset` keeps
 * the sub-cell position of the glyph that was on screen when a change interrupts a spin.
 */
function layReel(sequence: string[], rising: boolean, offset = 0) {
  const last = sequence.length - 1;
  return rising
    ? { strip: sequence, from: offset, to: last }
    : { strip: [...sequence].reverse(), from: last + offset, to: 0 };
}

interface ReelProps {
  char: string;
  order: number;
  entering: boolean;
  rising: boolean;
  duration: number;
  stagger: number;
  spins: number;
  reduced: boolean;
}

function Reel({ char, order, entering, rising, duration, stagger, spins, reduced }: ReelProps) {
  const pos = useMotionValue(0);
  const width = useMotionValue<number | "auto">("auto");
  // A character that joins or leaves the value fades as its slot opens or closes, so it never squeezes through a shrinking window.
  const opacity = useMotionValue(entering && !reduced ? 0 : 1);
  const sizer = useRef<HTMLSpanElement>(null);
  const [isPresent, safeToRemove] = usePresence();
  const [reel, setReel] = useState<ReelState>(() => ({
    char,
    ...layReel(entering && !reduced ? buildSequence("", char, spins, rising, char.charCodeAt(0) + order) : [char], rising),
    grow: entering,
    time: duration + order * stagger,
  }));

  // A new target restarts the reel from the cell that is on screen right now, keeping its sub-cell offset, so nothing jumps.
  if (reel.char !== char) {
    const current = pos.get();
    const index = Math.max(0, Math.min(reel.strip.length - 1, Math.round(current)));
    const visible = reel.strip[index]!;
    setReel({
      char,
      ...(reduced ? layReel([char], true) : layReel(buildSequence(visible, char, spins, rising, char.charCodeAt(0) * 31 + visible.charCodeAt(0) * 7 + order + reel.strip.length), rising, current - index)),
      grow: false,
      time: duration + order * stagger,
    });
  }

  const blur = useTransform(useVelocity(pos), velocity => {
    const amount = Math.min(Math.abs(velocity) * .04, 2);
    return amount < .15 ? "none" : `blur(${amount.toFixed(2)}px)`;
  });
  // Cells are taller than the line, so the neighbours of a landed glyph sit fully outside the window.
  const y = useTransform(pos, value => `translate3d(0, ${(-value * CELL).toFixed(4)}em, 0)`);

  useLayoutEffect(() => {
    const measured = sizer.current?.getBoundingClientRect().width ?? 0;
    if (reduced) {
      pos.jump(reel.to);
      width.jump(measured);
      opacity.jump(1);
      return;
    }
    pos.jump(reel.from);
    const spin = animate(pos, reel.to, { duration: reel.strip.length === 1 ? motionTokens.duration.standard : reel.time, ease: [...LANDING] });
    const fade = reel.grow ? animate(opacity, 1, { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] }) : null;
    if (reel.grow && width.get() === "auto") width.jump(0);
    if (width.get() === "auto") { width.jump(measured); return () => { spin.stop(); fade?.stop(); }; }
    const size = animate(width, measured, motionTokens.spring.morph);
    return () => { spin.stop(); size.stop(); fade?.stop(); };
  }, [reel, pos, width, opacity, reduced]);

  const leaving = useRef(false);
  useLayoutEffect(() => {
    // A quick reversal can bring an exiting digit back with the same character.
    if (isPresent) {
      if (!leaving.current || !sizer.current) return;
      leaving.current = false;
      const target = sizer.current.getBoundingClientRect().width;
      if (reduced) { width.jump(target); opacity.jump(1); return; }
      const back = animate(width, target, motionTokens.spring.morph);
      const show = animate(opacity, 1, { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] });
      return () => { back.stop(); show.stop(); };
    }
    leaving.current = true;
    if (reduced) { safeToRemove(); return; }
    // Exits are quicker than entries: the glyph is gone before its slot has closed far enough to clip it.
    const fade = animate(opacity, 0, { duration: motionTokens.duration.exit, ease: [...motionTokens.ease.standard] });
    const exit = animate(width, 0, { ...motionTokens.spring.smooth, onComplete: safeToRemove });
    return () => { fade.stop(); exit.stop(); };
  }, [isPresent, safeToRemove, width, opacity, reduced]);

  return <motion.span className={styles.slot} style={{ width, opacity }} data-exiting={isPresent ? undefined : ""}>
    <span ref={sizer} className={styles.sizer}>{char === " " ? "\u00a0" : char}</span>
    <span className={styles.window}>
      <motion.span className={styles.strip} style={{ transform: y, filter: blur }}>
        {reel.strip.map((cell, i) => <span key={i} className={styles.cell}>{cell === " " ? "\u00a0" : cell}</span>)}
      </motion.span>
    </span>
  </motion.span>;
}

export function SlotText({ value, format, duration = .9, stagger = .07, spins = 1, align, announce = false, className, style }: SlotTextProps) {
  const reduced = useReducedFlag();
  const text = typeof value === "number" ? (format ? format(value) : value.toLocaleString("en-US")) : value;
  const fromEnd = (align ?? (typeof value === "number" ? "end" : "start")) === "end";
  const chars = Array.from(text);
  // A leading run of symbols (a currency sign, a plus) is keyed from the start and never spins into a digit; the rest is
  // keyed from the aligned end, so separators and suffixes stay on their own reels when the number grows.
  const lead = fromEnd ? chars.findIndex(char => /[\p{L}\p{N}]/u.test(char)) : 0;
  const prefix = lead < 0 ? chars.length : lead;
  const keyOf = (i: number) => i < prefix ? `p${i}` : fromEnd ? `e${chars.length - 1 - i}` : `s${i}`;
  // `changed` turns on with the first new value: reels mounted from then on are entering, including a character that
  // left earlier and comes back, while the reels of the first paint are not.
  const [trend, setTrend] = useState({ value, rising: true, changed: false });
  if (trend.value !== value) {
    setTrend({ value, rising: typeof value === "number" && typeof trend.value === "number" ? value >= trend.value : true, changed: true });
  }

  return <span className={[styles.root, className].filter(Boolean).join(" ")} style={style}>
    <span className={styles.srOnly} aria-live={announce ? "polite" : undefined}>{text}</span>
    <span className={styles.reels} aria-hidden="true">
      <AnimatePresence initial={false}>
        {chars.map((char, i) => <Reel
          key={keyOf(i)}
          char={char}
          order={i}
          entering={trend.changed}
          rising={trend.rising}
          duration={duration}
          stagger={stagger}
          spins={spins}
          reduced={reduced}
        />)}
      </AnimatePresence>
    </span>
  </span>;
}

export default SlotText;
