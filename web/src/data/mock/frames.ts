// The live frames of the mock: the widget pictures and show scenes at 240 by
// 240, with a dot that runs along the edge so it is clear that they move.

import { STRIP } from "../show-art"
import type { Showing } from "../types"
import { strip } from "./show-art"

const P = {
  text: "#EDEDEF",
  text2: "#8E8E93",
  ok: "#5BD18B",
  warn: "#F2B84B",
  crit: "#F0605D",
  blue: "#6EA8FE",
  violet: "#A48BFA",
  teal: "#5CC8C3",
}

export interface FrameInput {
  screen: number
  /** The still picture of the widget. */
  picture: string
  t: number
  showing: Showing
  show: string
}

const images = new Map<string, HTMLImageElement>()
/** The picture once it is loaded; a missing one stays black. */
function image(src: string): HTMLImageElement | null {
  let img = images.get(src)
  if (!img) {
    img = new Image()
    img.src = src
    images.set(src, img)
  }
  return img.complete && img.naturalWidth > 0 ? img : null
}

export function drawFrame(ctx: OffscreenCanvasRenderingContext2D, f: FrameInput) {
  ctx.fillStyle = "#000"
  ctx.fillRect(0, 0, 240, 240)

  if (f.showing === "identify" || f.showing === "pattern") {
    const colors = [P.crit, P.ok, P.blue, P.warn, P.violet, P.teal]
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = colors[i]
      ctx.fillRect(i * 40, 0, 40, 24)
    }
    ctx.strokeStyle = P.text2
    ctx.lineWidth = 1
    for (let i = 20; i < 240; i += 20) {
      ctx.beginPath()
      ctx.moveTo(i, 24)
      ctx.lineTo(i, 240)
      ctx.moveTo(0, i)
      ctx.lineTo(240, i)
      ctx.stroke()
    }
    ctx.strokeStyle = P.text
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(120, 120, 116, 0, Math.PI * 2)
    ctx.stroke()
    // Arrow pointing up: shows the panel's top.
    ctx.fillStyle = P.warn
    ctx.beginPath()
    ctx.moveTo(120, 34)
    ctx.lineTo(106, 56)
    ctx.lineTo(134, 56)
    ctx.fill()
    ctx.fillStyle = "rgba(0,0,0,.75)"
    ctx.beginPath()
    ctx.arc(120, 128, 48, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = P.text
    ctx.font = "500 72px Inter Variable, sans-serif"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(String(f.screen + 1), 120, 130)
    return
  }

  if (f.showing === "night") {
    ctx.fillStyle = "#08080c"
    ctx.fillRect(0, 0, 240, 240)
    ctx.fillStyle = "#3a3a44"
    ctx.beginPath()
    ctx.arc(120, 120, 34, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = "#08080c"
    ctx.beginPath()
    ctx.arc(134, 110, 30, 0, Math.PI * 2)
    ctx.fill()
    return
  }

  if (f.showing === "show") {
    const scene = image(strip(f.show, false))
    ctx.imageSmoothingEnabled = false
    if (scene) ctx.drawImage(scene, f.screen * STRIP.step, 0, STRIP.screen, STRIP.height, 0, 0, 240, 240)
    ctx.imageSmoothingEnabled = true
    return
  }

  const picture = image(f.picture)
  if (picture) ctx.drawImage(picture, 0, 0, 240, 240)
  const angle = f.t * 0.6 + f.screen
  ctx.fillStyle = P.text
  ctx.beginPath()
  ctx.arc(120 + Math.cos(angle) * 114, 120 + Math.sin(angle) * 114, 2, 0, Math.PI * 2)
  ctx.fill()
}
