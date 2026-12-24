import { useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { useLocation } from "react-router"

import { Button } from "@/components/arc/button/button"
import { Anchor, SwitchRow, useEditable } from "@/components/Field/Field"
import { placeOf } from "@/data/catalog"
import { useConfig } from "@/data/changes"
import { getAt, same } from "@/data/path"
import { SETTINGS, type SettingPath } from "@/data/settings"
import { NamesField, PlainField, TimeField } from "./fields"
import { quietly, useLive, useSave } from "./live"
import { readIp, readName, within } from "./read"
import styles from "./Power.module.css"

const INSIDE: SettingPath[] = [
  "power.takeover_delay_secs",
  "power.app_stop_timeout_secs",
  "power.volume_detach_timeout_secs",
  "power.final_wait_secs",
  "power.ups_offdelay_secs",
  "power.restore.auto",
  "power.restore.timeout_secs",
  "power.keep_namespaces",
  "power.order.first",
  "power.order.last",
  "power.exclude",
  "power.nut.host",
  "power.nut.port",
  "power.nut.ups",
  "power.lan_address",
  "power.tailnet_address",
]
/** Not the mode, and nothing that is only true for this rack. */
const RESET = (Object.keys(SETTINGS) as SettingPath[]).filter(
  (path) =>
    path.startsWith("power.") &&
    !["power.mode", "power.extra_hosts", "power.lan_address", "power.tailnet_address"].includes(path) &&
    SETTINGS[path].def !== undefined
)

/** The settings that most people never touch. A link to one of them opens it. */
export function More() {
  const { hash, key } = useLocation()
  const [pick, setPick] = useState<{ key: string; open: boolean } | null>(null)
  const linked = INSIDE.some((path) => `#${placeOf(path)?.anchor}` === hash)
  const open = pick?.key === key ? pick.open : linked
  return (
    <section className={styles.section} aria-label="More settings">
      <button
        type="button"
        className={styles.more}
        aria-expanded={open}
        onClick={() => setPick({ key, open: !open })}
      >
        More
        <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && <Inside />}
    </section>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={styles.group}>
      <h3>{title}</h3>
      <div>{children}</div>
    </div>
  )
}

function Inside() {
  const config = useConfig()
  const { cfg, status } = useLive()
  const save = useSave()
  const editable = useEditable()
  const other = Object.fromEntries(
    RESET.filter((path) => !same(getAt(config, path), SETTINGS[path].def)).map((path) => [
      path,
      SETTINGS[path].def,
    ])
  )
  return (
    <fieldset className={styles.inside} disabled={!editable}>
      <Group title="How long each step may take">
        <TimeField
          path="power.takeover_delay_secs"
          min={0}
          max={60}
          said={(t) => `The screens show an outage after ${t}`}
        />
        <TimeField
          path="power.app_stop_timeout_secs"
          min={30}
          max={1800}
          said={(t) => `Waits at most ${t} for the apps`}
        />
        <TimeField
          path="power.volume_detach_timeout_secs"
          min={30}
          max={1800}
          said={(t) => `Waits at most ${t} for the volumes`}
        />
        <TimeField
          path="power.final_wait_secs"
          min={30}
          max={900}
          said={(t) => `Waits at most ${t} for the machines`}
        />
        <TimeField
          path="power.ups_offdelay_secs"
          min={10}
          max={600}
          said={(t) => `The UPS switches off after ${t}`}
        />
      </Group>
      <Group title="When the power is back">
        <Anchor path="power.restore.auto">
          <SwitchRow
            label={SETTINGS["power.restore.auto"].title}
            hint={SETTINGS["power.restore.auto"].description}
            checked={cfg.restore.auto}
            onChange={(on) =>
              quietly(
                save({
                  text: on ? "The apps come back by themselves" : "The apps wait for you after an outage",
                  set: { "power.restore.auto": on },
                })
              )
            }
          />
        </Anchor>
        <TimeField
          path="power.restore.timeout_secs"
          min={60}
          max={3600}
          said={(t) => `The apps come back after ${t} at the latest`}
        />
      </Group>
      <Group title="Which apps stop">
        <NamesField path="power.keep_namespaces" namespaces />
        <NamesField path="power.exclude" />
        <NamesField path="power.order.first" />
        <NamesField path="power.order.last" />
        <Order plan={status?.plan ?? null} />
      </Group>
      <Group title="NUT">
        <PlainField path="power.nut.host" read={(t) => readName(t, "the address of the NUT server")} />
        <PlainField path="power.nut.port" numeric read={(t) => within(t, 1, 65535)} />
        <PlainField path="power.nut.ups" read={(t) => readName(t, "the name of the UPS")} />
        <PlainField
          path="power.lan_address"
          optional
          placeholder="192.168.1.20"
          read={(t) => readIp(t, true)}
        />
        <PlainField
          path="power.tailnet_address"
          optional
          placeholder="100.64.0.1"
          read={(t) => readIp(t, true)}
        />
      </Group>
      {Object.keys(other).length > 0 && (
        <div className={styles.reset}>
          <Button
            variant="secondary"
            onClick={() => quietly(save({ text: "Power has its default settings", set: other }))}
          >
            Use the default settings
          </Button>
          <p className={styles.quiet}>
            For the triggers, low battery and everything under More. The mode, your machines and the addresses
            of this Pi stay.
          </p>
        </div>
      )}
    </fieldset>
  )
}

/** What the rules above come to, as the Pi would do it now. */
function Order({ plan }: { plan: [string[], string[], string[]] | null }) {
  return (
    <div className={styles.order}>
      <h4>What stops now, in this order</h4>
      {plan ? (
        <ol>
          {["First", "Then", "Last"].map((name, i) => (
            <li key={name}>
              <b>{name}</b>
              {plan[i].length ? (
                <ul>
                  {plan[i].map((app) => (
                    <li key={app}>{app}</li>
                  ))}
                </ul>
              ) : (
                <span>Nothing</span>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.quiet}>Shows here when RackScreen has access to the cluster, under Setup.</p>
      )}
    </div>
  )
}
