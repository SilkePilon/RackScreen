import type { ReactNode } from "react"

import { Notices } from "@/components/States/States"
import styles from "./Page.module.css"

/** The one container of a page: its width, its gutters, its title and what is wrong right now. */
export function Page({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className={styles.page}>
      <title>{`${title} · RackScreen`}</title>
      <h1 className={styles.title}>{title}</h1>
      <Notices />
      {children}
    </div>
  )
}
