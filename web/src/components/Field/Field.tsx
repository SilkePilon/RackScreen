// Settings that save themselves, for every page that has some.

import { createContext, use, useId, useRef, useState, type ReactNode } from "react"
import { ExternalLink, Plus, X } from "lucide-react"

import { FormField } from "@/components/arc/form-field/form-field"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import { Switch } from "@/components/arc/switch/switch"
import { ApiError, errorMessage } from "@/data/api"
import { placeOf } from "@/data/catalog"
import { useInfo } from "@/data/queries"
import type { SettingPath } from "@/data/settings"
import styles from "./Field.module.css"

/** What was typed: the value to save, or what is wrong with it in words for people. */
export type Checked = { value: string | number; error?: undefined } | { error: string }

/** Whether a change can be saved at all. */
export const useEditable = (): boolean => useInfo().data?.config_writable !== false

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

/** Someone chose to leave the setting as it is, so the text goes back to it. */
export class Kept extends Error {}

export const refused = (e: unknown) =>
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
  /** No line below it, for a field that is explained elsewhere. */
  bare?: boolean
  /** A paste that is more than this field; true when it is taken care of. */
  onPaste?: (text: string) => boolean
}

/** Text that saves itself when it is left, or on Enter. What is wrong stays, with the reason below it. */
export function TextField(props: TextProps) {
  const { label, value, read, save, hint, missing, placeholder, unit, numeric, optional, bare, onPaste } =
    props
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const changed = draft !== null && draft.trim() !== value
  /** On its way: a question after Enter takes the focus, and that is no second answer. */
  const sending = useRef<string | null>(null)
  const commit = () => {
    if (draft !== null && sending.current === draft) return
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
    sending.current = sent
    save(result.value)
      .then(
        () => setDraft((now) => (now === sent ? null : now)),
        (e: unknown) => {
          if (e instanceof Kept) setDraft(null)
          else setError(refused(e))
        }
      )
      .finally(() => {
        if (sending.current === sent) sending.current = null
      })
  }
  return (
    <FormField
      className={bare ? styles.bare : undefined}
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
              if (e.key === "Enter") {
                // or it also presses the button of a question that comes up
                e.preventDefault()
                commit()
              }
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

interface ListProps {
  label: string
  hint?: ReactNode
  placeholder?: string
  list: string[]
  /** The entry to add, or what is wrong with it. */
  read: (text: string) => Checked
  save: (list: string[], text: string) => void
}
/** Names that are added and taken out one by one. */
export function ListField({ label, hint, placeholder, list, read, save }: ListProps) {
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | null>(null)
  const add = () => {
    if (!draft.trim()) return setError(null)
    const result = read(draft)
    if (result.error !== undefined) return setError(result.error)
    setError(null)
    setDraft("")
    save([...list, String(result.value)], `${result.value} added`)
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
                      save(
                        list.filter((e) => e !== entry),
                        `${entry} removed`
                      )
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
  disabled?: boolean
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
        disabled={props.disabled}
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
