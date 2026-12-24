import { useDeferredValue, useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react"
import { Link } from "react-router"

import { Button } from "@/components/arc/button/button"
import { FormField } from "@/components/arc/form-field/form-field"
import { Select } from "@/components/arc/select/select"
import { TextField, type Checked } from "@/components/Field/Field"
import { errorMessage } from "@/data/api"
import { change, configNow, useConfig, useSecret } from "@/data/changes"
import { useHaEntity } from "@/data/queries"
import { onlyOn, screensWith } from "@/data/roles"
import type { HaEntityCfg, HaValue } from "@/data/types"
import { screenNames } from "@/data/words"
import {
  added,
  edited,
  entityProblem,
  freeName,
  nameProblem,
  rangeIn,
  removed,
  roleOf,
  titleOf,
} from "./entities"
import field from "@/components/Field/Field.module.css"
import styles from "./Entities.module.css"

const EXAMPLE = "sensor.living_room_temperature"
const LOOK_MS = 500

const valueText = ({ state, unit }: HaValue) => {
  const words = state.replace(/_/g, " ")
  return unit ? `${words}\u00a0${unit}` : words.charAt(0).toUpperCase() + words.slice(1)
}

const read =
  (problem: (text: string) => string | null, tidy = (text: string) => text.trim()) =>
  (text: string): Checked => {
    const value = tidy(text)
    const error = problem(value)
    return error ? { error } : { value }
  }
const readEntity = read(entityProblem, (text) => text.trim().toLowerCase())

/** The entities as widgets: what each one says now, and a form for one more. */
export function Entities() {
  const { homeassistant } = useConfig()
  const token = useSecret("homeassistant.token")
  const list = homeassistant.entities ?? []
  const [adding, setAdding] = useState(false)
  /** The key of a row stays when its entity gets another name, and so does what is open in it. */
  const [keys, setKeys] = useState<Record<string, string>>({})
  const renames = useRef(0)
  const keyOf = (name: string) => keys[name] ?? name
  const [open, setOpen] = useState<string | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  /** What the keyboard was in is gone: it goes on from the button to add one. */
  const follow = useRef(false)
  useEffect(() => {
    if (!follow.current) return
    follow.current = false
    add.current?.focus()
  }, [adding, list.length])
  const reachable = !!homeassistant.url && token
  return (
    <section className={styles.entities} aria-label="Entities" data-list="">
      <h4>Entities</h4>
      <p>Each one is a widget of its own.</p>
      {list.length > 0 && (
        <ul>
          {list.map((e) => (
            <Entity
              key={keyOf(e.name)}
              entity={e}
              open={open === keyOf(e.name)}
              onOpen={(on) => setOpen(on ? keyOf(e.name) : null)}
              onRenamed={(to) =>
                setKeys({ ...keys, [to]: keyOf(e.name), [e.name]: `${e.name} ${++renames.current}` })
              }
              onRemoved={() => (follow.current = true)}
            />
          ))}
        </ul>
      )}
      {adding ? (
        <AddEntity
          onClose={() => {
            follow.current = true
            setAdding(false)
          }}
        />
      ) : (
        <Button ref={add} size="sm" variant="secondary" disabled={!reachable} onClick={() => setAdding(true)}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          Add an entity
        </Button>
      )}
      {!reachable && <p>Fill in the address and the token first.</p>}
    </section>
  )
}

interface EntityProps {
  entity: HaEntityCfg
  open: boolean
  onOpen: (open: boolean) => void
  onRenamed: (name: string) => void
  onRemoved: () => void
}
function Entity({ entity, open, onOpen, onRenamed, onRemoved }: EntityProps) {
  const { data, error } = useHaEntity(entity)
  const id = useId()
  const title = titleOf(entity)
  return (
    <li>
      <div className={styles.entity}>
        <span>
          <b>{title}</b>
          <small>{entity.entity}</small>
        </span>
        <output data-bad={error ? "" : undefined}>
          {data ? valueText(data) : error ? "No answer" : "\u00a0"}
        </output>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          aria-label={`Change ${title}`}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onOpen(!open)}
        >
          <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <RemoveEntity entity={entity} compact onRemoved={onRemoved} />
      </div>
      {open && (
        <div id={id} className={styles.edit}>
          <EntityIdField entity={entity} />
          <TextField
            label="Name on the screen"
            value={entity.label ?? ""}
            hint="Leave it empty for the name in Home Assistant."
            read={read(() => null)}
            save={(label) => edit(entity, { label: String(label) })}
          />
          <Finer entity={entity} onRenamed={onRenamed} />
        </div>
      )}
    </li>
  )
}

const edit = (entity: HaEntityCfg, next: Partial<HaEntityCfg>) => {
  const { config } = configNow()
  return change({
    text: `${titleOf(entity)} changed`,
    set: edited(config, entity.name, { ...entity, ...next }),
  })
}

/** The ID of one entity: also what fixes an entity that Home Assistant does not have. */
export function EntityIdField({ entity, onSaved }: { entity: HaEntityCfg; onSaved?: () => void }) {
  return (
    <TextField
      label="Entity ID"
      value={entity.entity}
      placeholder={EXAMPLE}
      hint="In Home Assistant: Settings, Devices and services, Entities."
      read={readEntity}
      save={(id) => edit(entity, { entity: String(id) }).then(onSaved)}
    />
  )
}

function Finer({ entity, onRenamed }: { entity: HaEntityCfg; onRenamed: (name: string) => void }) {
  const { homeassistant } = useConfig()
  const others = (homeassistant.entities ?? []).filter((e) => e.name !== entity.name)
  return (
    <More>
      <TextField
        label="Attribute"
        value={entity.attribute ?? ""}
        placeholder="current_temperature"
        hint="Shows this instead of the state."
        read={read(() => null)}
        save={(attribute) => edit(entity, { attribute: String(attribute) })}
      />
      <TextField
        label="Unit"
        value={entity.unit ?? ""}
        hint="Leave it empty for the unit in Home Assistant."
        read={read(() => null)}
        save={(unit) => edit(entity, { unit: String(unit) })}
      />
      <RangeFields
        key={`${entity.min}:${entity.max}`}
        min={entity.min ?? null}
        max={entity.max ?? null}
        onChange={(range) => void edit(entity, range)}
      />
      <TextField
        label="Name in the config"
        value={entity.name}
        hint="The screens that show it follow a new name."
        read={read((name) => nameProblem(name, others))}
        save={(name) => {
          onRenamed(String(name))
          return edit(entity, { name: String(name) })
        }}
      />
    </More>
  )
}

function More({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>
        More
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && children}
    </>
  )
}

interface RangeProps {
  min: number | null
  max: number | null
  onChange: (range: { min: number | null; max: number | null }) => void
}
/** The two ends of the ring around a number. They belong together. */
function RangeFields({ min, max, onChange }: RangeProps) {
  const [text, setText] = useState({ min: min?.toString() ?? "", max: max?.toString() ?? "" })
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    const range = rangeIn(text.min, text.max)
    setError(range.error ?? null)
    if (!range.error && (range.min !== min || range.max !== max)) onChange({ min: range.min, max: range.max })
  }
  return (
    <div
      className={styles.range}
      role="group"
      aria-label="Ring"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) commit()
      }}
    >
      <div>
        {(["min", "max"] as const).map((end) => (
          <FormField key={end} label={end === "min" ? "Ring from" : "Ring to"}>
            <input
              value={text[end]}
              inputMode="text"
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              onChange={(e) => {
                setText({ ...text, [end]: e.target.value })
                setError(null)
              }}
              onKeyDown={(e) => e.key === "Enter" && commit()}
            />
          </FormField>
        ))}
      </div>
      <p data-bad={error ? "" : undefined} role={error ? "alert" : undefined}>
        {error ?? "Fills a ring around the number, such as from 0 to 40."}
      </p>
    </div>
  )
}

interface RemoveProps {
  entity: HaEntityCfg
  /** An icon, in a list. */
  compact?: boolean
  onRemoved?: () => void
}
/** A widget that a screen shows leaves the loop in the same change, after a question. */
export function RemoveEntity({ entity, compact = false, onRemoved }: RemoveProps) {
  const config = useConfig()
  const [asking, setAsking] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const kept = useRef(false)
  useEffect(() => {
    if (asking || !kept.current) return
    kept.current = false
    button.current?.focus()
  }, [asking])
  const keep = () => {
    kept.current = true
    setAsking(false)
  }
  const title = titleOf(entity)
  const screens = screensWith(config, roleOf(entity))
  const alone = onlyOn(config, roleOf(entity))
  const remove = () => {
    void change({ text: `${title} removed`, set: removed(configNow().config, entity) })
    onRemoved?.()
  }
  if (asking)
    return (
      <div
        className={styles.ask}
        role="alertdialog"
        aria-label={`Remove ${title}`}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return
          e.stopPropagation()
          keep()
        }}
      >
        {alone.length > 0 ? (
          <>
            <p>
              It is the only widget on {screenNames(alone)}. <Link to="/screens">Add another one</Link> there
              first.
            </p>
            <Button size="sm" variant="secondary" autoFocus onClick={keep}>
              Keep it
            </Button>
          </>
        ) : (
          <>
            <p>{screenNames(screens)} shows it. It leaves that loop too.</p>
            <Button size="sm" variant="danger" autoFocus onClick={remove}>
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={keep}>
              Keep it
            </Button>
          </>
        )}
      </div>
    )
  const start = () => (screens.length ? setAsking(true) : remove())
  return compact ? (
    <Button ref={button} size="sm" variant="ghost" iconOnly aria-label={`Remove ${title}`} onClick={start}>
      <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
    </Button>
  ) : (
    <Button ref={button} variant="secondary" onClick={start}>
      Remove the entity
    </Button>
  )
}

/** Follows the typing with a pause, so not every letter is asked for. */
function usePaused(text: string): string {
  const [paused, setPaused] = useState(text)
  useEffect(() => {
    const timer = setTimeout(() => setPaused(text), LOOK_MS)
    return () => clearTimeout(timer)
  }, [text])
  return paused
}

const NOWHERE = "none"

function AddEntity({ onClose }: { onClose: () => void }) {
  const { screens, homeassistant } = useConfig()
  const list = homeassistant.entities ?? []
  const [entity, setEntity] = useState("")
  const [label, setLabel] = useState("")
  const [attribute, setAttribute] = useState("")
  const [unit, setUnit] = useState("")
  const [range, setRange] = useState<{ min: number | null; max: number | null }>({ min: null, max: null })
  const [screen, setScreen] = useState(NOWHERE)
  const [error, setError] = useState<string | null>(null)
  const id = entity.trim().toLowerCase()
  const asked = usePaused(id)
  const valid = entityProblem(asked) === null && asked === id
  const [slowAttribute, slowUnit] = [useDeferredValue(attribute.trim()), useDeferredValue(unit.trim())]
  const now = useHaEntity(valid ? { entity: asked, attribute: slowAttribute, unit: slowUnit } : null)

  const submit = () => {
    const problem = entityProblem(id)
    if (problem) return setError(problem)
    const title = label.trim()
    const next: HaEntityCfg = {
      name: freeName(
        title || id,
        list.map((e) => e.name)
      ),
      entity: id,
      ...(title && { label: title }),
      ...(attribute.trim() && { attribute: attribute.trim() }),
      ...(unit.trim() && { unit: unit.trim() }),
      ...(range.max !== null && range),
    }
    const on = screen === NOWHERE ? null : Number(screen)
    const name = title || now.data?.name || id
    void change({
      text: on === null ? `${name} added` : `${name} added to Screen ${on + 1}`,
      set: added(configNow().config, next, on),
    })
    onClose()
  }
  return (
    <form
      className={styles.add}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        // the ring says itself what is wrong with it
        const wrong = e.currentTarget.querySelector<HTMLElement>('[role="group"] [aria-invalid="true"]')
        if (wrong) wrong.focus()
        else submit()
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return
        e.stopPropagation()
        onClose()
      }}
    >
      <FormField
        label="Entity ID"
        error={error || undefined}
        hint="In Home Assistant: Settings, Devices and services, Entities."
      >
        {(control) => (
          <div className={field.shell}>
            <input
              {...control}
              value={entity}
              autoFocus
              placeholder={EXAMPLE}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => {
                setEntity(e.target.value)
                setError(null)
              }}
              onBlur={() => entity && setError(entityProblem(id))}
            />
          </div>
        )}
      </FormField>
      <div className={styles.preview} role="status" data-bad={now.isError && valid ? "" : undefined}>
        {valid && now.data ? (
          <>
            <span>{label.trim() || now.data.name}</span>
            <b>{valueText(now.data)}</b>
          </>
        ) : valid && now.isError ? (
          <span>{errorMessage(now.error)}</span>
        ) : (
          <span>{valid ? "Asking Home Assistant" : "What it says now shows here."}</span>
        )}
      </div>
      <FormField label="Name on the screen" className={field.bare} optional>
        <input
          value={label}
          placeholder={(valid && now.data?.name) || "Living room"}
          autoComplete="off"
          onChange={(e) => setLabel(e.target.value)}
        />
      </FormField>
      <Select
        label="Put it on"
        value={screen}
        onValueChange={setScreen}
        options={[
          { value: NOWHERE, label: "No screen yet" },
          ...screens.map((_, i) => ({ value: String(i), label: `Screen ${i + 1}` })),
        ]}
      />
      <More>
        <FormField label="Attribute" hint="Shows this instead of the state." optional>
          <input
            value={attribute}
            placeholder="current_temperature"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setAttribute(e.target.value)}
          />
        </FormField>
        <FormField label="Unit" hint="Leave it empty for the unit in Home Assistant." optional>
          <input value={unit} autoComplete="off" onChange={(e) => setUnit(e.target.value)} />
        </FormField>
        <RangeFields min={range.min} max={range.max} onChange={setRange} />
      </More>
      <div className={styles.buttons}>
        <Button type="submit">Add</Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
