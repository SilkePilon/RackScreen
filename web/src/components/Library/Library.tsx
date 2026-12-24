import { lazy, Suspense, useState, type ReactNode } from "react"

import type { Widget } from "@/data/catalog"
import type { Purpose } from "./shelf"

const load = () => import("./LibraryDialog")
const LibraryDialog = lazy(load)

/** Its code comes when it is opened, or a moment before: when what opens it is pointed at. */
export const preloadLibrary = () => void load().catch(() => {})

export interface LibraryProps {
  open: boolean
  onClose: () => void
  /** What the pick does, such as "Show on Screen 1" or "Add to Screen 2". */
  title: string
  /** One line below it, such as how long. */
  description?: string
  /** `now` offers what has something to show at this moment; `loop` also what will have it later. */
  purpose: Purpose
  /** The library closes by itself first. */
  onPick: (widget: Widget) => void
  /** Where the focus goes when the pick took what opened the library away. */
  next?: () => HTMLElement | null
  /** Why nothing can be picked at the moment. The pictures stay to look at. */
  blocked?: string | null
  /** At the bottom, such as a link to the screen. It gets the function that closes the library. */
  footer?: (close: () => void) => ReactNode
}

/**
 * Every widget as its picture, with search and categories: a dialog, and a
 * sheet from the bottom on phones. A widget that cannot be picked is dimmed,
 * says why, and leads to its source. The focus goes back to what opened it.
 */
export function Library(props: LibraryProps) {
  // it stays after the first time, for its way out and for a fast return
  const [used, setUsed] = useState(false)
  if (props.open && !used) setUsed(true)
  if (!used) return null
  return (
    <Suspense>
      <LibraryDialog {...props} />
    </Suspense>
  )
}
