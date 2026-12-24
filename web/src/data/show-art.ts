// Where the pictures of the shows come from: the best moment of each, 120 by 60
// pixels. The mock swaps the factory, since pictures never pass through its
// `fetch`.

type Factory = (id: string) => string

let factory: Factory = (id) => `/api/shows/${encodeURIComponent(id)}/card.png`

export const showArt: Factory = (id) => factory(id)

export function setShowArt(f: Factory) {
  factory = f
}

/** The picture in its own pixels. */
export const CARD = { width: 120, height: 60 }
