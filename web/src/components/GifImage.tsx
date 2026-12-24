import { useEffect, useRef } from "react"

import { useMedia } from "@/app/media"

interface Props {
  src: string
  /** Pixels across. */
  size: number
  /** On the canvas that stands in for the picture. */
  stillClass?: string
  lazy?: boolean
  onError?: () => void
}

/** A GIF that moves; only its first frame for people who do not want that. */
export function GifImage({ src, size, stillClass, lazy, onError }: Props) {
  const still = useMedia("(prefers-reduced-motion: reduce)")
  const canvas = useRef<HTMLCanvasElement>(null)
  const failed = useRef(onError)
  useEffect(() => {
    failed.current = onError
  })
  useEffect(() => {
    if (!still) return
    let there = true
    const img = new Image()
    img.referrerPolicy = "no-referrer"
    img.onload = () => {
      const ctx = there ? canvas.current?.getContext("2d") : null
      if (!ctx) return
      const side = Math.min(img.naturalWidth, img.naturalHeight)
      const [x, y] = [(img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2]
      ctx.clearRect(0, 0, 2 * size, 2 * size)
      ctx.drawImage(img, x, y, side, side, 0, 0, 2 * size, 2 * size)
    }
    img.onerror = () => there && failed.current?.()
    img.src = src
    return () => {
      there = false
    }
  }, [still, src, size])
  return still ? (
    <canvas ref={canvas} className={stillClass} width={2 * size} height={2 * size} data-seen="" />
  ) : (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      loading={lazy ? "lazy" : undefined}
      referrerPolicy="no-referrer"
      draggable={false}
      onError={onError}
    />
  )
}
