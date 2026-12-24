import { createContext, use, useEffect, useId, useRef, useState, type ReactNode } from "react"
import { Check, ExternalLink, Plus, X } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { FormField } from "@/components/arc/form-field/form-field"
import { PasswordField } from "@/components/arc/password-field/password-field"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import { Switch } from "@/components/arc/switch/switch"
import { ApiError, errorMessage } from "@/data/api"
import { placeOf, type FieldInfo } from "@/data/catalog"
import { change, useSecret, useValue } from "@/data/changes"
import { useInfo } from "@/data/queries"
import type { SettingPath } from "@/data/settings"
import type { SecretPath } from "@/data/types"
import { check, checkEntry, emptyText, secretName, type Checked } from "./check"
import styles from "./Field.module.css"

/** Whether a change can be saved at all. */
export const useEditable = (): boolean => useInfo().data?.config_writable !== false

/** Where the key or the code of a setting comes from. */
const LINKS: Partial<Record<SettingPath, [label: string, href: string]>> = {
  "electricity.token": ["Get a token", "https://app.electricitymaps.com"],
  "github.token": ["Make a token", "https://github.com/settings/personal-access-tokens/new"],
  "ai_models.api_key": ["Get a key", "https://artificialanalysis.ai/data-api/docs"],
  "gif_search.giphy_key": ["Get a key", "https://developers.giphy.com/dashboard/"],
  "electricity.zone": ["See the map", "https://app.electricitymaps.com/map"],
}

export function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className={styles.outside} href={href} target="_blank" rel="noreferrer">
      {children}
      <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
    </a>
  )
}

/**
 * Where a link to a setting ends, by `placeOf`. The same setting can be on the
 * page twice; the one where its problem is told has the anchor then.
 */
const Unanchored = createContext<SettingPath[]>([])
export function WithoutAnchor({ paths, children }: { paths: SettingPath[]; children: ReactNode }) {
  return <Unanchored value={paths}>{children}</Unanchored>
}
export function Anchor({ path, children }: { path: SettingPath | SettingPath[]; children: ReactNode }) {
  const without = use(Unanchored)
  return [path].flat().reduceRight<ReactNode>(
    (inner, p) => (
      <div id={without.includes(p) ? undefined : placeOf(p)?.anchor} className={styles.anchor}>
        {inner}
      </div>
    ),
    children
  )
}

const refused = (e: unknown) =>
  e instanceof ApiError && !e.unreachable
    ? `Not saved. ${errorMessage(e).replace(/([^.])$/, "$1.")}`
    : "Not saved: RackScreen does not answer."

interface TextProps {
  label: string
  value: string
  /** The value to save, or what is wrong with the text. */
  read: (text: string) => Checked
  save: (value: string | number) => Promise<unknown>
  hint?: ReactNode
  /** Says what is needed here when it is still empty. */
  missing?: string | null
  placeholder?: string
  unit?: string
  numeric?: boolean
  optional?: boolean
  /** A paste that is more than this field; true when it is taken care of. */
  onPaste?: (text: string) => boolean
}

/** Text that saves itself when it is left, or on Enter. What is wrong stays, with the reason below it. */
export function TextField(props: TextProps) {
  const { label, value, read, save, hint, missing, placeholder, unit, numeric, optional, onPaste } = props
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const changed = draft !== null && draft.trim() !== value
  const commit = () => {
    if (!changed) {
      setDraft(null)
      setError(null)
      return
    }
    const result = read(draft)
    if (result.error !== undefined) {
      setError(result.error)
      return
    }
    setError(null)
    const sent = draft
    save(result.value).then(
      () => setDraft((now) => (now === sent ? null : now)),
      (e: unknown) => setError(refused(e))
    )
  }
  return (
    <FormField
      label={label}
      hint={hint}
      optional={optional}
      error={(changed && error) || (draft === null && value === "" && missing) || undefined}
    >
      {(control) => (
        <div className={styles.shell}>
          <input
            {...control}
            value={draft ?? value}
            placeholder={placeholder}
            inputMode={numeric ? "decimal" : undefined}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore=""
            onChange={(e) => {
              setDraft(e.target.value)
              if (error) setError(read(e.target.value).error ?? null)
            }}
            onPaste={(e) => {
              if (onPaste?.(e.clipboardData.getData("text"))) {
                e.preventDefault()
                setDraft(null)
              }
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit()
              if (e.key === "Escape" && draft !== null) {
                e.stopPropagation()
                setDraft(null)
                setError(null)
              }
            }}
          />
          {unit && <span aria-hidden="true">{unit}</span>}
        </div>
      )}
    </FormField>
  )
}

interface SecretProps {
  path: SettingPath
  label: string
  hint?: ReactNode
  missing?: string | null
  /** It was refused, so another one is asked for at once. */
  again?: boolean
  onSaved?: () => void
}

/** A key that goes to the Pi and never comes back: it is set, or it is not. */
export function SecretField({ path, label, hint, missing, again = false, onSaved }: SecretProps) {
  const set = useSecret(path as SecretPath)
  const [mode, setMode] = useState<"rest" | "replace" | "clear">(again ? "replace" : "rest")
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  /** The keyboard goes on from what takes the place of what it was in. */
  const follow = useRef(false)
  const editing = !set || mode === "replace"
  useEffect(() => {
    if (!follow.current) return
    follow.current = false
    box.current?.querySelector<HTMLElement>("input, button")?.focus()
  }, [editing, mode])

  const send = async (value: string) => {
    // no name of the setting with it: the tray keeps no trace of a secret
    await change({ text: label, set: { [path]: value } })
  }
  const commit = (byKey: boolean) => {
    const result = check({ path, kind: "secret", label, help: "" }, draft)
    if (result.error !== undefined) return setError(result.error)
    if (result.value === "") {
      if (set && !again) setMode("rest")
      return
    }
    setError(null)
    follow.current = byKey
    setMode("rest")
    void send(String(result.value)).then(
      () => {
        setDraft("")
        onSaved?.()
      },
      (e: unknown) => {
        setMode("replace")
        setError(refused(e))
      }
    )
  }
  const name = secretName(path)
  return (
    <div
      ref={box}
      onBlur={(e) => {
        // half a key is not saved when the person only looks at another window
        if (editing && !e.currentTarget.contains(e.relatedTarget ?? document.activeElement)) commit(false)
      }}
    >
      <FormField label={label} hint={hint} error={error || (!set && !draft && missing) || undefined}>
        {({ id, ...control }) =>
          editing ? (
            <PasswordField
              {...control}
              id={id}
              label=""
              value={draft}
              placeholder={set ? `Paste the new ${name}` : `Paste the ${name}`}
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore=""
              messages={{ showPassword: `Show the ${name}`, hidePassword: `Hide the ${name}` }}
              onChange={(e) => {
                setDraft(e.target.value)
                setError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  // or it presses the button that comes in its place
                  e.preventDefault()
                  commit(true)
                }
                if (e.key === "Escape" && (draft || mode === "replace")) {
                  e.stopPropagation()
                  follow.current = set && !again
                  setDraft("")
                  setError(null)
                  if (!again) setMode("rest")
                }
              }}
            />
          ) : mode === "clear" ? (
            <div className={styles.set} data-ask="">
              <span>Clear it?</span>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  follow.current = true
                  setMode("rest")
                  void send("").catch(() => {})
                }}
              >
                Clear
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  follow.current = true
                  setMode("rest")
                }}
              >
                Keep
              </Button>
            </div>
          ) : (
            <div className={styles.set}>
              <span>
                <Check size={16} strokeWidth={2} aria-hidden="true" />
                Set
              </span>
              <Button
                id={id}
                size="sm"
                variant="ghost"
                aria-label={`Replace the ${name}`}
                onClick={() => {
                  follow.current = true
                  setMode("replace")
                }}
              >
                Replace
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Clear the ${name}`}
                onClick={() => {
                  follow.current = true
                  setMode("clear")
                }}
              >
                Clear
              </Button>
            </div>
          )
        }
      </FormField>
    </div>
  )
}

interface ListProps {
  path: SettingPath
  label: string
  hint?: ReactNode
  placeholder?: string
}
/** Names that are added and taken out one by one. */
function ListField({ path, label, hint, placeholder }: ListProps) {
  const list = useValue<string[]>(path)
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | null>(null)
  const add = () => {
    if (!draft.trim()) return setError(null)
    const result = checkEntry(path, draft, list)
    if (result.error !== undefined) return setError(result.error)
    setError(null)
    setDraft("")
    void change({ text: `${result.value} added`, set: { [path]: [...list, result.value] } })
  }
  return (
    <FormField label={label} hint={hint} error={error || undefined}>
      {(control) => (
        <div className={styles.list}>
          {list.length > 0 && (
            <ul>
              {list.map((entry) => (
                <li key={entry}>
                  {entry}
                  <button
                    type="button"
                    aria-label={`Remove ${entry}`}
                    onClick={() =>
                      void change({
                        text: `${entry} removed`,
                        set: { [path]: list.filter((e) => e !== entry) },
                      })
                    }
                  >
                    <X size={14} strokeWidth={2} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.shell}>
            <input
              {...control}
              value={draft}
              placeholder={placeholder}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => {
                setDraft(e.target.value)
                setError(null)
              }}
              onBlur={add}
              onKeyDown={(e) => e.key === "Enter" && add()}
            />
            <button type="button" aria-label="Add" disabled={!draft.trim()} onClick={add}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </FormField>
  )
}

/** A name with its explanation, and the switch next to it. */
export function SwitchRow(props: {
  label: string
  hint?: ReactNode
  checked: boolean
  onChange: (on: boolean) => void
}) {
  const id = useId()
  return (
    <div className={styles.switch}>
      <div>
        <label htmlFor={id}>{props.label}</label>
        {props.hint && <p id={`${id}-hint`}>{props.hint}</p>}
      </div>
      <Switch
        id={id}
        checked={props.checked}
        aria-label={props.label}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        onCheckedChange={props.onChange}
      />
    </div>
  )
}

export function Choice(props: {
  label: string
  hint?: ReactNode
  options: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className={styles.choice}>
      <span aria-hidden="true">{props.label}</span>
      <SegmentedControl
        label={props.label}
        options={props.options}
        value={props.value}
        onValueChange={props.onChange}
        fullWidth
      />
      {props.hint && <p>{props.hint}</p>}
    </div>
  )
}

interface FieldProps {
  field: FieldInfo
  /** The source is on and does not work without it. */
  needed?: boolean
  /** Connect was pressed, so an empty field says what it wants. */
  asked?: boolean
  again?: boolean
  onSaved?: () => void
}

/** Any plain setting of a source, saved by itself. */
export function Field({ field, needed = false, asked = false, again, onSaved }: FieldProps) {
  const { path, label, help, kind } = field
  const value = useValue<unknown>(path)
  const link = LINKS[path]
  const hint = link ? (
    <>
      {help} <Outside href={link[1]}>{link[0]}</Outside>
    </>
  ) : (
    help
  )
  const name = placeOf(path)?.label ?? label
  const put = (next: unknown, text = `${name} changed`) => {
    const saved = change({ text, set: { [path]: next }, key: kind === "choice" ? path : undefined })
    saved.then(onSaved, () => {})
    return saved
  }
  const missing = asked ? emptyText(path, kind === "secret") : null
  const control = () => {
    switch (kind) {
      case "secret":
        return <SecretField {...{ path, label, hint, missing, again, onSaved }} />
      case "switch":
        return (
          <SwitchRow
            label={label}
            hint={hint}
            checked={value === true}
            onChange={(on) => void put(on, `${label} ${on ? "on" : "off"}`)}
          />
        )
      case "choice":
        return (
          <Choice
            label={label}
            hint={hint}
            value={String(value)}
            options={field.options!.map((o) => ({ ...o, value: String(o.value) }))}
            onChange={(next) => void put(field.options!.find((o) => String(o.value) === next)!.value)}
          />
        )
      case "list":
        return <ListField {...{ path, label, hint }} placeholder={field.placeholder} />
      default:
        return (
          <TextField
            {...{ label, hint, missing }}
            value={value === null || value === undefined ? "" : String(value)}
            placeholder={field.placeholder}
            unit={field.unit}
            numeric={kind === "number"}
            read={(text) => check(field, text, needed)}
            save={put}
          />
        )
    }
  }
  return <Anchor path={path}>{control()}</Anchor>
}
