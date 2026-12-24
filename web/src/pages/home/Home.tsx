import { Disc } from "@/components/Disc/Disc"
import { Page } from "@/components/Page/Page"
import { useWidgets } from "@/data/catalog"
import { useStatus } from "@/data/queries"
import styles from "./Home.module.css"

export default function Home() {
  const { data: status } = useStatus()
  const widgets = useWidgets()
  const nameOf = (role: string) => widgets.find((w) => w.id === role)?.name ?? ""
  return (
    <Page title="Home">
      <ul className={styles.rack}>
        {status?.screens.map((s) => (
          <li key={s.index}>
            <Disc screen={s.index} />
            <p>{nameOf(s.hold?.role ?? s.role)}</p>
          </li>
        ))}
      </ul>
    </Page>
  )
}
