import { Button } from "@/components/arc/button/button"
import { Select } from "@/components/arc/select/select"
import Slider from "@/components/arc/slider/slider"
import { Anchor, SwitchRow, useEditable } from "@/components/Field/Field"
import { change, useConfig } from "@/data/changes"
import { useStatus } from "@/data/queries"
import { SETTINGS } from "@/data/settings"
import { put, useDraft } from "./draft"
import { pacesOf, verdictOf } from "./speed"
import { chunkOn, pictureMs } from "./wiring"
import styles from "./Rendering.module.css"
import page from "./Advanced.module.css"

/** The steps of the Pi 3B+; it takes the next one below for anything else. */
const CLOCKS = [40_000_000, 50_000_000, 66_666_666]
const CHUNKS = [4096, 8192, 16384, 32768, 65536]
const withNow = (known: number[], now: number) =>
  known.includes(now) ? known : [...known, now].sort((a, b) => a - b)
const mhz = (hz: number) => `${Math.round(hz / 1e5) / 10} MHz`
const ms = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`
const kb = (bytes: number) => (bytes % 1024 ? `${bytes} bytes` : `${bytes / 1024} KB`)

export function Rendering() {
  const saved = useConfig()
  const { config } = useDraft()
  const { data: status } = useStatus()
  const editable = useEditable()
  const { fps, spi_chunk } = config.display
  const running = status?.monitor.state === "running"
  const paces = pacesOf(running ? status.stats : [], saved.screens, config.screens, fps)
  const { title, text } = verdictOf(paces, fps)
  const budget = 1000 / fps
  const width = Math.max(budget * 1.15, ...paces.map((p) => Math.max(p.draw, p.send) * 1.08))
  const share = (v: number) => `${(v / width) * 100}%`
  const defaults = {
    "display.fps": SETTINGS["display.fps"].def!,
    "display.spi_chunk": CHUNKS[4],
  }
  const changed = fps !== defaults["display.fps"] || spi_chunk !== defaults["display.spi_chunk"]

  return (
    <fieldset className={page.plain} disabled={!editable}>
      <div className={styles.speed}>
        <div className={page.lead}>
          <h2>{title}</h2>
          <p>{text}</p>
          <Anchor path="display.fps">
            <Slider
              label="Frames a second"
              value={fps}
              min={1}
              max={60}
              step={1}
              disabled={!editable}
              onValueChange={(v) => put({ "display.fps": v })}
            />
          </Anchor>
        </div>
        <figure className={styles.chart} aria-label="How long a picture takes, for each screen">
          <div className={styles.rows}>
            {config.screens.map((_, i) => {
              const pace = paces.find((p) => p.screen === i)
              return (
                <div key={i} className={styles.row} data-late={pace?.late || undefined}>
                  <b>Screen {i + 1}</b>
                  <div>
                    {pace && (
                      <>
                        <i style={{ width: share(pace.draw) }} />
                        <i data-send="" style={{ width: share(pace.send) }} />
                      </>
                    )}
                  </div>
                  <span>{pace ? ms(Math.max(pace.draw, pace.send)) : ""}</span>
                </div>
              )
            })}
            <div className={styles.limit} aria-hidden="true">
              <div>
                <p style={{ left: share(budget) }}>
                  <span>{ms(budget)}</span>
                </p>
              </div>
            </div>
          </div>
          <figcaption>
            <span>
              <i /> Drawing it
            </span>
            <span>
              <i data-send="" /> Sending it to the screen
            </span>
          </figcaption>
        </figure>
      </div>

      <section className={page.section} aria-labelledby="sending">
        <h2 id="sending">Sending</h2>
        <p className={page.about}>
          A faster clock makes the lower bars shorter. When pixels flicker or colors are wrong, the wires
          cannot follow it: take a lower one.
        </p>
        <ul className={styles.clocks} style={{ "--screens": config.screens.length } as React.CSSProperties}>
          {config.screens.map((s, i) => {
            const field = (
              <Select
                label={`Clock of Screen ${i + 1}`}
                options={withNow(CLOCKS, s.hz).map((hz) => ({ value: String(hz), label: mhz(hz) }))}
                value={String(s.hz)}
                disabled={!editable}
                onValueChange={(v) => put({ [`screens.${i}.hz`]: Number(v) })}
              />
            )
            return (
              <li key={i}>
                {i === 0 ? <Anchor path="screens.*.hz">{field}</Anchor> : field}
                <p className={page.quiet}>A whole picture takes {ms(pictureMs(s.hz))}.</p>
              </li>
            )
          })}
        </ul>
        <div className={styles.more}>
          <Anchor path="display.spi_chunk">
            <Select
              label="Block size"
              options={withNow(CHUNKS, spi_chunk).map((c) => ({ value: String(c), label: kb(c) }))}
              value={String(spi_chunk)}
              disabled={!editable}
              onValueChange={(v) => put({ "display.spi_chunk": Number(v) })}
            />
            <p className={page.quiet}>
              How much goes over the wire at once. Larger is faster, but the Pi may allow less than you choose
              {config.screens.some((s) => chunkOn(s.spi, spi_chunk) < spi_chunk) &&
                ", and SPI 1 stops at 16 KB"}
              .
            </p>
          </Anchor>
          <Anchor path="display.one_at_a_time">
            <SwitchRow
              label="Change one screen at a time"
              hint="The next screen goes to its next widget when the one before it is done. This is saved at once."
              checked={config.display.one_at_a_time}
              onChange={(on) =>
                void change({
                  text: on ? "The screens change one at a time" : "The screens change on their own",
                  set: { "display.one_at_a_time": on },
                }).catch(() => {})
              }
            />
          </Anchor>
        </div>
        {changed && (
          <Button variant="secondary" size="sm" disabled={!editable} onClick={() => put(defaults)}>
            Use the default frames and block size
          </Button>
        )}
      </section>
    </fieldset>
  )
}
