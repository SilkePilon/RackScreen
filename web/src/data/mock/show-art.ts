// Placeholder show pictures for the mock API: a banded pixel sky, a horizon
// and a blocky subject, as SVG data URLs.

import { setShowArt } from "../show-art"

const SCENES: Record<string, [sky: string, mid: string, glow: string, ground: string]> = {
  freight: ["#2a1c4a", "#d9575b", "#f2a65a", "#2b1d33"],
  "deep-sea": ["#2a90c0", "#0a1a34", "#8affe0", "#060f22"],
  "paper-plane": ["#4aa0e6", "#7cc4f2", "#ffffff", "#5aa848"],
  storm: ["#1c2030", "#3c4458", "#f2c632", "#24262e"],
  day: ["#3a84de", "#e0806a", "#fff6c8", "#5aa040"],
  space: ["#05060f", "#b83e8a", "#e8b878", "#9ad8f0"],
  birds: ["#8a3a7a", "#f8964a", "#ffd27a", "#5a2c5e"],
  fireworks: ["#0a0e2a", "#3a2448", "#ff7ab8", "#050410"],
  alpine: ["#3a5a9a", "#c87a8a", "#ffe0a0", "#24443a"],
  caravan: ["#4a98e0", "#f6daa0", "#9a6434", "#eac080"],
  "desert-night": ["#100c2a", "#3a2650", "#f4ecd4", "#261e3c"],
  boulder: ["#2a2018", "#4a3b30", "#f2c040", "#3e3026"],
  "time-car": ["#10153a", "#1e2152", "#8ae0ff", "#1c1c2a"],
  kaiju: ["#5a2a5e", "#f08a5a", "#4a9060", "#22204a"],
  heist: ["#10142a", "#1a1e3a", "#ff4050", "#1e2238"],
  shark: ["#7cc4f2", "#2a86c0", "#f0c020", "#f0d898"],
  "dino-chase": ["#4a6a72", "#e8b878", "#56683a", "#8a6a44"],
  dragon: ["#3e2462", "#d86a5e", "#c0403a", "#4a3050"],
  pirates: ["#5aa6e4", "#b8e0f4", "#f8f0dc", "#2a66a8"],
  aurora: ["#0c1430", "#1a5a6a", "#5af09a", "#d8e4f8"],
  launch: ["#4a5a9a", "#d89a8a", "#f4f4f4", "#3a4a3a"],
  hyperspace: ["#05040d", "#34164c", "#bfe6ff", "#0a1824"],
  ufo: ["#070a20", "#2a3462", "#b8ffd0", "#142a1e"],
  "moon-landing": ["#020208", "#6a6a7a", "#d8a838", "#7a7a82"],
  mech: ["#46206a", "#e0605a", "#5af0ff", "#1e1430"],
  "black-hole": ["#03020a", "#120814", "#ffd27a", "#03020a"],
  lighthouse: ["#141a2e", "#1e4656", "#fff4c8", "#30364a"],
  balloons: ["#93a8d8", "#f0cdb4", "#d83a3a", "#7ab450"],
  "rooftop-cat": ["#141034", "#231a48", "#e8903a", "#2a2a40"],
  sledding: ["#6c9ee0", "#c8d6ee", "#d83838", "#f4f8ff"],
  "new-year": ["#0a0e2a", "#3a2448", "#ffd860", "#8a96c8"],
  meadow: ["#62acec", "#92c46c", "#f8c020", "#4e983a"],
}

/** From one screen to the next: 60 of screen and 46 of rack. */
export const STEP = 106

/** The wide scene across the four screens, 378 by 60, or `width` pixels of it from `x`. */
export function strip(id: string, x = 0, width = 378): string {
  const [sky, mid, glow, ground] = SCENES[id] ?? ["#111", "#333", "#ccc", "#222"]
  const hills = "h14v-4h12v3h18v-6h16v5h20v-3h14v4h26v1"
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="60" viewBox="${x} 0 ${width} 60" shape-rendering="crispEdges">
<rect width="378" height="60" fill="${sky}"/><rect y="20" width="378" height="22" fill="${mid}"/>
<path d="M0 44${hills.repeat(4)}V60H0z" fill="${ground}"/>
<g fill="${glow}"><path d="M124 26h14v6h-14zM127 23h8v3h-8zM104 28h14v4h-14zM84 28h14v4H84zM230 27h14v5h-14z"/></g>
</svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** Where each moment looks: the first one is in the middle. */
const MOMENTS = [58, 0, 130, 210]
setShowArt((id, frame) => strip(id, MOMENTS[frame], 120))
