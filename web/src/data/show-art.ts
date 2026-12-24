// Where the pictures of the shows come from: stills of four moments of each,
// 120 by 60 pixels. The mock swaps the factory, since pictures never pass
// through its `fetch`.

type Factory = (id: string, frame: number) => string

let factory: Factory = (id, frame) =>
  `/api/shows/${encodeURIComponent(id)}/card.png${frame ? `?frame=${frame}` : ""}`

/** Moments per show. */
export const MOMENTS = 4

/** The best moment of a show, or another one by its number. */
export const showArt = (id: string, moment = 0): string => factory(id, moment)

export function setShowArt(f: Factory) {
  factory = f
}

/** The picture in its own pixels. */
export const CARD = { width: 120, height: 60 }
