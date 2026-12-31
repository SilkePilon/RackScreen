import { ChevronRight } from "lucide-react"
import { Link } from "react-router"

import { AskDialog } from "@/components/Ask"
import { Page } from "@/components/Page/Page"
import { TABS } from "@/pages/advanced/tabs"
import { Access } from "./Access"
import { Appearance } from "./Appearance"
import { Display } from "./Display"
import { NewYear } from "./NewYear"
import { Section } from "./Section"
import { Tailscale } from "./Tailscale"
import { ThisPi } from "./ThisPi"
import { Transitions } from "./Transitions"
import { Updates } from "./Updates"
import styles from "./Settings.module.css"

const PARTS = [
  ["transitions", "Transitions"],
  ["new-year", "New Year"],
  ["access", "Access"],
  ["tailscale", "From anywhere"],
  ["this-pi", "This Pi"],
  ["updates", "Updates"],
  ["appearance", "Appearance"],
  ["advanced", "Advanced"],
]

/** How the screens look and sleep, who gets in, and how the Pi is doing. */
export default function Settings() {
  return (
    <>
      <Page title="Settings">
        <nav className={styles.parts} aria-label="On this page">
          {PARTS.map(([id, name]) => (
            <Link key={id} to={`#${id}`}>
              {name}
            </Link>
          ))}
        </nav>
        <Display />
        <Transitions />
        <NewYear />
        <Access />
        <Tailscale />
        <ThisPi />
        <Updates />
        <Appearance />
        <Section
          id="advanced"
          title="Advanced"
          about="For when the rack is built, or something does not look right."
        >
          <ul className={styles.leads}>
            {TABS.map(({ id, name, about, icon: Icon }) => (
              <li key={id}>
                <Link to={`/settings/advanced/${id}`}>
                  <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                  <b>{name}</b>
                  <small>{about}</small>
                  <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      </Page>
      <AskDialog />
    </>
  )
}
