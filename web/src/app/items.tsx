import { CirclePlay, House, Plug, Power, Settings, type LucideProps } from "lucide-react"
import type { ComponentType } from "react"

import type { PageId } from "./pages"

/** The four round screens, as the mark of the Screens page. */
function ScreensIcon({ size = 20, strokeWidth = 1.75, ...rest }: LucideProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      {...rest}
    >
      {[7, 17].flatMap((x) => [7, 17].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r={3.6} />))}
    </svg>
  )
}

export interface Item {
  id: PageId
  name: string
  to: string
  icon: ComponentType<LucideProps>
}

/** The pages in the dock, in their order. */
export const ITEMS: Item[] = [
  { id: "home", name: "Home", to: "/", icon: House },
  { id: "screens", name: "Screens", to: "/screens", icon: ScreensIcon },
  { id: "shows", name: "Shows", to: "/shows", icon: CirclePlay },
  { id: "sources", name: "Sources", to: "/sources", icon: Plug },
  { id: "power", name: "Power", to: "/power", icon: Power },
  { id: "settings", name: "Settings", to: "/settings", icon: Settings },
]
