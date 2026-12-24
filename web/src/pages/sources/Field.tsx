import { useEffect, useRef, useState, type ReactNode } from "react"
import { Check } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { FormField } from "@/components/arc/form-field/form-field"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { Anchor, Choice, ListField, Outside, refused, SwitchRow, TextField } from "@/components/Field/Field"
import styles from "@/components/Field/Field.module.css"
import { placeOf, type FieldInfo } from "@/data/catalog"
import { change, useSecret, useValue } from "@/data/changes"
import type { SettingPath } from "@/data/settings"
import type { SecretPath } from "@/data/types"
import { check, checkEntry, emptyText, secretName } from "./check"

/** Where the key or the code of a setting comes from. */
const LINKS: Partial<Record<SettingPath, [label: string, href: string]>> = {
  "electricity.token": ["Get a token", "https://app.electricitymaps.com"],
  "github.token": ["Make a token", "https://github.com/settings/personal-access-tokens/new"],
  "ai_models.api_key": ["Get a key", "https://artificialanalysis.ai/data-api/docs"],
  "gif_search.giphy_key": ["Get a key", "https://developers.giphy.com/dashboard/"],
  "electricity.zone": ["See the map", "https://app.electricitymaps.com/map"],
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
        return (
          <ListField
            {...{ label, hint }}
            placeholder={field.placeholder}
            list={value as string[]}
            read={(text) => checkEntry(path, text, value as string[])}
            save={(list, text) => void change({ text, set: { [path]: list } })}
          />
        )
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
