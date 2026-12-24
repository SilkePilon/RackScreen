import { useState } from "react"
import { Check, RotateCw } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { FormField } from "@/components/arc/form-field/form-field"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { Anchor, Choice } from "@/components/Field/Field"
import { api, errorMessage } from "@/data/api"
import { sourceInfo } from "@/data/catalog"
import { change, configNow, failure, notice, useValue } from "@/data/changes"
import { useBambu, useBambuPrinters } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { BambuCfg, BambuMode, BambuPrinter, BambuState } from "@/data/types"
import type { SettingPath } from "@/data/settings"
import { Field } from "./Field"
import { bambuRefusal, codeIn, daysLeft } from "./login"
import field from "@/components/Field/Field.module.css"
import styles from "./Login.module.css"

const fields = sourceInfo("bambu").fields
const of = (path: string) => fields.find((f) => f.path === path)!
const LAN = ["bambu.host", "bambu.serial", "bambu.access_code"].map(of)

const store = (state: BambuState) => queryClient.setQueryData(keys.bambu, state)
const askSources = () => queryClient.invalidateQueries({ queryKey: keys.sources })

function connectPrinter(serial: string, name: string) {
  const { mode, enabled } = configNow().config.bambu
  return change({
    text: mode === "cloud" && enabled ? `The rack follows ${name}` : `${name} connected`,
    set: { "bambu.serial": serial, "bambu.mode": "cloud", "bambu.enabled": true },
  })
}

interface Props {
  view: BambuMode
  onView: (view: BambuMode) => void
  asked: boolean
  /** A setting that is above, with the problem. */
  omit: SettingPath | null
  /** The login is above, with the problem. */
  bare: boolean
  onTry: () => void
}

/** The printer through a Bambu Lab account, or straight over the network. */
export function BambuSettings({ view, onView, asked, omit, bare, onTry }: Props) {
  const { data } = useBambu()
  const { enabled, mode } = useValue<BambuCfg>("bambu")
  const needed = enabled && mode === view
  return (
    <>
      <Anchor path="bambu.mode">
        <Choice
          label={of("bambu.mode").label}
          options={of("bambu.mode").options!.map((o) => ({ ...o, value: String(o.value) }))}
          value={view}
          onChange={(v) => onView(v as BambuMode)}
          hint={
            view === "cloud"
              ? "With your Bambu Lab account. Nothing to change on the printer."
              : "Straight to the printer. It needs LAN only mode and Developer Mode, both under Settings, WLAN."
          }
        />
      </Anchor>
      {view === "lan" ? (
        LAN.filter((f) => f.path !== omit).map((f) => (
          <Field key={f.path} field={f} needed={needed} asked={asked} onSaved={onTry} />
        ))
      ) : data?.logged_in ? (
        <>
          <Anchor path="bambu.region">
            <Account state={data} />
          </Anchor>
          <Printers onTry={onTry} omit={omit} />
        </>
      ) : bare ? (
        <Field field={of("bambu.serial")} needed onSaved={onTry} />
      ) : (
        <Anchor path={["bambu.enabled", "bambu.serial"]}>
          <BambuLogin onDone={onTry} />
        </Anchor>
      )}
    </>
  )
}

function Account({ state }: { state: BambuState }) {
  const [busy, setBusy] = useState(false)
  const [now] = useState(() => Date.now() / 1000)
  const days = state.expires_at === null ? null : daysLeft(state.expires_at, now)
  return (
    <div className={styles.account}>
      <div>
        <p>{state.status}</p>
        {days !== null && (
          <small>
            {days > 1 ? `The login lasts ${days} more days.` : "The login ends today or tomorrow."}
          </small>
        )}
      </div>
      <Button
        size="sm"
        variant="secondary"
        loading={busy}
        onClick={() => {
          setBusy(true)
          api
            .bambuLogout()
            .then((next) => {
              store(next)
              notice("Logged out of Bambu Lab")
              return askSources()
            })
            .catch((e: unknown) => failure(errorMessage(e)))
            .finally(() => setBusy(false))
        }}
      >
        Log out
      </Button>
    </div>
  )
}

/** The printers of the account, to pick the one for the rack. */
function Printers({ onTry, omit }: Pick<Props, "onTry" | "omit">) {
  const list = useBambuPrinters(true)
  const serial = useValue<string>("bambu.serial")
  const mode = useValue<BambuMode>("bambu.mode")
  const enabled = useValue<boolean>("bambu.enabled")
  const again = (
    <Button size="sm" variant="ghost" loading={list.isFetching} onClick={() => void list.refetch()}>
      <RotateCw size={14} strokeWidth={2} aria-hidden="true" />
      Look again
    </Button>
  )
  const known = list.data?.printers
  const chosen = known?.some((p) => p.serial === serial)
  const pick = (p: BambuPrinter) => void connectPrinter(p.serial, p.name).then(onTry, () => {})
  return (
    <div className={styles.printers} role="group" aria-label="Printer">
      <div>
        <h4>Printer</h4>
        {again}
      </div>
      {list.isPending ? (
        <Skeleton lines={2} />
      ) : list.isError ? (
        <p role="alert">{bambuRefusal(errorMessage(list.error)).text}</p>
      ) : known!.length === 0 ? (
        <p>This account has no printer yet. Add it in the Bambu Handy app, and look again.</p>
      ) : (
        <>
          {serial && !chosen && <p>The printer with number {serial} is not on this account. Choose one.</p>}
          <ul>
            {known!.map((p) => {
              const on = p.serial === serial && enabled && mode === "cloud"
              return (
                <li key={p.serial}>
                  <button type="button" aria-pressed={on} onClick={() => !on && pick(p)}>
                    <span>
                      <b>{p.name || p.model}</b>
                      <small>
                        {[p.name !== p.model && p.model, p.online ? "Online" : "Offline"]
                          .filter(Boolean)
                          .join(", ")}
                      </small>
                    </span>
                    {on && <Check size={18} strokeWidth={2} aria-hidden="true" />}
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {omit !== "bambu.serial" && <Field field={of("bambu.serial")} needed={enabled} onSaved={onTry} />}
    </div>
  )
}

/** Email and password, and then the code that Bambu Lab wants to see. */
export function BambuLogin({ onDone }: { onDone: () => void }) {
  const { data } = useBambu()
  const [account, setAccount] = useState("")
  const [over, setOver] = useState<string | null>(null)
  if (!data) return <Skeleton lines={3} />
  const loggedIn = async (state: BambuState) => {
    store(state)
    onDone()
    const [first, ...more] = await queryClient
      .fetchQuery({ queryKey: keys.bambuPrinters, queryFn: api.bambuPrinters, staleTime: 0 })
      .then(
        (r) => r.printers,
        () => []
      )
    const { serial, enabled, mode } = configNow().config.bambu
    if (first && !more.length && !(enabled && mode === "cloud" && serial === first.serial))
      await connectPrinter(first.serial, first.name || first.model)
    else notice("Logged in to Bambu Lab")
    await askSources()
  }
  if (data.pending)
    return (
      <CodeForm
        key={data.pending}
        kind={data.pending}
        account={account}
        onIn={loggedIn}
        onOver={(text) => {
          setOver(text)
          store({ ...data, pending: null })
        }}
      />
    )
  const lapsed = /expired|refused/.test(data.status) ? "Your login ended. Log in again." : null
  return (
    <PasswordForm
      account={account}
      onAccount={setAccount}
      note={over ?? lapsed}
      onIn={loggedIn}
      onCode={(pending) => {
        setOver(null)
        store({ ...data, pending })
      }}
    />
  )
}

interface PasswordFormProps {
  account: string
  onAccount: (account: string) => void
  /** Why this is here again. */
  note: string | null
  onIn: (state: BambuState) => Promise<void>
  onCode: (kind: "code" | "tfa") => void
}
function PasswordForm({ account, onAccount, note, onIn, onCode }: PasswordFormProps) {
  const region = useValue<BambuCfg["region"]>("bambu.region")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy) return
    if (!account.trim() || !password) return setError("Fill in your email address and your password.")
    setBusy(true)
    setError(null)
    try {
      const answer = await api.bambuLogin(account.trim(), password, region)
      setPassword("")
      if ("needs" in answer) onCode(answer.needs)
      else await onIn(answer)
    } catch (e) {
      setError(bambuRefusal(errorMessage(e)).text)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        void submit()
      }}
    >
      {note && (
        <p className={styles.note} role="status">
          {note}
        </p>
      )}
      <Field field={of("bambu.region")} />
      <FormField label="Email address" className={field.bare}>
        <input
          type="email"
          value={account}
          autoComplete="username"
          onChange={(e) => {
            onAccount(e.target.value)
            setError(null)
          }}
        />
      </FormField>
      <FormField
        label="Password"
        error={error || undefined}
        hint="It goes to Bambu Lab once, and is not kept. Do you log in with Google or Apple? Set a password at bambulab.com first."
      >
        {({ id, ...control }) => (
          <PasswordField
            {...control}
            id={id}
            label=""
            value={password}
            autoComplete="current-password"
            onChange={(e) => {
              setPassword(e.target.value)
              setError(null)
            }}
          />
        )}
      </FormField>
      <div className={styles.actions}>
        <Button type="submit" loading={busy}>
          Log in
        </Button>
        {busy && <small role="status">Bambu Lab can take up to 20 seconds.</small>}
      </div>
    </form>
  )
}

interface CodeFormProps {
  kind: "code" | "tfa"
  account: string
  onIn: (state: BambuState) => Promise<void>
  /** The login has to start again, and why. */
  onOver: (text: string | null) => void
}
function CodeForm({ kind, account, onIn, onOver }: CodeFormProps) {
  const [code, setCode] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<"send" | "resend" | null>(null)
  const [sent, setSent] = useState(false)
  const run = async (what: "send" | "resend", ask: () => Promise<void>) => {
    if (busy) return
    setBusy(what)
    setError(null)
    setSent(false)
    try {
      await ask()
    } catch (e) {
      const refusal = bambuRefusal(errorMessage(e))
      setCode("")
      if (refusal.over) return onOver(refusal.text)
      setError(refusal.text)
    } finally {
      setBusy(null)
    }
  }
  const submit = () => {
    const digits = codeIn(code)
    if (!digits) return setError("Fill in the code.")
    void run("send", async () => onIn(await api.bambuCode(digits)))
  }
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        submit()
      }}
    >
      <FormField
        label={kind === "tfa" ? "Code from your authenticator app" : "Code from the email"}
        error={error || undefined}
        success={sent ? "A new code is on its way." : undefined}
        hint={
          kind === "tfa"
            ? "It changes every half minute."
            : `Bambu Lab sent it to ${account || "your email address"}. Look in the spam folder too.`
        }
      >
        {(control) => (
          <div className={styles.withButton}>
            <div className={field.shell}>
              <input
                {...control}
                className={styles.code}
                value={code}
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={12}
                onChange={(e) => {
                  setCode(e.target.value)
                  setError(null)
                }}
              />
            </div>
            <Button type="submit" loading={busy === "send"}>
              Continue
            </Button>
          </div>
        )}
      </FormField>
      <div className={styles.actions}>
        {kind === "code" && (
          <Button
            size="sm"
            variant="secondary"
            loading={busy === "resend"}
            onClick={() =>
              void run("resend", async () => {
                await api.bambuResend()
                setSent(true)
              })
            }
          >
            Send a new code
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            void api.bambuLogout().catch(() => {})
            onOver(null)
          }}
        >
          Start over
        </Button>
      </div>
    </form>
  )
}
