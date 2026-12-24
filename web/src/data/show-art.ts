// Where the pictures of the shows come from: the wide scene across all four
// screens, 378 by 60 pixels. The mock swaps the factory, since pictures never
// pass through its `fetch`.

type Factory = (id: string, moving: boolean) => string

let factory: Factory = (id, moving) =>
  `/api/shows/${encodeURIComponent(id)}/strip.png${moving ? "?anim=1" : ""}`

export const showArt: Factory = (id, moving) => factory(id, moving)

export function setShowArt(f: Factory) {
  factory = f
}

/** The scene in its own pixels: four screens of 60, with 46 of rack between two of them. */
export const STRIP = { width: 378, height: 60, screen: 60, step: 106 }
