// The Home Assistant entities, and the loops that name them: a new name or a
// removal changes both in one change.

import { renamedIn, takenOut } from "@/data/roles"
import type { Config, HaEntityCfg } from "@/data/types"
import { numberIn } from "@/data/words"

type Set = Record<string, unknown>
export type EntityList = HaEntityCfg[]

export const roleOf = (e: Pick<HaEntityCfg, "name">) => `ha:${e.name}`
/** What a person calls it. */
export const titleOf = (e: HaEntityCfg) => e.label || e.name

/** A name for the config from an entity ID or a title, that is not taken yet. */
export function freeName(from: string, taken: string[]): string {
  const base =
    from
      .replace(/^[a-z0-9_]+\./, "")
      .normalize("NFD")
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "entity"
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}-${i}`
    if (!taken.includes(name)) return name
  }
}

export const entityProblem = (id: string): string | null => {
  if (id === "") return "Fill in the entity ID."
  return /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)
    ? null
    : "An entity ID has small letters, digits and one dot, such as sensor.living_room_temperature."
}

export const nameProblem = (name: string, others: EntityList): string | null => {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return "Only small letters, digits and dashes."
  return others.some((e) => e.name === name) ? "Another entity has this name." : null
}

export interface Range {
  min: number | null
  max: number | null
  error?: string
}
/** The range of the ring: both ends, or neither. */
export function rangeIn(min: string, max: string): Range {
  if (!min.trim() && !max.trim()) return { min: null, max: null }
  const [a, b] = [numberIn(min), numberIn(max)]
  const bad = (error: string) => ({ min: null, max: null, error })
  if (a === null || b === null) return bad("Fill in both ends as numbers, or leave both empty.")
  return b > a ? { min: a, max: b } : bad("The end has to be more than the start.")
}

export function added(config: Config, e: HaEntityCfg, screen: number | null): Set {
  return {
    "homeassistant.entities": [...(config.homeassistant.entities ?? []), e],
    ...(screen !== null && { [`screens.${screen}.roles`]: [...config.screens[screen].roles, roleOf(e)] }),
  }
}

export function edited(config: Config, name: string, next: HaEntityCfg): Set {
  return {
    "homeassistant.entities": (config.homeassistant.entities ?? []).map((e) => (e.name === name ? next : e)),
    ...(next.name !== name && renamedIn(config, `ha:${name}`, roleOf(next))),
  }
}

export function removed(config: Config, e: HaEntityCfg): Set {
  return {
    "homeassistant.entities": (config.homeassistant.entities ?? []).filter((x) => x.name !== e.name),
    ...takenOut(config, roleOf(e)),
  }
}
