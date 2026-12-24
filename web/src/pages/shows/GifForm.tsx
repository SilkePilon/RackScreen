import { useRef, useState } from "react"

import { Button } from "@/components/arc/button/button"
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog"
import { FormField } from "@/components/arc/form-field/form-field"
import { change, configNow } from "@/data/changes"
import { gifNameError, gifPicture } from "@/data/gif"
import type { GifCfg } from "@/data/types"
import { edited, linkIn, linkProblem, tidyName } from "./gifs"
import field from "@/components/Field/Field.module.css"
import styles from "./GifForm.module.css"

/** The GIF of a link as the rack will crop it, when the browser can load it. */
export function GifPicture({ url, src = gifPicture(url) }: { url: string; src?: string | null }) {
  const [bad, setBad] = useState<string | null>(null)
  const works = src !== null && bad !== src
  return (
    <div className={styles.picture}>
      <img
        src={works ? src : "/gif.svg"}
        alt=""
        width={160}
        height={160}
        referrerPolicy="no-referrer"
        draggable={false}
        onError={() => setBad(src)}
      />
      {!works && (
        <p role="status">
          {src === null
            ? "A Tenor page has no picture to show here. The Pi looks for the GIF on it."
            : "This browser cannot load the GIF. Check the link."}
        </p>
      )}
    </div>
  )
}

interface NameProps {
  value: string
  onChange: (name: string) => void
  error: string | null
  autoFocus?: boolean
}
export function NameField({ value, onChange, error, autoFocus }: NameProps) {
  return (
    <FormField
      label="Name"
      hint="Small letters, digits and dashes. The widget has this name."
      error={error || undefined}
    >
      {(control) => (
        <div className={field.shell}>
          <input
            {...control}
            value={value}
            autoFocus={autoFocus}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore=""
            onChange={(e) => onChange(e.target.value)}
          />
        </div>
      )}
    </FormField>
  )
}

interface ChangeProps {
  gif: GifCfg | null
  /** Start in the field for the link. */
  atLink: boolean
  onClose: () => void
}
/** Another name or link for a saved GIF. The loops that have it follow. */
export function ChangeGif({ gif, atLink, onClose }: ChangeProps) {
  const opener = useRef<Element | null>(null)
  // it stays while the dialog leaves
  const [last, setLast] = useState(gif)
  if (gif && gif !== last) setLast(gif)
  return (
    <Dialog open={gif !== null} onOpenChange={(open) => !open && onClose()}>
      {last && (
        <DialogContent
          title={`Change ${last.name}`}
          description="Screens that show it follow the new name."
          onOpenAutoFocus={(e) => {
            opener.current = document.activeElement
            e.preventDefault()
            const fields = (e.currentTarget as HTMLElement).querySelectorAll("input")
            fields[atLink ? 1 : 0].select()
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            // the message with the button can be gone by now
            const back = opener.current?.isConnected ? opener.current : document.querySelector("[data-gif]")
            if (back instanceof HTMLElement) back.focus({ preventScroll: true })
          }}
        >
          <Form gif={last} onClose={onClose} />
        </DialogContent>
      )}
    </Dialog>
  )
}

function Form({ gif, onClose }: { gif: GifCfg; onClose: () => void }) {
  const [name, setName] = useState(gif.name)
  const [url, setUrl] = useState(gif.url)
  const [errors, setErrors] = useState<{ name: string | null; url: string | null }>({ name: null, url: null })
  const submit = () => {
    const { config } = configNow()
    const gifs = config.gifs ?? []
    const next = { name: tidyName(name), url: linkIn(url) ?? url.trim() }
    const at = gifs.findIndex((g) => g.name === gif.name)
    if (at < 0) return onClose()
    const wrong = {
      name: gifNameError(next.name, gifs, at),
      url:
        next.url === gif.url
          ? null
          : linkProblem(
              next.url,
              gifs.filter((_, i) => i !== at)
            ),
    }
    setErrors(wrong)
    if (wrong.name || wrong.url) return
    if (next.name !== gif.name || next.url !== gif.url) {
      const text = next.name === gif.name ? `${gif.name} has another link` : `${gif.name} is ${next.name} now`
      void change({ text, set: edited(config, gif.name, next) })
    }
    onClose()
  }
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <NameField
        value={name}
        error={errors.name}
        onChange={(text) => {
          setName(text)
          setErrors({ ...errors, name: null })
        }}
      />
      <FormField
        label="Link"
        hint="A GIPHY or Tenor page, or an address that ends in .gif."
        error={errors.url || undefined}
      >
        {(control) => (
          <div className={field.shell}>
            <input
              {...control}
              value={url}
              inputMode="url"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                setUrl(e.target.value)
                setErrors({ ...errors, url: null })
              }}
            />
          </div>
        )}
      </FormField>
      <div className={styles.buttons}>
        <Button type="submit">Save</Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
