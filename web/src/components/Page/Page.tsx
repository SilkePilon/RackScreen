import type { ReactNode } from "react"

import styles from "./Page.module.css"

/** The one container of a page: its width, its gutters and its title. */
export function Page({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={styles.page}>
      <title>{`${title} · RackScreen`}</title>
      <h1 className={styles.title}>{title}</h1>
      {children}
    </div>
  )
}
