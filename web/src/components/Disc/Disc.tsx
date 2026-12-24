import { useEffect, useRef, useState } from "react"

import { useConfig, useValue } from "@/data/changes"
import { pictureOf } from "@/data/catalog"
import { paint } from "@/data/live"
import { useStatus } from "@/data/queries"
import type { GifCfg } from "@/data/types"
import { useGlide } from "./glide"
import styles from "./Disc.module.css"

/** Below this the disc is a thumbnail: a smaller shadow, and fewer live frames. */
const SMALL_PX = 120

interface Common {
  /** A length in pixels, or any CSS width. Without it the disc fills its column. */
  size?: number | string
  /** What it shows, for people who cannot see it. Leave out when text next to it says so. */
  label?: string
  className?: string
}
export type DiscProps = Common & ({ screen: number; widget?: never } | { widget: string; screen?: never })

/**
 * One round picture that floats: the live one of a screen (0-based), or the
 * still one of a widget. The large disc of a screen travels between pages.
 */
export function Disc({ size = "100%", label, className, ...what }: DiscProps) {
  const small = typeof size === "number" && size < SMALL_PX
  const ref = useRef<HTMLSpanElement>(null)
  useGlide(ref, small ? undefined : what.screen)
  return (
    <span
      ref={ref}
      className={className ? `${styles.disc} ${className}` : styles.disc}
      style={{ width: size }}
      data-small={small || undefined}
      data-screen={what.screen}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {what.screen === undefined ? (
        <Still widget={what.widget} />
      ) : (
        <Live screen={what.screen} thumb={small} />
      )}
    </span>
  )
}

function Still({ widget }: { widget: string }) {
  const gifs = useValue<GifCfg[]>("gifs")
  return <img src={pictureOf(widget, gifs)} alt="" width={480} height={480} draggable={false} />
}

/** The still picture of the widget stands in until the first live frame is there. */
function Live({ screen, thumb }: { screen: number; thumb: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [seen, setSeen] = useState(false)
  const { data: status } = useStatus()
  const { gifs } = useConfig()
  const now = status?.screens[screen]
  const off = status?.monitor.state === "stopped" || status?.monitor.state === "error"
  useEffect(
    () =>
      canvas.current ? paint(canvas.current, screen, { thumb, onFrame: () => setSeen(true) }) : undefined,
    [screen, thumb]
  )
  return (
    <>
      {!seen && now && (
        <img
          src={pictureOf(now.hold?.role ?? now.role, gifs)}
          alt=""
          data-off={off || undefined}
          draggable={false}
        />
      )}
      <canvas
        ref={canvas}
        width={240}
        height={240}
        data-seen={seen || undefined}
        data-off={off || undefined}
      />
    </>
  )
}
