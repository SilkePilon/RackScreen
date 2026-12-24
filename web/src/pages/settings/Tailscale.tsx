import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { CircleAlert, LoaderCircle } from "lucide-react"
import { Link } from "react-router"

import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { FormField } from "@/components/arc/form-field/form-field"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { ask } from "@/components/Ask"
import { Coded } from "@/components/Coded/Coded"
import { Outside, SwitchRow } from "@/components/Field/Field"
import field from "@/components/Field/Field.module.css"
import { Qr } from "@/components/Qr/Qr"
import { api, errorMessage, piNow } from "@/data/api"
import { failure, notice, useValue } from "@/data/changes"
import { useTailscale, useTailscaleSetup } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import { deviceName } from "@/data/tailscale"
import type { TailscaleDevice, TailscaleState } from "@/data/types"
import { count } from "@/data/words"
import { Section } from "./Section"
import styles from "./Settings.module.css"
import own from "./Tailscale.module.css"

const ADMIN = "https://login.tailscale.com/admin/machines"
const KEYS = "https://login.tailscale.com/admin/settings/keys"
const RULES = "https://login.tailscale.com/admin/acls"
const COMMAND = "sudo rackscreen tailscale-setup"

const refresh = () => queryClient.invalidateQueries({ queryKey: keys.tailscale })

type Phase = "unknown" | "setup" | "login" | "approve" | "member"
function phaseOf(t: TailscaleState): Phase {
  // installed, and it does not answer: no reason to install it again
  if (t.installed && t.error !== null && !t.operator_ok && t.version === null) return "unknown"
  if (!t.installed || !t.operator_ok || t.backend_state === null) return "setup"
  if (t.backend_state === "NeedsMachineAuth") return "approve"
  if (t.backend_state === "Running" || t.backend_state === "Starting") return "member"
  return t.backend_state === "Stopped" && t.self ? "member" : "login"
}

export function Tailscale() {
  const [waiting, setWaiting] = useState(false)
  const { data: t, error, refetch } = useTailscale(waiting ? 2000 : 5000)
  const phase = t ? phaseOf(t) : null
  const before = useRef(phase)
  useEffect(() => {
    if (phase === "member" && (before.current === "login" || before.current === "approve")) {
      setWaiting(false)
      notice("The Pi is on your Tailscale network")
      void queryClient.invalidateQueries({ queryKey: keys.info })
      void queryClient.invalidateQueries({ queryKey: keys.system })
    }
    before.current = phase
  }, [phase])
  return (
    <Section
      id="tailscale"
      title="From anywhere"
      about="With Tailscale the Pi is in a private network with your own devices, also when they are not at home. No port of your router has to be opened."
    >
      {!t ? (
        error ? (
          <div className={styles.failed}>
            <p>Tailscale could not be read. {errorMessage(error)}</p>
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <div className={own.wait}>
            <Skeleton lines={3} />
          </div>
        )
      ) : (
        <>
          {!t.password_set && (
            <p className={styles.warning}>
              <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
              <span>
                Tailscale opens this Pi to other devices, so this page needs a password first.{" "}
                <Link to="/settings#web-password">Set a password</Link>
              </span>
            </p>
          )}
          <fieldset className={styles.plain} disabled={!t.password_set}>
            {phase === "unknown" && (
              <div className={own.step}>
                <h3>Tailscale does not say how it is</h3>
                <p>The Pi says: {t.error}</p>
                <p>This page asks again every few seconds.</p>
              </div>
            )}
            {phase === "setup" && <Setup t={t} />}
            {phase === "login" && <Login t={t} waiting={waiting} onWait={setWaiting} />}
            {phase === "approve" && (
              <div className={own.step}>
                <h3>
                  <Busy /> Somebody has to approve the Pi
                </h3>
                <p>
                  New devices in your network need an approval. This page goes on by itself after that.{" "}
                  <Outside href={ADMIN}>Open the admin console</Outside>
                </p>
              </div>
            )}
            {phase === "member" && <Member t={t} />}
          </fieldset>
        </>
      )}
    </Section>
  )
}

const Busy = () => <LoaderCircle className={own.busy} size={16} strokeWidth={2} aria-hidden="true" />

// ------------------------------------------------------------- installing

function Setup({ t }: { t: TailscaleState }) {
  const [started, setStarted] = useState(false)
  const { data: job } = useTailscaleSetup(started)
  const running = started || job?.state === "running"
  const state = useRef(job?.state)
  useEffect(() => {
    if (state.current === "running" && job && job.state !== "running") {
      setStarted(false)
      void refresh()
    }
    state.current = job?.state
  }, [job])
  const start = () => {
    setStarted(true)
    api.tailscaleSetup().then(
      () => queryClient.invalidateQueries({ queryKey: keys.tailscaleSetup }),
      (e: unknown) => {
        setStarted(false)
        failure(`Nothing was installed. ${errorMessage(e)}`)
      }
    )
  }
  const failed = !running && job?.state === "failed"
  return (
    <div className={own.step}>
      <h3>{t.installed ? "Tailscale needs one more step" : "Tailscale is not on this Pi yet"}</h3>
      <p>
        {t.installed
          ? (t.error ?? "It is installed, but RackScreen may not change it yet.")
          : t.can_setup
            ? "RackScreen can install it. That takes a minute or two, and then you log in here."
            : "RackScreen may not install it by itself here."}
      </p>
      {t.can_setup ? (
        <Button loading={running} onClick={start}>
          {t.installed ? "Finish the setup" : "Install Tailscale"}
        </Button>
      ) : (
        <div className={own.command}>
          <p>Run this once on the Pi, over SSH. This page goes on by itself after that.</p>
          <code>{COMMAND}</code>
          <CopyButton value={COMMAND} label="Copy command" />
          <p className={styles.quiet}>
            After <code>sudo rackscreen install</code> it can be done with a button here.
          </p>
        </div>
      )}
      {running && job && job.log.length > 0 && (
        <p className={own.last} role="status">
          {job.log.at(-1)}
        </p>
      )}
      {failed && (
        <p className={styles.bad} role="alert">
          The setup did not work. {job.log.at(-1)}
        </p>
      )}
      {job && job.state !== "idle" && job.log.length > 0 && (
        <details className={styles.details}>
          <summary>What the Pi does</summary>
          <pre>{job.log.join("\n")}</pre>
        </details>
      )}
    </div>
  )
}

// ------------------------------------------------------------- logging in

const askSsh = () =>
  ask({
    title: "Allow SSH over Tailscale?",
    text: "The access rules of your Tailscale network then decide who may log in on this Pi, and as which user, root too. RackScreen does not check those rules, so look at them first, above all when you share the network with others.",
    go: "Allow SSH",
  })

function Login(props: { t: TailscaleState; waiting: boolean; onWait: (on: boolean) => void }) {
  const { t, waiting, onWait } = props
  const [name, setName] = useState("")
  const [ssh, setSsh] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState<"browser" | "key" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [keyError, setKeyError] = useState<string | null>(null)
  const key = useRef<HTMLInputElement>(null)
  const wrong = name !== "" && !/^[a-z0-9-]{1,63}$/.test(name)
  const link = url ?? (waiting ? t.auth_url : null)

  const logIn = async (auth_key?: string) => {
    setBusy(auth_key ? "key" : "browser")
    setError(null)
    setKeyError(null)
    try {
      const answer = await api.tailscaleLogin({
        ...(name ? { hostname: name } : {}),
        ssh,
        ...(auth_key ? { auth_key } : {}),
      })
      if (key.current) key.current.value = ""
      setUrl(answer.auth_url)
      onWait(true)
      void refresh()
    } catch (e) {
      const text = errorMessage(e).replace(/([^.?!])$/, "$1.")
      if (auth_key) setKeyError(text)
      else setError(text)
    } finally {
      setBusy(null)
    }
  }
  const withKey = (e: FormEvent) => {
    e.preventDefault()
    const value = key.current?.value.trim() ?? ""
    if (!/^tskey-[A-Za-z0-9_-]+$/.test(value)) return setKeyError("An auth key starts with tskey-.")
    void logIn(value)
  }

  if (waiting && link)
    return (
      <div className={own.scan}>
        <Qr text={link} label="QR code of the login at Tailscale" size={184} />
        <div className={own.step}>
          <h3>
            <Busy /> Log in at Tailscale
          </h3>
          <p>
            Open the login here, or scan the code with your phone. This page goes on by itself after that.
          </p>
          <div className={styles.actions}>
            <Button onClick={() => window.open(link, "_blank", "noopener")}>Open the login</Button>
            <CopyButton value={link} label="Copy the link" />
            <Button
              variant="ghost"
              onClick={() => {
                setUrl(null)
                onWait(false)
              }}
            >
              Start over
            </Button>
          </div>
        </div>
      </div>
    )
  if (waiting)
    return (
      <div className={own.step} role="status">
        <h3>
          <Busy /> The Pi connects
        </h3>
      </div>
    )
  return (
    <div className={own.login}>
      <div className={own.step}>
        <h3>Log in to put the Pi in your network</h3>
        <p>
          The Pi joins the account that you log in with. No account yet? The login makes one, free for
          personal use.
        </p>
        <Button loading={busy === "browser"} disabled={busy !== null || wrong} onClick={() => void logIn()}>
          Log in to Tailscale
        </Button>
        {error && (
          <p className={styles.bad} role="alert">
            Not logged in. {error}
          </p>
        )}
      </div>
      <div className={own.options}>
        <FormField
          label="Name of the Pi in the network"
          hint={`Empty: ${t.hostname}.`}
          error={wrong ? "Small letters, digits and dashes, 63 at most." : undefined}
        >
          {(control) => (
            <div className={field.shell}>
              <input
                {...control}
                value={name}
                placeholder={t.hostname}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
              />
            </div>
          )}
        </FormField>
        <SwitchRow
          label="Allow SSH over Tailscale"
          hint="Log in on the Pi without a key of its own. It can be changed later."
          checked={ssh}
          onChange={(on) => {
            if (!on) return setSsh(false)
            void askSsh().then((yes) => yes && setSsh(true))
          }}
        />
        <details className={styles.details}>
          <summary>Log in with an auth key</summary>
          <form className={styles.form} onSubmit={withKey}>
            <FormField
              label="Auth key"
              hint="It is used once, and not kept."
              error={keyError ? `Not logged in. ${keyError}` : undefined}
            >
              {({ id, ...control }) => (
                <PasswordField
                  {...control}
                  ref={key}
                  id={id}
                  label=""
                  placeholder="Paste the key"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore=""
                  onChange={() => setKeyError(null)}
                />
              )}
            </FormField>
            <div className={styles.actions}>
              <Button
                type="submit"
                variant="secondary"
                loading={busy === "key"}
                disabled={busy !== null || wrong}
              >
                Log in with the key
              </Button>
              <Outside href={KEYS}>Make a key</Outside>
            </div>
          </form>
        </details>
      </div>
    </div>
  )
}

// ------------------------------------------------------- in the network

function seen(d: TailscaleDevice): string {
  if (d.online) return "Online"
  const at = d.last_seen ? Date.parse(d.last_seen) : NaN
  const secs = piNow() - at / 1000
  if (!Number.isFinite(secs) || at <= 0) return "Offline"
  if (secs < 90) return "Seen just now"
  if (secs < 3600) return `Seen ${Math.round(secs / 60)} min ago`
  if (secs < 86_400) return `Seen ${Math.round(secs / 3600)} h ago`
  return `Seen ${count(Math.round(secs / 86_400), "day")} ago`
}
const SYSTEMS: Record<string, string> = {
  linux: "Linux",
  windows: "Windows",
  macos: "macOS",
  ios: "iOS",
  android: "Android",
}
const system = (os: string) => SYSTEMS[os.toLowerCase()] ?? os

/** How many devices are listed before the rest is folded away. */
const FEW = 6

function Member({ t }: { t: TailscaleState }) {
  const bind = useValue<string>("web.bind")
  const [busy, setBusy] = useState<"up" | "ssh" | "serve" | "out" | null>(null)
  const [wanted, setWanted] = useState(false)
  const [enable, setEnable] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const starting = t.backend_state === "Starting"
  const up = busy === "up" ? wanted : t.backend_state === "Running" || starting
  const me = t.self
  const peers = [...t.peers].sort((a, b) => Number(b.online) - Number(a.online))
  const online = peers.filter((p) => p.online).length
  /** One thing at a time; the switch that does it keeps the focus. */
  const other = (what: typeof busy) => busy !== null && busy !== what

  const act = async (
    what: NonNullable<typeof busy>,
    on: boolean,
    request: () => Promise<unknown>,
    done: string
  ) => {
    setBusy(what)
    setWanted(on)
    try {
      await request()
      notice(done)
    } catch (e) {
      failure(`Not changed. ${errorMessage(e)}`)
    } finally {
      await refresh()
      setBusy(null)
      void queryClient.invalidateQueries({ queryKey: keys.info })
      void queryClient.invalidateQueries({ queryKey: keys.system })
    }
  }
  /** This page came in over Tailscale itself. */
  const through = me?.ips.some((ip) => location.hostname.includes(ip)) || location.hostname === me?.dns_name
  const connect = async (on: boolean) => {
    if (!on && through) {
      const yes = await ask({
        title: "Disconnect Tailscale?",
        text: "You opened this page over Tailscale, so it goes away. Connecting again only works from your home network.",
        go: "Disconnect",
        danger: true,
      })
      if (!yes) return
    }
    await act(
      "up",
      on,
      on ? api.tailscaleUp : api.tailscaleDown,
      on ? "The Pi is on your Tailscale network" : "The Pi left your Tailscale network"
    )
  }
  const serve = async (on: boolean) => {
    if (!on && location.origin === t.serve.url) {
      const yes = await ask({
        title: "Stop sharing this page?",
        text: "You opened this page at the address that stops working. The other addresses still open it.",
        go: "Stop sharing",
      })
      if (!yes) return
    }
    setBusy("serve")
    setWanted(on)
    setEnable(null)
    setRefusal(null)
    try {
      const answer = await api.tailscaleServe(on)
      if (answer.enable_url) setEnable(answer.enable_url)
      else notice(on ? "This page has an HTTPS address" : "The HTTPS address is gone")
    } catch (e) {
      setRefusal(errorMessage(e))
    } finally {
      await refresh()
      setBusy(null)
    }
  }
  const logOut = async () => {
    const yes = await ask({
      title: "Log out of Tailscale?",
      text: `The Pi leaves your network${through ? ", and this page goes away, because you opened it over Tailscale" : ""}. To come back, somebody logs in here again.`,
      go: "Log out",
      danger: true,
    })
    if (yes) await act("out", false, api.tailscaleLogout, "The Pi logged out of Tailscale")
  }

  return (
    <>
      {t.health.length > 0 && (
        <div className={styles.warning} role="status">
          <CircleAlert size={16} strokeWidth={2} aria-hidden="true" />
          <span>Tailscale says: {t.health.join(" ")}</span>
        </div>
      )}
      <div className={own.map} data-off={!up || undefined}>
        <div className={own.me}>
          <h3>{me ? deviceName(me) : t.hostname}</h3>
          <p>
            {starting && busy !== "up" ? "Connecting" : up ? "This Pi, connected" : "This Pi, not connected"}
          </p>
          <dl className={styles.facts}>
            {me?.dns_name && <Fact name="Name" value={me.dns_name} />}
            {me?.ips.map((ip) => (
              <Fact key={ip} name={ip.includes(":") ? "IPv6" : "IPv4"} value={ip} />
            ))}
            {t.tailnet && (
              <div>
                <dt>Network</dt>
                <dd>{t.tailnet}</dd>
              </div>
            )}
            {t.user && t.user.login !== t.tailnet && (
              <div>
                <dt>Account</dt>
                <dd>{t.user.login}</dd>
              </div>
            )}
            {t.version && (
              <div>
                <dt>Version</dt>
                <dd>{t.version}</dd>
              </div>
            )}
          </dl>
        </div>
        <div className={own.others}>
          {peers.length === 0 ? (
            <p className={own.alone}>
              No other device yet. Install Tailscale on your phone or laptop, and log in with the same
              account. <Outside href="https://tailscale.com/download">Get Tailscale</Outside>
            </p>
          ) : (
            <>
              <h3>
                {up
                  ? `${online} of ${count(peers.length, "other device")} online`
                  : count(peers.length, "other device")}
              </h3>
              <ul>
                {(all ? peers : peers.slice(0, FEW)).map((p) => (
                  <li key={p.dns_name || p.hostname} data-on={(p.online && up) || undefined}>
                    <b>{deviceName(p)}</b>
                    <span>
                      {system(p.os)}
                      {p.exit_node && ", exit node"}
                    </span>
                    {up && <small>{seen(p)}</small>}
                  </li>
                ))}
              </ul>
              {peers.length > FEW && (
                <button type="button" className={styles.link} onClick={() => setAll(!all)}>
                  {all ? "Show fewer" : `Show all ${peers.length}`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <div className={own.switches}>
        <SwitchRow
          label="Connected"
          hint="Off leaves the network for now. The Pi stays logged in."
          checked={up}
          disabled={other("up")}
          onChange={(on) => busy === null && void connect(on)}
        />
        <div>
          <SwitchRow
            label="An address with HTTPS"
            hint={
              t.serve.url ? (
                <>
                  <a href={t.serve.url} target="_blank" rel="noreferrer">
                    {t.serve.url.replace("https://", "")}
                  </a>
                </>
              ) : (
                "Only for the devices in your network."
              )
            }
            checked={busy === "serve" ? wanted : t.serve.on}
            disabled={other("serve")}
            onChange={(on) => busy === null && void serve(on)}
          />
          {enable && (
            <p className={own.note} role="alert">
              HTTPS is off in your Tailscale network. <Outside href={enable}>Turn it on there</Outside>, then
              try again here.
            </p>
          )}
          {refusal && (
            <p className={own.note} role="alert">
              {refusal.startsWith("web.bind") ? (
                <>
                  Tailscale can only share a page that listens on every network, and this one listens on{" "}
                  {bind}. <Link to="/settings/advanced/configuration#web-bind">Change the web address</Link>
                </>
              ) : (
                <Coded text={refusal} />
              )}
            </p>
          )}
        </div>
        <SwitchRow
          label="SSH over Tailscale"
          hint={
            <>
              Your <Outside href={RULES}>access rules</Outside> decide who may log in on the Pi.
            </>
          }
          checked={busy === "ssh" ? wanted : t.ssh}
          disabled={other("ssh")}
          onChange={(on) => {
            if (busy !== null) return
            void (async () => {
              if (on && !(await askSsh())) return
              await act(
                "ssh",
                on,
                () => api.tailscaleSsh(on),
                on ? "SSH over Tailscale is on" : "SSH over Tailscale is off"
              )
            })()
          }}
        />
      </div>
      <div className={styles.actions}>
        <Button variant="secondary" loading={busy === "out"} onClick={() => void logOut()}>
          Log out of Tailscale
        </Button>
        <Outside href={ADMIN}>Admin console</Outside>
      </div>
    </>
  )
}

function Fact({ name, value }: { name: string; value: string }): ReactNode {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value}</dd>
      <CopyButton iconOnly variant="plain" value={value} label={`Copy ${value}`} />
    </div>
  )
}
