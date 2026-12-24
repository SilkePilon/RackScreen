import { useRef, useState, type FormEvent } from "react"
import { Lock, LockOpen } from "lucide-react"
import { Link } from "react-router"

import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { FormField } from "@/components/arc/form-field/form-field"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { ask, Kept } from "@/components/Ask"
import { Anchor, refused, useEditable } from "@/components/Field/Field"
import { Qr } from "@/components/Qr/Qr"
import { isLoopback, openAt } from "@/data/address"
import { api, errorMessage } from "@/data/api"
import { change, failure, useSecret, useValue } from "@/data/changes"
import { useInfo, useSystem, useTailscale } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { PowerMode } from "@/data/types"
import { Section } from "./Section"
import styles from "./Settings.module.css"

/** What people call a network of the Pi. */
function wayOf(iface: string | undefined): string {
  if (!iface) return "Network"
  if (/^(eth|en)/.test(iface)) return "Cable"
  if (/^wl/.test(iface)) return "Wi-Fi"
  if (/^tailscale/.test(iface)) return "Tailscale, from anywhere"
  return iface
}
/** Networks between programs on the Pi, which lead nowhere for a phone. */
const inside = (iface: string | undefined) =>
  /^(docker|br-|veth|cni|flannel|cali|lxc|virbr)/.test(iface ?? "")

interface Way {
  url: string
  name: string
}

function useWays(): Way[] {
  const { data: info } = useInfo()
  const { data: system } = useSystem()
  const { data: tailscale } = useTailscale()
  const bind = useValue<string>("web.bind")
  const secure = tailscale?.serve.url
  const ways = openAt(info?.addresses ?? [], bind).flatMap((url) => {
    const { hostname } = new URL(url)
    const iface = system?.network.find((n) => n.ipv4 === hostname)?.iface
    return inside(iface) ? [] : [{ url, name: wayOf(iface) }]
  })
  if (secure) ways.unshift({ url: secure, name: "Tailscale, with HTTPS" })
  // the one that works for sure comes first
  const here = location.origin
  const mine = ways.find((w) => w.url === here)
  if (mine) return [mine, ...ways.filter((w) => w !== mine)]
  return isLoopback(location.hostname) ? ways : [{ url: here, name: "This page" }, ...ways]
}

export function Access() {
  const ways = useWays()
  const { isPending } = useInfo()
  const [picked, setPicked] = useState<string | null>(null)
  const shown = ways.find((w) => w.url === picked) ?? ways[0]
  return (
    <Section id="access" title="Access" about="Where this page can be opened, and who may.">
      <div className={styles.access}>
        <div className={styles.scan}>
          {shown ? (
            <>
              <Qr text={shown.url} label={`QR code of ${shown.url}`} size={184} />
              <p>
                {shown.name.startsWith("Tailscale")
                  ? "Scan it with a phone that has Tailscale."
                  : "Scan it with a phone in the same network."}
              </p>
            </>
          ) : (
            <p className={styles.quiet}>
              {isPending
                ? ""
                : "This page only opens in a browser on the Pi itself. The web address under Configuration changes that."}
            </p>
          )}
        </div>
        <div>
          <h3>Addresses</h3>
          <ul className={styles.ways}>
            {ways.map((w) => (
              <li key={w.url} data-shown={w === shown || undefined}>
                <button
                  type="button"
                  aria-pressed={w === shown}
                  aria-label={`Show the QR code of ${w.url}`}
                  onClick={() => setPicked(w.url)}
                >
                  <b>{w.url.replace(/^http:\/\//, "")}</b>
                  <small>{w.name}</small>
                </button>
                <CopyButton iconOnly variant="plain" value={w.url} label={`Copy ${w.url}`} />
              </li>
            ))}
          </ul>
          <p className={styles.quiet}>
            The port and the network are under{" "}
            <Link to="/settings/advanced/configuration#web-port">Configuration</Link>.
          </p>
        </div>
        <Password />
      </div>
    </Section>
  )
}

const RESTARTS = "RackScreen restarts, so the screens are dark for a few seconds."

function Password() {
  const set = useSecret("web.password")
  const mode = useValue<PowerMode>("power.mode")
  const editable = useEditable()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // not in the state of React: it would write what is typed into the page
  const field = useRef<HTMLInputElement>(null)
  const Mark = set ? Lock : LockOpen
  const armed = mode === "armed"

  const send = async (value: string) => {
    setBusy(true)
    try {
      await change({ text: "Password", set: { "web.password": value } })
      setOpen(false)
    } catch (e) {
      if (!(e instanceof Kept)) setError(refused(e))
    } finally {
      setBusy(false)
    }
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const value = field.current?.value ?? ""
    if (!value.trim()) return setError("Type a password first.")
    if (value !== value.trim()) return setError("It begins or ends with a space. Leave that out.")
    setError(null)
    const yes = await ask({
      title: set ? "Change the password?" : "Set this password?",
      text: `${RESTARTS} Every browser is logged out, this one too. You log in again with the new password.`,
      go: set ? "Change and restart" : "Set and restart",
    })
    if (yes) await send(value)
  }
  const remove = async () => {
    const yes = await ask({
      title: "Remove the password?",
      text: `Anyone in your network can then open this page and change everything on it. Tailscale cannot be changed here without a password. ${RESTARTS}`,
      go: "Remove and restart",
      danger: true,
    })
    if (yes) await send("")
  }
  const logOut = () => {
    setBusy(true)
    api
      .logout()
      .then(() => queryClient.invalidateQueries({ queryKey: keys.auth }))
      .catch((e: unknown) => failure(`Not logged out. ${errorMessage(e)}`))
      .finally(() => setBusy(false))
  }

  return (
    <div className={styles.password}>
      <h3>Password</h3>
      <p className={styles.locked} data-on={set || undefined}>
        <Mark size={18} strokeWidth={1.75} aria-hidden="true" />
        {set ? "The password is needed to get in." : "Anyone in your network can open and change this."}
      </p>
      <Anchor path="web.password">
        {open || !set ? (
          <form className={styles.form} onSubmit={(e) => void submit(e)}>
            {/* tells a password manager for whom it is */}
            <input type="text" name="username" autoComplete="username" value="rackscreen" readOnly hidden />
            <FormField label={set ? "New password" : "Password"} error={error ?? undefined}>
              {({ id, ...control }) => (
                <PasswordField
                  {...control}
                  id={id}
                  ref={field}
                  label=""
                  autoComplete="new-password"
                  autoFocus={open}
                  disabled={!editable || busy}
                  onChange={() => setError(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && open) {
                      e.stopPropagation()
                      setOpen(false)
                      setError(null)
                    }
                  }}
                />
              )}
            </FormField>
            <div className={styles.actions}>
              <Button type="submit" loading={busy} disabled={!editable}>
                {set ? "Change it" : "Set a password"}
              </Button>
              {set && (
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Keep the old one
                </Button>
              )}
            </div>
          </form>
        ) : (
          <div className={styles.actions}>
            <Button variant="secondary" disabled={!editable || busy} onClick={() => setOpen(true)}>
              Change
            </Button>
            <Button variant="secondary" disabled={!editable || busy || armed} onClick={() => void remove()}>
              Remove
            </Button>
            <Button variant="ghost" disabled={busy} onClick={logOut}>
              Log out here
            </Button>
          </div>
        )}
      </Anchor>
      {error && !open && set && (
        <p className={styles.bad} role="alert">
          {error}
        </p>
      )}
      {set && armed && !open && (
        <p className={styles.quiet}>
          It cannot be removed while the automatic shutdown is armed. Change that on{" "}
          <Link to="/power">Power</Link> first.
        </p>
      )}
    </div>
  )
}
