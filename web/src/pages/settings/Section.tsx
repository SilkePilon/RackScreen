import type { ReactNode } from "react"

import styles from "./Settings.module.css"

/** A part of the page, with its name and what it is about. `id` is where the links at the top end. */
export function Section(props: { id: string; title: string; about?: ReactNode; children: ReactNode }) {
  return (
    <section id={props.id} className={styles.section} aria-labelledby={`${props.id}-title`}>
      <h2 id={`${props.id}-title`}>{props.title}</h2>
      {props.about && <p className={styles.about}>{props.about}</p>}
      {props.children}
    </section>
  )
}
