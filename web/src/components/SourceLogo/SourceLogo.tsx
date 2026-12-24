import { sourceInfo } from "@/data/catalog"
import type { SourceId } from "@/data/types"

/** Black marks, which would disappear on the dark theme, take the colour of the text. */
const BLACK = ["181717", "000000"]

/** The mark of a source, in its own colour. The name belongs next to it. */
export function SourceLogo({ id, size = 24 }: { id: SourceId; size?: number }) {
  const { logo } = sourceInfo(id)
  if ("icon" in logo) return <logo.icon size={size} strokeWidth={1.75} aria-hidden="true" />
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d={logo.path} fill={BLACK.includes(logo.hex) ? "currentColor" : `#${logo.hex}`} />
    </svg>
  )
}
