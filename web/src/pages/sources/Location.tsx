import { useState } from "react"
import { LocateFixed } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { FormField } from "@/components/arc/form-field/form-field"
import { Anchor, Outside } from "@/components/Field/Field"
import { change, configNow, useValue } from "@/data/changes"
import type { SettingPath } from "@/data/settings"
import { bothIn, locate, mapLink, readSpot, rounded, type Read, type Spot } from "./location"
import field from "@/components/Field/Field.module.css"
import styles from "./Settings.module.css"

const AXES = [
  { key: "lat", path: "location.lat", label: "Latitude", example: "52.0907" },
  { key: "lon", path: "location.lon", label: "Longitude", example: "5.1214" },
] as const satisfies { path: SettingPath; [k: string]: string }[]
type Key = (typeof AXES)[number]["key"]

/** Browsers only share a location with a page that came over https, or from this computer. */
const canLocate = window.isSecureContext && "geolocation" in navigator

/** The place of the rack. It saves itself when both numbers are there. */
export function LocationFields({ onSaved }: { onSaved?: () => void }) {
  const stored = {
    lat: useValue<number | null>("location.lat"),
    lon: useValue<number | null>("location.lon"),
  }
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({})
  const [wrong, setWrong] = useState<Read | null>(null)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const text = (key: Key) => draft[key] ?? (stored[key] === null ? "" : String(stored[key]))
  const spot = stored.lat !== null && stored.lon !== null ? { lat: stored.lat, lon: stored.lon } : null

  const save = (next: Spot) => {
    setWrong(null)
    setRefused(null)
    if (next.lat === stored.lat && next.lon === stored.lon) return setDraft({})
    const sent = { lat: String(next.lat), lon: String(next.lon) }
    setDraft(sent)
    change({ text: "Location set", set: locate(next, configNow().config) }).then(
      () => {
        setDraft((now) => (now === sent ? {} : now))
        onSaved?.()
      },
      () => {}
    )
  }
  const commit = () => {
    if (draft.lat === undefined && draft.lon === undefined) return
    const both = Object.values(draft).map(bothIn).find(Boolean)
    if (both) return save(both)
    if (!text("lat").trim() && !text("lon").trim()) {
      setWrong(spot ? { spot: null, lat: "Fill in the latitude, or disconnect the weather below." } : null)
      return
    }
    const read = readSpot(text("lat"), text("lon"))
    if (read.spot) save(read.spot)
    else setWrong(read)
  }
  const ask = () => {
    setBusy(true)
    setRefused(null)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setBusy(false)
        save(rounded(coords))
      },
      (e) => {
        setBusy(false)
        setRefused(
          e.code === e.PERMISSION_DENIED
            ? "The browser may not share your location. Allow it, or fill in the numbers."
            : "The browser does not know where you are. Fill in the numbers."
        )
      },
      { timeout: 15_000, maximumAge: 600_000 }
    )
  }

  return (
    <div className={styles.location}>
      <div
        className={styles.pair}
        onBlur={(e) => {
          // going to the map in another window is not the end of the typing
          if (!e.currentTarget.contains(e.relatedTarget ?? document.activeElement)) commit()
        }}
      >
        {AXES.map(({ key, path, label, example }) => (
          <Anchor key={key} path={path}>
            <FormField label={label} error={wrong?.[key]}>
              {(control) => (
                <div className={field.shell}>
                  <input
                    {...control}
                    value={text(key)}
                    placeholder={example}
                    inputMode="text"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => {
                      setDraft({ ...draft, [key]: e.target.value })
                      setWrong(null)
                    }}
                    onPaste={(e) => {
                      const both = bothIn(e.clipboardData.getData("text"))
                      if (!both) return
                      e.preventDefault()
                      save(both)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commit()
                      if (e.key === "Escape" && Object.keys(draft).length) {
                        e.stopPropagation()
                        setDraft({})
                        setWrong(null)
                      }
                    }}
                  />
                </div>
              )}
            </FormField>
          </Anchor>
        ))}
      </div>
      <p className={styles.note} role={refused ? "alert" : undefined} data-bad={refused ? "" : undefined}>
        {refused ?? "Find your rack on a map, copy its two numbers, and paste them in one of the fields."}
      </p>
      <div className={styles.actions}>
        {canLocate && (
          <Button size="sm" variant="secondary" loading={busy} onClick={ask}>
            <LocateFixed size={16} strokeWidth={1.75} aria-hidden="true" />
            Use my location
          </Button>
        )}
        <Outside href={mapLink(spot)}>{spot ? "See it on the map" : "Open a map"}</Outside>
      </div>
    </div>
  )
}
