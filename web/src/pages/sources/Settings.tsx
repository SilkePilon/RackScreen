import { useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { useLocation, useNavigate } from "react-router"

import { Button } from "@/components/arc/button/button"
import { Anchor, useEditable, WithoutAnchor } from "@/components/Field/Field"
import { placeOf, sourceInfo, SWITCHES, type FieldInfo } from "@/data/catalog"
import { change, configNow, useConfig } from "@/data/changes"
import { getAt } from "@/data/path"
import { useBambu, useSpotify } from "@/data/queries"
import type { SettingPath } from "@/data/settings"
import type { BambuCfg, BambuMode, Config, SourceStatus } from "@/data/types"
import { BambuSettings } from "./Bambu"
import { missing, neededBy } from "./check"
import { canDisconnect, toDefaults } from "./disconnect"
import { Disconnect } from "./DisconnectDialog"
import { Entities } from "./Entities"
import { Field } from "./Field"
import { LocationFields } from "./Location"
import { newClientId, SpotifySettings } from "./Spotify"
import styles from "./Settings.module.css"

const LOCATION: SettingPath[] = ["location.lat", "location.lon"]
const ARR = ["media.radarr.api_key", "media.sonarr.api_key", "media.lidarr.api_key"] as const
export const ISS = sourceInfo("weather").fields.find((f) => f.path === "iss.enabled")!

const focusOn = (path: SettingPath) =>
  document.getElementById(placeOf(path)!.anchor)?.querySelector<HTMLElement>("input, button")?.focus()

interface Props {
  source: SourceStatus
  /** A setting that is with the problem above already. */
  omit?: SettingPath | null
  /** The login is with the problem above already. */
  bare?: boolean
  /** Something was changed that may make the source work. */
  onTry: () => void
}

/** Every setting of a source, and the way in and out. Each field saves itself. */
export function Settings({ source, omit = null, bare = false, onTry }: Props) {
  const { id, state } = source
  const info = sourceInfo(id)
  const config = useConfig()
  const editable = useEditable()
  const { data: account } = useBambu(id === "bambu")
  const { data: spotify } = useSpotify(id === "spotify")
  const [view, setView] = useBambuView(config.bambu)
  const [asked, setAsked] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const own = SWITCHES[id]
  const isOn = own ? getAt(config, own) === true : state !== "off"
  /** The printer is on, but not in the way that is open. */
  const other = id === "bambu" && isOn && view !== config.bambu.mode
  const connects = own ? !isOn || other : id === "downloads" && !isOn
  // a login has its own button, and connects by itself
  const byLogin =
    (id === "bambu" && view === "cloud" && !account?.logged_in && (!isOn || other)) ||
    (id === "spotify" && !isOn && !spotify?.logged_in)

  const connect = () => {
    const { config: now, secrets } = configNow()
    const wrong = [...document.querySelectorAll<HTMLInputElement>(`#source-${id} [aria-invalid="true"]`)]
    const typo = wrong.find((el) => el.value)
    if (typo) return typo.focus()
    if (!own) {
      if (ARR.some((path) => secrets[path])) {
        setError(null)
        void change({ text: "Downloads connected", set: { "media.enabled": true } }).then(onTry, () => {})
      } else {
        setError("Paste the key of at least one of them.")
        focusOn(ARR[0])
      }
      return
    }
    const as: Config = id === "bambu" ? { ...now, bambu: { ...now.bambu, mode: view } } : now
    const [first] = missing(neededBy(id, as), as, secrets)
    setAsked(first !== undefined)
    if (first) return focusOn(first)
    void change({
      text: `${info.name} connected`,
      set: { [own]: true, ...(id === "bambu" && { "bambu.mode": view }) },
    }).then(onTry, () => {})
  }

  if (info.fields.length === 0) return <Nothing id={id} />

  const needed = neededBy(id, config)
  const drawn = (path: SettingPath) =>
    path === omit ||
    path === "homeassistant.entities" ||
    LOCATION.includes(path) ||
    id === "spotify" ||
    id === "bambu" ||
    (path === "media.enabled" && !isOn)
  const plain = info.fields.filter((f) => !drawn(f.path))
  const finer = plain.filter((f) => f.more)
  const field = (f: FieldInfo) => (
    <Field
      key={f.path}
      field={f}
      asked={asked}
      needed={isOn && needed.includes(f.path)}
      onSaved={state === "attention" ? onTry : undefined}
    />
  )
  const defaults = toDefaults(id, config)
  const reset = Object.keys(defaults).length > 0 && (
    <Button
      size="sm"
      variant="ghost"
      className={styles.reset}
      onClick={() => void change({ text: `${info.name} has its default settings`, set: defaults })}
    >
      Use the default settings
    </Button>
  )
  return (
    <div
      className={styles.settings}
      role="group"
      aria-label={`${info.name} settings`}
      onKeyDown={(e) => {
        const from = e.target as HTMLElement
        if (e.key !== "Enter" || !connects || byLogin) return
        // what is added or logged in to has a button of its own
        if (from.tagName !== "INPUT" || from.closest("form, [data-list]")) return
        // after the field has read what was typed
        setTimeout(connect)
      }}
    >
      <fieldset disabled={!editable}>
        {id === "weather" && omit !== "location.lat" && <LocationFields onSaved={onTry} />}
        {id === "sen" && !isOn && <SenNeeds onTry={onTry} />}
        {id === "spotify" &&
          (bare ? (
            <Field field={info.fields[0]} needed onSaved={() => (newClientId(), onTry())} />
          ) : (
            <Anchor path={byLogin ? "spotify.enabled" : []}>
              <SpotifySettings asked={asked} omit={omit} onTry={onTry} />
            </Anchor>
          ))}
        {id === "bambu" && (
          <BambuSettings view={view} onView={setView} asked={asked} omit={omit} bare={bare} onTry={onTry} />
        )}
        {plain.filter((f) => !f.more).map(field)}
        {id === "homeassistant" &&
          (omit === "homeassistant.entities" ? (
            <Entities />
          ) : (
            <Anchor path="homeassistant.entities">
              <Entities />
            </Anchor>
          ))}
        {finer.length > 0 ? (
          <More anchors={finer.map((f) => placeOf(f.path)!.anchor)}>
            {finer.map(field)}
            {reset}
          </More>
        ) : (
          reset
        )}
        {!byLogin && (connects || (isOn && canDisconnect(id))) && (
          <Anchor path={own ?? (connects ? "media.enabled" : [])}>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            {connects ? (
              <Button onClick={connect}>
                {!other
                  ? "Connect"
                  : view === "cloud"
                    ? "Switch to Bambu Cloud"
                    : "Switch to the local network"}
              </Button>
            ) : (
              <Disconnect source={source} />
            )}
          </Anchor>
        )}
      </fieldset>
    </div>
  )
}

/** Sen has no settings to connect with: it needs to know where the rack is, and the ISS. */
export function SenNeeds({ onTry }: { onTry: () => void }) {
  const { location } = useConfig()
  return (
    <WithoutAnchor paths={[...LOCATION, "iss.enabled"]}>
      {location.lat === null ? <LocationFields onSaved={onTry} /> : <Field field={ISS} onSaved={onTry} />}
    </WithoutAnchor>
  )
}

function Nothing({ id }: { id: SourceStatus["id"] }) {
  const navigate = useNavigate()
  if (id !== "ups")
    return <p className={styles.nothing}>Nothing to set. It works as soon as a screen shows it.</p>
  return (
    <div className={styles.nothing}>
      <p>RackScreen reads the UPS through NUT. Its address and the shutdown are on the page Power.</p>
      <Button variant="secondary" onClick={() => void navigate("/power")}>
        Open Power
      </Button>
    </div>
  )
}

/** Which way to the printer is open: the one in use, unless a link or a person asks for the other. */
function useBambuView(cfg: BambuCfg): [BambuMode, (view: BambuMode) => void] {
  const { hash, key } = useLocation()
  const [pick, setPick] = useState<{ key: string; view: BambuMode } | null>(null)
  const linked = { "#bambu-host": "lan", "#bambu-access-code": "lan", "#bambu-region": "cloud" }[hash]
  const usual = cfg.enabled || cfg.host ? cfg.mode : "cloud"
  const view = pick?.key === key ? pick.view : ((linked as BambuMode | undefined) ?? usual)
  return [view, (next) => setPick({ key, view: next })]
}

/** The settings that most people never touch. A link to one of them opens it. */
function More({ anchors, children }: { anchors: string[]; children: ReactNode }) {
  const { hash, key } = useLocation()
  const [pick, setPick] = useState<{ key: string; open: boolean } | null>(null)
  const open = pick?.key === key ? pick.open : anchors.includes(hash.slice(1))
  return (
    <div className={styles.more}>
      <button type="button" aria-expanded={open} onClick={() => setPick({ key, open: !open })}>
        More
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && <div>{children}</div>}
    </div>
  )
}
