// Changes that restart the panels wait here, and are saved together: every
// restart makes the screens dark, so one is better than five. They stay when
// another tab opens. Here too: the text of the config file while it is edited.

import { useSyncExternalStore } from "react"

import { change, configNow, useConfig } from "@/data/changes"
import { getAt, same, setAt, type Path } from "@/data/path"
import { SETTINGS, settingOf } from "@/data/settings"
import type { Config } from "@/data/types"
import { count } from "@/data/words"

type Values = Record<Path, unknown>

let values: Values = {}
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((fn) => fn())
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** What differs from the config the Pi has. A change there can make a waiting one needless. */
export const differing = (config: Config, values: Values): Values =>
  Object.fromEntries(Object.entries(values).filter(([path, v]) => !same(getAt(config, path), v)))

export function put(set: Values) {
  values = differing(configNow().config, { ...values, ...set })
  emit()
}
export function discard() {
  values = {}
  emit()
}

/** "Screen 2: rotation" */
function nameOf(path: Path): string {
  const key = settingOf(path)
  const title = key ? SETTINGS[key].title : path
  const screen = /^screens\.(\d+)/.exec(path)
  return screen
    ? `Screen ${Number(screen[1]) + 1}: ${title.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`
    : title
}
export const namesOf = (values: Values) => Object.keys(values).map(nameOf)

export interface Draft {
  /** The config as it will be. */
  config: Config
  values: Values
  count: number
}
export function useDraft(): Draft {
  const all = useSyncExternalStore(subscribe, () => values)
  const saved = useConfig()
  const waiting = differing(saved, all)
  const config = Object.entries(waiting).reduce((c, [path, v]) => setAt(c, path, v), saved)
  return { config, values: waiting, count: Object.keys(waiting).length }
}

/** Saves them all, which restarts the panels once. */
export async function saveDraft(): Promise<void> {
  const sent = differing(configNow().config, values)
  const names = namesOf(sent)
  await change({
    text: names.length === 1 ? names[0] : `${count(names.length, "change")} to the panels`,
    set: sent,
  })
  values = Object.fromEntries(
    Object.entries(values).filter(([path, v]) => !(path in sent) || !same(sent[path], v))
  )
  emit()
}

export interface FileEdit {
  /** The file it began with, with its secrets; it is never shown. */
  base: string
  /** What is in the editor. */
  text: string
}
let file: FileEdit | null = null
export function editFile(next: FileEdit | null) {
  file = next
  emit()
}
export const useFileEdit = (): FileEdit | null => useSyncExternalStore(subscribe, () => file)

/** Whether leaving would lose something. */
export const unsaved = () => file !== null || Object.keys(differing(configNow().config, values)).length > 0
