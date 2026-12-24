import styles from "./Coded.module.css"

/** A message of the Pi, with what it puts between backticks as code. */
export function Coded({ text }: { text: string }) {
  return text.split("`").map((part, i) =>
    i % 2 ? (
      <code key={i} className={styles.code}>
        {part}
      </code>
    ) : (
      part
    )
  )
}
