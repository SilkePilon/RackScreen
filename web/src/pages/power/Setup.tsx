import { useState, type ReactNode } from "react"
import { ChevronDown, CircleAlert, CircleCheck } from "lucide-react"
import { Link, useLocation } from "react-router"

import { Button } from "@/components/arc/button/button"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { ask } from "@/components/Ask"
import { api, ApiError, errorMessage, piNow } from "@/data/api"
import { notice } from "@/data/changes"
import { usePowerSetup } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import { count, duration, exact } from "@/data/words"
import { Secretive } from "./Connect"
import { refresh, running, useLive } from "./live"
import { signalled } from "./say"
import styles from "./Power.module.css"

const TOKEN =
  "kubectl -n kube-system get secret rackscreen-power-token -o jsonpath='{.data.token}' | base64 -d"

/** Everything that has to be right before the shutdown can be trusted. What is not right is open. */
export function Setup() {
  const { status, course } = useLive()
  const { data: setup } = usePowerSetup()
  const {
    nut_setup,
    nut_drift = [],
    nut_applied,
    shutdowncmd,
    service_account,
    k8s_error,
    token,
  } = status?.setup ?? {}
  const hosts = status?.hosts ?? []
  const ready = hosts.filter((h) => h.connected).length
  const refusedTo = service_account?.filter(([, ok]) => !ok).map(([what]) => what) ?? []
  const heard = status?.nut_ok === true
  const leaving = signalled(status, course)
  const nut = heard && nut_setup === true && nut_drift.length === 0
  const access = service_account != null && refusedTo.length === 0

  const checks: { id: string; title: string; ok: boolean; text: string; body: ReactNode }[] = [
    {
      id: "password",
      title: "Password on this page",
      ok: setup?.password_set === true,
      text: setup?.password_set
        ? "Only someone who logs in can arm or start a shutdown."
        : "Without one the shutdown cannot be armed or tested.",
      body: (
        <Link to="/settings#web-password">
          {setup?.password_set ? "Change the password" : "Set a password"}
        </Link>
      ),
    },
    {
      id: "nut",
      title: "NUT on this Pi",
      ok: nut,
      text: !nut_setup
        ? "NUT reads the UPS and tells the machines to power off. RackScreen can set it up."
        : nut_drift.length
          ? `${count(nut_drift.length, "setting")} changed since NUT was set up, and ${nut_drift.length === 1 ? "is" : "are"} not used yet.`
          : heard
            ? "It has the settings of this page."
            : "It is set up, but it does not answer. Check that the UPS is plugged into this Pi.",
      body: <NutSetup done={nut_setup === true} />,
    },
    {
      id: "last-step",
      title: "The last step of this Pi",
      ok: shutdowncmd === true,
      text: shutdowncmd
        ? "This Pi waits for the machines before it powers off."
        : "This Pi would power off without waiting for the machines. Setting up NUT repairs this.",
      body: nut_applied && <Applied />,
    },
    {
      id: "machines",
      title: "Machines",
      ok: heard && hosts.length > 0 && (leaving || ready === hosts.length),
      text: !hosts.length
        ? "None is known yet."
        : !heard
          ? "Not known while NUT does not answer."
          : leaving
            ? "They are powering off."
            : `${ready} of ${hosts.length} listen to this Pi.`,
      body: <Link to="#power-machines">Go to the machines</Link>,
    },
    {
      id: "cluster",
      title: "Access to the cluster",
      ok: access,
      text: access
        ? "RackScreen may stop the apps and start them again."
        : k8s_error
          ? `The cluster says: ${k8s_error}`
          : refusedTo.length
            ? `RackScreen may not do everything it needs: ${refusedTo.join(", ")}.`
            : token
              ? "Checking what RackScreen may do."
              : "RackScreen needs a token to stop the apps before the machines power off.",
      body: <Cluster manifest={setup?.manifest ?? null} />,
    },
  ]
  const left = checks.filter((c) => !c.ok).length
  return (
    <section className={styles.section} aria-labelledby="setup">
      <h2 id="setup">Setup</h2>
      <p className={styles.about}>
        {!status
          ? "What is set up is not known while there is no contact with the UPS page of the Pi."
          : left === 0
            ? "Everything is set up."
            : `${count(left, "thing")} left to set up.`}
      </p>
      <ul className={styles.checks}>
        {checks.map((c) => (
          <Check key={c.id} {...c} known={status !== null} />
        ))}
      </ul>
    </section>
  )
}

function Check(props: {
  id: string
  title: string
  ok: boolean
  known: boolean
  text: string
  body: ReactNode
}) {
  const { id, title, ok, known, text, body } = props
  const { hash, key } = useLocation()
  const [pick, setPick] = useState<{ key: string; open: boolean } | null>(null)
  const open = pick?.key === key ? pick.open : hash === `#setup-${id}`
  const Mark = ok ? CircleCheck : CircleAlert
  return (
    <li id={`setup-${id}`} data-ok={ok || undefined}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          disabled={!body}
          onClick={() => setPick({ key, open: !open })}
        >
          <Mark size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>
            <b>
              {title}
              <span className="sr-only">{known ? (ok ? ", done" : ", not done") : ""}</span>
            </b>
            <small>{known ? text : "Not known"}</small>
          </span>
          {body && <ChevronDown size={18} strokeWidth={1.75} aria-hidden="true" />}
        </button>
      </h3>
      {open && body && <div>{body}</div>}
    </li>
  )
}

function Applied() {
  const applied = useLive().status?.setup.nut_applied
  if (!applied) return null
  const days = Math.max(0, piNow() - applied.unix)
  return (
    <dl className={styles.values}>
      <div>
        <dt>Low battery</dt>
        <dd>
          Below {exact(applied.failsafe_runtime_secs)} or {applied.failsafe_charge_pct}%
        </dd>
      </div>
      <div>
        <dt>UPS switches off after</dt>
        <dd>{exact(applied.offdelay_secs)}</dd>
      </div>
      <div>
        <dt>UPS name</dt>
        <dd>{applied.ups}</dd>
      </div>
      <div>
        <dt>Set up</dt>
        <dd>
          {days < 60
            ? "Just now"
            : days < 172_800
              ? `${duration(days)} ago`
              : `${Math.floor(days / 86_400)} days ago`}
        </dd>
      </div>
      <div>
        <dt>Command for the last step</dt>
        <dd>{applied.shutdowncmd}</dd>
      </div>
    </dl>
  )
}

function NutSetup({ done }: { done: boolean }) {
  const { status, course } = useLive()
  const { data: setup } = usePowerSetup()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; log: string[] } | null>(null)
  const drift = status?.setup.nut_drift ?? []
  const run = async () => {
    if (
      (course.out || running(course)) &&
      !(await ask({
        title: "Set up NUT during the outage?",
        text: "NUT restarts, and for a few seconds the machines do not hear the UPS. Better wait until the power is back.",
        go: "Set up NUT",
        danger: true,
      }))
    )
      return
    setBusy(true)
    setResult(null)
    try {
      setResult(await api.nutSetup())
    } catch (e) {
      setResult({ ok: false, log: [errorMessage(e)] })
    } finally {
      setBusy(false)
      void refresh()
      void queryClient.invalidateQueries({ queryKey: keys.powerSetup })
    }
  }
  return (
    <>
      {drift.length > 0 && (
        <ul className={styles.drift}>
          {drift.map((line) => {
            const [what, was, now] = line.split(/: | → /)
            return <li key={line}>{now ? `${what} is ${was} in NUT and ${now} here` : line}</li>
          })}
        </ul>
      )}
      <Applied />
      <p className={styles.quiet}>
        Writes the files of NUT on this Pi, makes a password for the machines, and restarts NUT. That takes up
        to a minute.
      </p>
      <Button
        variant={done && !drift.length ? "secondary" : "primary"}
        loading={busy}
        disabled={setup?.password_set === false}
        onClick={() => void run()}
      >
        {!done ? "Set up NUT" : drift.length ? "Apply the changes" : "Set up NUT again"}
      </Button>
      {setup?.password_set === false && (
        <p className={styles.quiet}>
          This needs a password on this page. <Link to="/settings#web-password">Set a password</Link>
        </p>
      )}
      {result && (
        <div className={styles.result} role="status">
          <b>{result.ok ? "NUT is set up" : "NUT is not set up"}</b>
          <ul>
            {result.log.map((line, i) => (
              <li key={i}>{setup?.password ? line.replaceAll(setup.password, "••••") : line}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

function Cluster({ manifest }: { manifest: string | null }) {
  const { status } = useLive()
  const { data: setup } = usePowerSetup()
  const [token, setToken] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const locked = setup?.password_set === false
  const save = async () => {
    const text = token.trim()
    if (!text || /\s/.test(text)) return setError("Paste the token as one line, without spaces.")
    setBusy(true)
    try {
      await api.powerToken(text)
      setToken("")
      setError(null)
      notice("The token is saved")
      void refresh()
    } catch (e) {
      setError(
        e instanceof ApiError && !e.unreachable
          ? `Not saved. ${errorMessage(e)}`
          : "Not saved: RackScreen does not answer."
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <ol className={styles.steps}>
      <li>
        <p>Save this as rackscreen-power.yaml and run kubectl apply -f rackscreen-power.yaml.</p>
        {manifest && <Secretive label="Manifest for the cluster" text={manifest} secret={null} />}
      </li>
      <li>
        <p>Get the token of that account.</p>
        <Secretive label="Command for the token" text={TOKEN} secret={null} />
      </li>
      <li>
        <p>
          {status?.setup.token
            ? "A token is saved. Paste another one to replace it."
            : "Paste the token here."}
        </p>
        <form
          className={styles.token}
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <PasswordField
            label="Token"
            value={token}
            disabled={locked}
            autoComplete="new-password"
            spellCheck={false}
            data-1p-ignore=""
            aria-invalid={error ? true : undefined}
            messages={{ showPassword: "Show the token", hidePassword: "Hide the token" }}
            onChange={(e) => {
              setToken(e.target.value)
              setError(null)
            }}
          />
          <Button type="submit" loading={busy} disabled={locked || !token.trim()}>
            Save the token
          </Button>
        </form>
        {error && (
          <p className={styles.warning} data-tone="bad" role="alert">
            {error}
          </p>
        )}
        {locked && (
          <p className={styles.quiet}>
            This needs a password on this page. <Link to="/settings#web-password">Set a password</Link>
          </p>
        )}
      </li>
    </ol>
  )
}
