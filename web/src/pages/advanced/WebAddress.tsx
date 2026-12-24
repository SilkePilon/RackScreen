import { useState } from "react"
import { Check, CircleAlert, X } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { RadioCards } from "@/components/arc/radio-cards/radio-cards"
import { ask, Kept } from "@/components/Ask"
import { Anchor, refused, TextField, useEditable } from "@/components/Field/Field"
import { isAll, isIp, isLoopback } from "@/data/address"
import { change, useSecret, useValue } from "@/data/changes"
import { useInfo, useTailscale } from "@/data/queries"
import type { WebCfg } from "@/data/types"
import { hostsOf, outcomeOf, readPort, waysIn } from "./web"
import styles from "./Configuration.module.css"
import page from "./Advanced.module.css"

const OTHER = "other"

/** Where this page itself is served. A wrong step here shuts people out, so nothing saves itself. */
export function WebAddress() {
  const saved = useValue<WebCfg>("web")
  const password = useSecret("web.password")
  const { data: info } = useInfo()
  const { data: tailscale } = useTailscale()
  const editable = useEditable()
  const [draft, setDraft] = useState<Partial<WebCfg>>({})
  const [typing, setTyping] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const web = { ...saved, ...draft }
  const changed = web.port !== saved.port || web.bind !== saved.bind
  const addresses = info?.addresses ?? []
  const hosts = hostsOf(addresses)
  const outcome = outcomeOf(saved, web, {
    here: location,
    addresses,
    password,
    shared: tailscale?.serve.on ?? false,
    path: info?.config_path ?? "the config file",
  })
  const known = isAll(web.bind) || isLoopback(web.bind) || hosts.includes(web.bind)
  const edit = (next: Partial<WebCfg>) => {
    setError(null)
    setDraft((d) => ({ ...d, ...next }))
  }
  const save = async () => {
    const yes = await ask({
      title: "Move the web page?",
      text: outcome.text,
      go: "Move and restart",
      danger: outcome.danger,
    })
    if (!yes) return
    setBusy(true)
    setError(null)
    try {
      const set: Record<string, unknown> = {}
      if (web.port !== saved.port) set["web.port"] = web.port
      if (web.bind !== saved.bind) set["web.bind"] = web.bind
      await change({ text: "The web page moves", set, undo: false })
      setDraft({})
    } catch (e) {
      if (!(e instanceof Kept)) setError(refused(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={page.section} data-first="" aria-labelledby="web-address">
      <h2 id="web-address">Web address</h2>
      <p className={page.about}>
        Where this page answers. After a change the whole service restarts, so the screens are dark for a few
        seconds.
      </p>
      <div className={styles.web}>
        <fieldset className={page.plain} disabled={!editable || busy}>
          <Anchor path="web.bind">
            <RadioCards
              layout="list"
              aria-label="Who can open this page"
              value={
                typing || !known
                  ? OTHER
                  : isAll(web.bind)
                    ? "0.0.0.0"
                    : isLoopback(web.bind)
                      ? "127.0.0.1"
                      : web.bind
              }
              disabled={!editable || busy}
              onValueChange={(v) => {
                setTyping(v === OTHER)
                if (v !== OTHER) edit({ bind: v })
              }}
              options={[
                {
                  value: "0.0.0.0",
                  label: "Every network of the Pi",
                  description: password
                    ? "Who knows the password gets in."
                    : "Anyone in them, because there is no password.",
                },
                ...hosts.map((host) => ({
                  value: host,
                  label: `Only ${host}`,
                  description: "One address of the Pi. The others stay closed.",
                })),
                {
                  value: "127.0.0.1",
                  label: "Only the Pi itself",
                  description: "Nobody else can open this page.",
                },
                { value: OTHER, label: "Another address", description: "One that the Pi gets later." },
              ]}
            />
          </Anchor>
          {(typing || !known) && (
            <div className={styles.other}>
              <TextField
                label="Address"
                value={known ? "" : web.bind}
                placeholder="192.168.1.50"
                read={(text) =>
                  isIp(text.trim())
                    ? { value: text.trim() }
                    : { error: "Type an IP address, such as 192.168.1.50." }
                }
                save={(v) => {
                  edit({ bind: String(v) })
                  return Promise.resolve()
                }}
              />
            </div>
          )}
        </fieldset>
        <div className={styles.answers}>
          <fieldset className={`${page.plain} ${styles.port}`} disabled={!editable || busy}>
            <Anchor path="web.port">
              <TextField
                label="Port"
                hint="8740, unless something else on the Pi uses it."
                value={String(web.port)}
                numeric
                read={readPort}
                save={(v) => {
                  edit({ port: Number(v) })
                  return Promise.resolve()
                }}
              />
            </Anchor>
          </fieldset>
          <h3>{changed ? "Then it opens at" : "It opens at"}</h3>
          <ul className={styles.bars}>
            {waysIn(web, addresses).map(({ url, open }) => (
              <li key={url} data-open={open || undefined}>
                {open ? (
                  <Check size={16} strokeWidth={2} aria-label="Opens" role="img" />
                ) : (
                  <X size={16} strokeWidth={2} aria-label="Does not open" role="img" />
                )}
                <span>{url.replace("http://", "")}</span>
                {url.includes("localhost") && <small>On the Pi itself</small>}
              </li>
            ))}
          </ul>
          {changed && (
            <div className={styles.move}>
              <p className={page.warning} data-tone={outcome.danger ? "bad" : "plain"}>
                <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
                <span>{outcome.text}</span>
              </p>
              <div className={page.actions}>
                <Button loading={busy} disabled={!editable || !info} onClick={() => void save()}>
                  Save and restart
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft({})
                    setTyping(false)
                    setError(null)
                  }}
                >
                  Leave it as it is
                </Button>
              </div>
            </div>
          )}
          {error && (
            <p className={page.bad} role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
