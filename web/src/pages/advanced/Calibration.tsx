import { useState } from "react"
import { CircleAlert } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { Select } from "@/components/arc/select/select"
import { Disc } from "@/components/Disc/Disc"
import { Anchor, Choice, SwitchRow, TextField, useEditable } from "@/components/Field/Field"
import { inTheWay, showNumbers, testPattern } from "@/data/play"
import { usePower, useStatus } from "@/data/queries"
import type { SettingPath } from "@/data/settings"
import type { ScreenCfg } from "@/data/types"
import { put, useDraft } from "./draft"
import { Header } from "./Header"
import { PIN_NAMES, troubleIn, type Pin, type Trouble } from "./wiring"
import styles from "./Calibration.module.css"
import page from "./Advanced.module.css"

/** A link to a setting of a screen ends at the first one. */
function First({ path, screen, children }: { path: SettingPath; screen: number; children: React.ReactNode }) {
  return screen === 0 ? <Anchor path={path}>{children}</Anchor> : <div>{children}</div>
}

export function Calibration() {
  const { config, values } = useDraft()
  const editable = useEditable()
  const [over, setOver] = useState<number | null>(null)
  const { screens } = config
  const troubles = troubleIn(screens)
  const rewired = Object.keys(values).some((path) => /\.(spi|cs|dc|rst)$/.test(path))
  return (
    <>
      <div className={page.intro}>
        <p>
          The discs show what each screen is sent. Turn on the test pattern, then turn and mirror each screen
          until its arrow points up on the rack.
        </p>
        <Tests />
      </div>
      <fieldset className={page.plain} disabled={!editable}>
        <ul className={styles.screens} style={{ "--screens": screens.length } as React.CSSProperties}>
          {screens.map((s, i) => (
            <li key={i}>
              <div
                className={styles.glass}
                style={{ rotate: `${s.rotate}deg`, scale: s.hflip ? "-1 1" : undefined }}
              >
                <Disc screen={i} label={`Screen ${i + 1}, ${turned(s)}`} />
                <i title="The top of the picture" />
              </div>
              <div className={styles.turn}>
                <h2>Screen {i + 1}</h2>
                <First path="screens.*.rotate" screen={i}>
                  <Choice
                    label="Rotation"
                    options={[0, 90, 180, 270].map((r) => ({ value: String(r), label: `${r}°` }))}
                    value={String(s.rotate)}
                    onChange={(r) => put({ [`screens.${i}.rotate`]: Number(r) })}
                  />
                </First>
                <First path="screens.*.hflip" screen={i}>
                  <SwitchRow
                    label="Mirror"
                    checked={s.hflip}
                    onChange={(on) => put({ [`screens.${i}.hflip`]: on })}
                  />
                </First>
              </div>
            </li>
          ))}
        </ul>
        <section className={page.section} aria-labelledby="wiring">
          <h2 id="wiring">Wiring</h2>
          <p className={page.about}>
            The pins on the board of the Pi, and which screen is on them. Clock and data of a bus are shared
            by the screens on it.
          </p>
          <Header screens={screens} troubles={troubles} over={over} />
          <ul className={styles.wires} style={{ "--screens": screens.length } as React.CSSProperties}>
            {screens.map((s, i) => (
              <li
                key={i}
                data-screen={i}
                onPointerEnter={() => setOver(i)}
                onPointerLeave={() => setOver(null)}
                onFocus={() => setOver(i)}
                onBlur={() => setOver(null)}
              >
                <h3>
                  <i aria-hidden="true" />
                  Screen {i + 1}
                </h3>
                <Wires
                  screen={i}
                  cfg={s}
                  troubles={troubles.filter((t) => t.screen === i)}
                  editable={editable}
                />
              </li>
            ))}
          </ul>
          {rewired && !troubles.length && (
            <p className={page.warning}>
              <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
              <span>
                Move the wires first, with the Pi off. The Pi cannot feel whether a screen is there: with a
                wrong pin it stays dark.
              </span>
            </p>
          )}
        </section>
      </fieldset>
    </>
  )
}

const turned = (s: ScreenCfg) => `turned ${s.rotate} degrees${s.hflip ? " and mirrored" : ""}`

function Tests() {
  const { data: status } = useStatus()
  const { data: power } = usePower()
  const [busy, setBusy] = useState<"numbers" | "pattern" | null>(null)
  const pattern = status?.screens.some((s) => s.showing === "pattern") ?? false
  const why = pattern ? null : inTheWay(status, power?.ups?.on_battery)
  const run = (what: NonNullable<typeof busy>, request: () => Promise<void>) => {
    setBusy(what)
    void request()
      .catch(() => {})
      .finally(() => setBusy(null))
  }
  return (
    <div>
      <div className={page.actions}>
        <Button
          variant={pattern ? "primary" : "secondary"}
          aria-pressed={pattern}
          loading={busy === "pattern"}
          disabled={!status || why !== null}
          onClick={() => run("pattern", () => testPattern(!pattern))}
        >
          {pattern ? "Stop the test pattern" : "Test pattern"}
        </Button>
        <Button
          variant="secondary"
          loading={busy === "numbers"}
          disabled={!status || pattern || why !== null}
          onClick={() => run("numbers", showNumbers)}
        >
          Which screen is which
        </Button>
      </div>
      <p className={page.quiet}>
        {why ??
          (pattern
            ? "It stops by itself after 10 minutes."
            : "The second one puts a number on each screen for 5 seconds.")}
      </p>
    </div>
  )
}

function Wires(props: { screen: number; cfg: ScreenCfg; troubles: Trouble[]; editable: boolean }) {
  const { screen, cfg, troubles, editable } = props
  const set = (pin: Pin) => (v: string | number) => {
    put({ [`screens.${screen}.${pin}`]: Number(v) })
    return Promise.resolve()
  }
  const selects = [0, 1, ...(cfg.spi === 1 ? [2] : [])]
  if (!selects.includes(cfg.cs)) selects.push(cfg.cs)
  const buses = [0, 1, ...(cfg.spi > 1 ? [cfg.spi] : [])]
  const wrong = (pin: Pin) => troubles.find((t) => t.pin === pin)?.text
  const Wrong = ({ pin }: { pin: Pin }) =>
    wrong(pin) ? (
      <p className={styles.wrong} role="alert">
        {wrong(pin)}
      </p>
    ) : null
  return (
    <div className={styles.fields}>
      <First path="screens.*.spi" screen={screen}>
        <Choice
          label={PIN_NAMES.spi}
          options={buses.map((b) => ({ value: String(b), label: `SPI ${b}` }))}
          value={String(cfg.spi)}
          onChange={(v) => void set("spi")(v)}
        />
        {Wrong({ pin: "spi" })}
      </First>
      <First path="screens.*.cs" screen={screen}>
        <Select
          label={PIN_NAMES.cs}
          options={selects.map((cs) => ({ value: String(cs), label: `CE${cs}` }))}
          value={String(cfg.cs)}
          disabled={!editable}
          onValueChange={(v) => void set("cs")(v)}
        />
        {Wrong({ pin: "cs" })}
      </First>
      <div className={styles.pair}>
        {(["dc", "rst"] as const).map((pin) => (
          <First key={pin} path={`screens.*.${pin}`} screen={screen}>
            <TextField
              label={PIN_NAMES[pin]}
              value={String(cfg[pin])}
              unit="GPIO"
              numeric
              bare
              read={readGpio}
              save={set(pin)}
            />
            {Wrong({ pin })}
          </First>
        ))}
      </div>
    </div>
  )
}

const readGpio = (text: string) =>
  /^\d+$/.test(text.trim()) && Number(text) <= 27
    ? { value: Number(text) }
    : { error: "A GPIO goes from 0 to 27." }
