import { Disc } from "@/components/Disc/Disc"
import { Page } from "@/components/Page/Page"
import { useStatus } from "@/data/queries"
import styles from "./Screens.module.css"

export default function Screens() {
  const { data: status } = useStatus()
  return (
    <Page title="Screens">
      <ul className={styles.rack}>
        {status?.screens.map((s) => (
          <li key={s.index}>
            <Disc screen={s.index} size={164} label={`Screen ${s.index + 1}`} />
          </li>
        ))}
      </ul>
    </Page>
  )
}
