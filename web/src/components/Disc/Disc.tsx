import { useEffect, useRef, useState } from "react"

import { GifImage } from "@/components/GifImage"
import { ShowArt } from "@/components/ShowArt/ShowArt"
import { useConfig, useValue } from "@/data/changes"
import { pictureOf } from "@/data/catalog"
import { paint } from "@/data/live"
import { useStatus } from "@/data/queries"
import { MOMENTS, showArt } from "@/data/show-art"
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
/** A still of a show: which one, and which of its moments. */
interface Still {
  show: string
  moment: number
}
export type DiscProps = Common &
  (
    | { screen: number; until?: Still; widget?: never; still?: never }
    | { widget: string; screen?: never; still?: never }
    | { still: Still; screen?: never; widget?: never }
  )

/**
 * One round picture that floats: the live one of a screen (0-based), or the
 * still one of a widget or a show. The large disc of a screen travels between
 * pages. `until` stands in for its first frame, instead of its widget.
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
      {what.screen !== undefined ? (
        <Live screen={what.screen} until={what.until} thumb={small} />
      ) : what.still ? (
        <Scene {...what.still} />
      ) : (
        <Picture widget={what.widget} />
      )}
    </span>
  )
}

function Picture({ widget }: { widget: string }) {
  const gifs = useValue<GifCfg[]>("gifs")
  const src = pictureOf(widget, gifs)
  return widget.startsWith("gif:") ? (
    <GifImage src={src} size={240} />
  ) : (
    <img src={src} alt="" width={480} height={480} draggable={false} />
  )
}

let layers = 0

/** A moment of a show, that fades to the next one, and to another show once its picture is there. */
function Scene({ show, moment }: Still) {
  const [shown, setShown] = useState(() => [{ key: ++layers, show }])
  const top = shown[shown.length - 1]
  const ready = () => setShown([top, { key: ++layers, show }])
  return (
    <span>
      {shown.map((layer) => (
        <span key={layer.key} className={styles.scene}>
          {Array.from({ length: MOMENTS }, (_, m) => (
            <span key={m} data-on={m === moment || undefined}>
              <ShowArt id={layer.show} moment={m} />
            </span>
          ))}
        </span>
      ))}
      {top.show !== show && (
        <img key={show} src={showArt(show, moment)} alt="" hidden onLoad={ready} onError={ready} />
      )}
    </span>
  )
}

/** A still picture stands in until the first live frame is there. */
function Live({ screen, until, thumb }: { screen: number; until?: Still; thumb: boolean }) {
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
      {!seen && until && <Scene {...until} />}
      {!seen && !until && now && (
        <img
          src={pictureOf(now.hold?.role ?? now.pinned ?? now.role, gifs)}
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
