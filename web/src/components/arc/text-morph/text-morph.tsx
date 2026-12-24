"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import { motionTokensV2 as motionTokens } from "../lib/motion-tokens";
import styles from "./text-morph.module.css";

/**
 * Morphs one short label into the next in place. Letters both strings share glide to their new positions, new letters sharpen in and removed ones soften away,
 * and the width follows on a spring so the surrounding layout glides instead of jumping. Use it for status words that change a few letters at a time,
 * such as Publish, Publishing, and Published, or Follow and Following. It stays on one line, and assistive technology reads the plain text.
 */
export interface TextMorphProps { children: string; as?: "span" | "div" | "p" | "strong" | "h1" | "h2" | "h3"; className?: string; id?: string }

/** Letters match by character and occurrence, so the second "i" in one string pairs with the second "i" in the next. */
function toGlyphs(text: string) {
  const seen = new Map<string, number>();
  return Array.from(text).map(char => { const count = seen.get(char) ?? 0; seen.set(char, count + 1); return { char, key: `${char}-${count}` }; });
}
const measure = (element: HTMLElement) => parseFloat(getComputedStyle(element).width);

/** One spring for the width and the gliding letters, so the edge and the last letter always move together. */
const glide = motionTokens.spring.morph;
const enterEase = [...motionTokens.ease.enter] as [number, number, number, number];
const exitEase = [...motionTokens.ease.standard] as [number, number, number, number];

export function TextMorph({ children, as = "span", className, id }: TextMorphProps) {
  const Tag = as;
  const reduced = useReducedMotion();
  const track = useRef<HTMLSpanElement>(null);
  const width = useMotionValue<number | "auto">("auto");
  const glyphs = useMemo(() => toGlyphs(children), [children]);
  // The previous label tells which letters are new, so only those stagger, in reading order.
  const [labels, setLabels] = useState({ current: children, previous: children });
  if (labels.current !== children) setLabels({ current: children, previous: labels.current });
  const orders = useMemo(() => {
    const kept = new Set(toGlyphs(labels.previous).map(glyph => glyph.key));
    const fresh = glyphs.map(glyph => !kept.has(glyph.key));
    return fresh.map((isNew, index) => isNew ? fresh.slice(0, index).filter(Boolean).length : 0);
  }, [glyphs, labels.previous]);

  // Keep one numeric width through rapid updates. Intrinsic font changes are not label swaps, so they jump.
  useLayoutEffect(() => {
    const node = track.current;
    if (!node) return;
    let target = measure(node);
    const current = width.get();
    if (current === "auto" || reduced) width.jump(target);
    else animate(width, target, glide);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const next = measure(node);
      if (Math.abs(next - target) < .01) return;
      target = next;
      width.jump(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [children, reduced, width]);

  return <Tag id={id} className={className}>
    <span className={styles.srOnly}>{children}</span>
    <motion.span style={{ width }} className={styles.frame} aria-hidden="true"><span ref={track} className={styles.track}>
      <AnimatePresence mode="popLayout" initial={false}>
        {glyphs.map(({ char, key }, index) => {
          const order = orders[index] ?? 0;
          return <motion.span key={key} layout={reduced ? false : "position"} className={styles.glyph}
            initial={reduced ? false : { opacity: 0, y: "0.08em", filter: "blur(3px)" }}
            animate={{ opacity: 1, y: "0em", filter: "blur(0px)" }}
            exit={reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: "-0.06em", filter: "blur(3px)", transition: { duration: motionTokens.duration.exit, ease: exitEase } }}
            transition={reduced ? { duration: 0 } : { layout: glide, default: { duration: motionTokens.duration.standard, ease: enterEase, delay: .03 + Math.min(order, 8) * .014 } }}>
            {char === " " ? "\u00a0" : char}
          </motion.span>;
        })}
      </AnimatePresence>
    </span></motion.span>
  </Tag>;
}

export default TextMorph;
