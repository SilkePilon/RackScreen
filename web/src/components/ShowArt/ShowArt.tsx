import { CARD, showArt } from "@/data/show-art"
import styles from "./ShowArt.module.css"

/** The pixel picture of a show. It scales freely and its pixels stay sharp. */
export function ShowArt({ id, className }: { id: string; className?: string }) {
  return (
    <img
      className={className ? `${styles.art} ${className}` : styles.art}
      src={showArt(id)}
      alt=""
      width={CARD.width}
      height={CARD.height}
      loading="lazy"
      draggable={false}
    />
  )
}
