import { useId, useState } from "react"
import { ChevronDown, TriangleAlert } from "lucide-react"

import { useConfig } from "@/data/changes"
import { formatMb, gifBudget, type GifBudget } from "@/data/gif-memory"
import { useGifMemory } from "@/data/queries"
import type { GifMemory } from "@/data/types"
import { count } from "@/data/words"
import styles from "./Shows.module.css"

/** What the GIFs take of the memory of the Pi, and how many more fit. */
export function Memory() {
  const config = useConfig()
  const { data: memory } = useGifMemory()
  const [open, setOpen] = useState(false)
  const id = useId()
  if (!memory) return null
  const budget = gifBudget(memory, config)
  const waiting = budget.loading.reduce((sum, g) => sum + g.mb, 0)
  const over = memory.budget_mb !== null && memory.decoded_mb + waiting > memory.budget_mb
  return (
    <div className={styles.memory}>
      {over && (
        <p className={styles.warning} role="status">
          <TriangleAlert size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>
            With these GIFs the Pi keeps less than {formatMb(memory.reserve_mb)} for everything else. Take one
            off a screen, or pick a shorter one.
          </span>
        </p>
      )}
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {line(memory, budget)}
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <div id={id} hidden={!open}>
        <dl>
          <Row name="On the screens now" value={formatMb(memory.decoded_mb)} />
          {waiting > 0 && <Row name="Still loading, at most" value={formatMb(waiting)} />}
          {budget.leftMb !== null && <Row name="Left for more GIFs" value={formatMb(budget.leftMb)} />}
          <Row name="Kept free for the Pi" value={formatMb(memory.reserve_mb)} />
          <Row
            name="One GIF, at most"
            value={`${formatMb(memory.max_gif_mb)}, ${count(memory.max_frames, "frame")}`}
          />
          {memory.memory.total_mb !== null && (
            <Row name="Memory of the Pi" value={formatMb(memory.memory.total_mb)} />
          )}
        </dl>
        <p>Only a GIF that is on a screen takes memory. Of a longer GIF the Pi leaves frames out, evenly.</p>
      </div>
    </div>
  )
}

function line({ decoded_mb }: GifMemory, { fitsMore, loading }: GifBudget): string {
  const now =
    decoded_mb > 0
      ? `The GIFs on the screens take ${formatMb(decoded_mb)} of memory.`
      : loading.length
        ? "The GIFs on the screens are loading."
        : "No GIF is on a screen, so none takes memory."
  if (fitsMore === null) return `${now} The Pi does not say how much is left.`
  return `${now} ${fitsMore === 0 ? "There is no room for another long one." : `At least ${count(fitsMore, "more fits", "more fit")}.`}`
}

const Row = ({ name, value }: { name: string; value: string }) => (
  <div>
    <dt>{name}</dt>
    <dd>{value}</dd>
  </div>
)
