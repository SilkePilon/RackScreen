import { useSyncExternalStore } from "react"

import type { Question } from "./ask"

interface Asked {
  question: Question
  /** What had the keyboard, and gets it back. */
  from: HTMLElement | null
  answer: (yes: boolean) => void
}

let asked: Asked | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((fn) => fn())

/** Asks in a dialog. False when someone leaves it as it is, or another question comes. */
export function ask(question: Question): Promise<boolean> {
  asked?.answer(false)
  return new Promise((resolve) => {
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null
    asked = {
      question,
      from,
      answer: (yes) => {
        asked = null
        emit()
        resolve(yes)
      },
    }
    emit()
  })
}

/** The page goes away: nobody is there to say yes. */
export const leave = () => asked?.answer(false)

export const useAsked = (): Asked | null =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => asked
  )
