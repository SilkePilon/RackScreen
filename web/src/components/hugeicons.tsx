// Stands in for the two @hugeicons packages (see the alias in vite.config.ts
// and tsconfig.app.json): Arc's items import a handful of icons from them,
// and the rest of this app uses Lucide. An installed item that needs another
// icon fails the type check until it is named here.
import { createElement, type SVGProps } from "react"
import type { LucideIcon } from "lucide-react"

export {
  Plus as Add01Icon,
  TriangleAlert as Alert02Icon,
  CircleAlert as AlertCircleIcon,
  ChevronDown as ArrowDown01Icon,
  ChevronLeft as ArrowLeft01Icon,
  ChevronRight as ArrowRight01Icon,
  ArrowRight as ArrowRight02Icon,
  ChevronUp as ArrowUp01Icon,
  X as Cancel01Icon,
  CircleX as CancelCircleIcon,
  Command as CommandIcon,
  Copy as Copy01Icon,
  Trash2 as Delete02Icon,
  GripVertical as DragDropVerticalIcon,
  Eraser as Eraser01Icon,
  Folder as Folder01Icon,
  Info as InformationCircleIcon,
  LoaderCircle as Loading03Icon,
  Minus as MinusSignIcon,
  Ellipsis as MoreHorizontalIcon,
  Pause as PauseIcon,
  Pencil as PencilEdit02Icon,
  Play as PlayIcon,
  Search as Search01Icon,
  Check as Tick02Icon,
} from "lucide-react"

type Shapes = readonly (readonly [string, Readonly<Record<string, string | number>>])[]
export type IconSvgElement = LucideIcon | Shapes

interface Props extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  icon: IconSvgElement
  size?: number
}

const isShapes = (icon: IconSvgElement): icon is Shapes => Array.isArray(icon)

export function HugeiconsIcon({ icon, size = 24, strokeWidth = 1.75, ...rest }: Props) {
  if (!isShapes(icon)) return createElement(icon, { size, strokeWidth, ...rest })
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
      {icon.map(([tag, { key, ...attrs }]) => createElement(tag, { key, ...attrs }))}
    </svg>
  )
}
