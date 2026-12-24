import { useState } from "react"
import { CircleCheck, CircleDashed, CircleOff, Plus } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { Anchor, refused, useEditable } from "@/components/Field/Field"
import { FormField } from "@/components/arc/form-field/form-field"
import { useConfig } from "@/data/changes"
import { SETTINGS } from "@/data/settings"
import type { PowerHost } from "@/data/types"
import { Connect } from "./Connect"
import { quietly, useLive, useSave } from "./live"
import { readIp, readName } from "./read"
import { machineOf, type Machine } from "./say"
import styles from "./Power.module.css"

const MARKS: Record<Machine, typeof CircleCheck> = {
  on: CircleCheck,
  off: CircleOff,
  unknown: CircleDashed,
  alone: CircleDashed,
}

/** Every machine that hangs on the UPS, and whether it hears the signal to power off. */
export function Machines() {
  const { status, course, seen, stale } = useLive()
  const extra = useConfig().power.extra_hosts
  const save = useSave()
  const editable = useEditable()
  const [form, setForm] = useState<number | "new" | null>(null)
  const [connect, setConnect] = useState<PowerHost | null>(null)
  const nodes = status?.hosts.filter((h) => h.node) ?? []
  const alone = status?.hosts.filter((h) => !h.connected).length ?? 0
  const known = status !== null && status.nut_ok

  const leaving = course.phase === "signal" && course.kind === "real"

  const store = (list: typeof extra, text: string) => save({ text, set: { "power.extra_hosts": list } })
  const state = (host: PowerHost | undefined, name: string) => {
    if (!host) return null
    const [machine, text] = machineOf(host.connected, seen.includes(name), course, known && !stale)
    const Mark = MARKS[machine]
    return (
      <span className={styles.state} data-state={machine}>
        <Mark size={16} strokeWidth={2} aria-hidden="true" />
        {text}
        {machine === "alone" && course.phase !== "signal" && (
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Connect ${name}`}
            onClick={() => setConnect(host)}
          >
            Connect
          </Button>
        )}
      </span>
    )
  }
  return (
    <section className={styles.section} aria-labelledby="power-machines">
      <h2 id="power-machines">Machines on the UPS</h2>
      <p className={styles.about}>
        {leaving
          ? "They have the signal, and power off one after the other."
          : !known || alone === 0
            ? "Each of them listens to NUT on this Pi, and powers itself off when it gets the signal."
            : alone === 1
              ? "1 machine does not listen to NUT on this Pi. It loses its power while it runs when the UPS switches off."
              : `${alone} machines do not listen to NUT on this Pi. They lose their power while they run when the UPS switches off.`}
      </p>
      <ul className={`${styles.rows} ${styles.machines}`}>
        {nodes.map((h) => (
          <li key={h.ip || h.name}>
            <span className={styles.name}>
              <b>{h.name}</b>
              <small>{h.ip}, in the cluster</small>
            </span>
            {state(h, h.name)}
          </li>
        ))}
        {extra.map((h, i) =>
          form === i ? (
            <li key={i}>
              <MachineForm
                start={h}
                taken={[...nodes, ...extra.filter((_, n) => n !== i)].map((m) => m.name)}
                onSave={(next) => store(extra.with(i, next), `${next.name} changed`)}
                onClose={() => setForm(null)}
              />
            </li>
          ) : (
            <li key={i}>
              <span className={styles.name}>
                <b>{h.name}</b>
                <small>{h.ip}</small>
              </span>
              {state(
                status?.hosts.find((m) => !m.node && m.name === h.name),
                h.name
              )}
              <span className={styles.edit}>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!editable}
                  aria-label={`Change ${h.name}`}
                  onClick={() => setForm(i)}
                >
                  Change
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!editable}
                  aria-label={`Remove ${h.name}`}
                  onClick={() =>
                    quietly(
                      store(
                        extra.filter((_, n) => n !== i),
                        `${h.name} removed`
                      )
                    )
                  }
                >
                  Remove
                </Button>
              </span>
            </li>
          )
        )}
        {status && nodes.length === 0 && (
          <li className={styles.quiet}>
            The machines of the cluster show here when RackScreen has access to the cluster, under Setup.
          </li>
        )}
      </ul>
      <Anchor path="power.extra_hosts">
        {form === "new" ? (
          <MachineForm
            taken={[...nodes, ...extra].map((m) => m.name)}
            onSave={(next) => store([...extra, next], `${next.name} added`)}
            onClose={() => setForm(null)}
          />
        ) : (
          <Button variant="secondary" disabled={!editable} onClick={() => setForm("new")}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Add a machine
          </Button>
        )}
        {form !== "new" && <p className={styles.quiet}>{SETTINGS["power.extra_hosts"].description}</p>}
      </Anchor>
      <Connect host={connect} onClose={() => setConnect(null)} />
    </section>
  )
}

interface FormProps {
  start?: { name: string; ip: string }
  taken: string[]
  onSave: (machine: { name: string; ip: string }) => Promise<unknown>
  onClose: () => void
}
function MachineForm({ start, taken, onSave, onClose }: FormProps) {
  const [name, setName] = useState(start?.name ?? "")
  const [ip, setIp] = useState(start?.ip ?? "")
  const [asked, setAsked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const named = readName(name, "the name of the machine")
  const nameError =
    named.error ??
    (taken.includes(String(named.value)) ? "There is a machine with this name already." : undefined)
  const address = readIp(ip)
  const submit = () => {
    setAsked(true)
    if (nameError || named.error !== undefined || address.error !== undefined) return
    setBusy(true)
    onSave({ name: String(named.value), ip: String(address.value) })
      .then(onClose, (e: unknown) => setError(refused(e)))
      .finally(() => setBusy(false))
  }
  return (
    <form
      className={styles.machine}
      aria-label={start ? `Change ${start.name}` : "Add a machine"}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <FormField label="Name" error={(asked && nameError) || undefined}>
        <input
          autoFocus
          value={name}
          placeholder="truenas"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
        />
      </FormField>
      <FormField label="IP address" error={(asked && address.error) || undefined}>
        <input
          value={ip}
          placeholder="192.168.1.20"
          autoComplete="off"
          inputMode="decimal"
          onChange={(e) => setIp(e.target.value)}
        />
      </FormField>
      {error && (
        <p className={styles.warning} data-tone="bad" role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <Button type="submit" loading={busy}>
          {start ? "Save the machine" : "Add the machine"}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
