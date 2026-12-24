// The fields of the Power page: times that are written as people say them,
// and names of machines and apps.

import type { ReactNode } from "react"

import { Button } from "@/components/arc/button/button"
import { Anchor, ListField, TextField, type Checked } from "@/components/Field/Field"
import { useConfig } from "@/data/changes"
import { getAt } from "@/data/path"
import { SETTINGS, type SettingPath } from "@/data/settings"
import { exact } from "@/data/words"
import { useSave } from "./live"
import { readApp, readTime, within } from "./read"
import styles from "./Power.module.css"

interface TimeProps {
  path: SettingPath
  min: number
  max: number
  /** Said on top of the limits. */
  check?: (secs: number) => string | null
  label?: string
  hint?: ReactNode
  /** What the tray says, with the new time. */
  said: (time: string) => string
  bare?: boolean
}
/** A length of time: "8 min", "7:30" or "90 s". */
export function TimeField({ path, min, max, check, label, hint, said, bare }: TimeProps) {
  const value = getAt(useConfig(), path) as number
  const save = useSave()
  const read = (text: string): Checked => {
    const secs = readTime(text, max <= 60 ? "s" : "min")
    if (secs === null) return { error: `Write a time, such as ${max <= 60 ? "10 s" : "8 min or 90 s"}.` }
    if (secs < min || secs > max) return { error: `Between ${exact(min)} and ${exact(max)}.` }
    const wrong = check?.(secs)
    return wrong ? { error: wrong } : { value: secs }
  }
  const field = (
    <TextField
      label={label ?? SETTINGS[path].title}
      value={exact(value)}
      read={read}
      save={(secs) =>
        secs === value ? Promise.resolve() : save({ text: said(exact(Number(secs))), set: { [path]: secs } })
      }
      hint={bare ? undefined : (hint ?? SETTINGS[path].description)}
      bare={bare}
    />
  )
  return <Anchor path={path}>{field}</Anchor>
}

export function PercentField(props: {
  path: SettingPath
  min: number
  max: number
  label?: string
  hint?: ReactNode
  bare?: boolean
  said: (pct: number) => string
}) {
  const { path, min, max, label, hint, bare, said } = props
  const value = getAt(useConfig(), path) as number
  const save = useSave()
  return (
    <Anchor path={path}>
      <TextField
        label={label ?? SETTINGS[path].title}
        value={String(value)}
        unit="%"
        numeric
        read={(text) => within(text, min, max)}
        save={(pct) => save({ text: said(Number(pct)), set: { [path]: pct } })}
        hint={bare ? undefined : (hint ?? SETTINGS[path].description)}
        bare={bare}
      />
    </Anchor>
  )
}

/** Text that may be left empty when `optional`. */
export function PlainField(props: {
  path: SettingPath
  read: (text: string) => Checked
  placeholder?: string
  optional?: boolean
  numeric?: boolean
}) {
  const { path, read, placeholder, optional, numeric } = props
  const { title, description } = SETTINGS[path]
  const value = getAt(useConfig(), path) as string | number
  const save = useSave()
  return (
    <Anchor path={path}>
      <TextField
        label={title}
        value={String(value)}
        read={read}
        save={(next) =>
          save({ text: next === "" ? `${title} cleared` : `${title} is ${next}`, set: { [path]: next } })
        }
        hint={description}
        placeholder={placeholder}
        optional={optional}
        numeric={numeric}
      />
    </Anchor>
  )
}

/** Apps or namespaces, one by one. */
export function NamesField({ path, namespaces = false }: { path: SettingPath; namespaces?: boolean }) {
  const list = getAt(useConfig(), path) as string[]
  const { title, description } = SETTINGS[path]
  const save = useSave()
  return (
    <Anchor path={path}>
      <ListField
        label={title}
        hint={description}
        placeholder={namespaces ? "Namespace" : "namespace/Deployment/name"}
        list={list}
        read={(text) => readApp(text, list, namespaces)}
        save={(next, text) => void save({ text, set: { [path]: next } }).catch(() => {})}
      />
    </Anchor>
  )
}

/** The value that fits what is known, with a button to use it. Nothing when it is set already. */
export function Advice(props: { text: string; set: Record<string, unknown>; said: string; same: boolean }) {
  const save = useSave()
  if (props.same) return null
  return (
    <p className={styles.advice}>
      {props.text}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void save({ text: props.said, set: props.set }).catch(() => {})}
      >
        Use it
      </Button>
    </p>
  )
}
