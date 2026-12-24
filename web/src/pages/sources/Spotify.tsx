import { useEffect, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Check, RotateCw } from "lucide-react"

import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { FormField } from "@/components/arc/form-field/form-field"
import { Skeleton } from "@/components/arc/skeleton/skeleton"
import { Outside } from "@/components/Field/Field"
import { useMedia } from "@/app/media"
import { api, errorMessage } from "@/data/api"
import { sourceInfo } from "@/data/catalog"
import { change, configNow, failure, notice } from "@/data/changes"
import { useSpotify } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import type { SettingPath } from "@/data/settings"
import { Field } from "./Field"
import { pastedProblem, spotifyRefusal } from "./login"
import field from "@/components/Field/Field.module.css"
import styles from "./Login.module.css"

const REDIRECT = "http://127.0.0.1:8888/callback"

const askAgain = () =>
  Promise.all([keys.spotify, keys.sources].map((queryKey) => queryClient.invalidateQueries({ queryKey })))

/** A login link is for one client ID. */
export function newClientId() {
  void queryClient.resetQueries({ queryKey: keys.spotifyLogin })
  void askAgain()
}

const [CLIENT_ID] = sourceInfo("spotify").fields

export function Step({ n, title, done, children }: StepProps) {
  return (
    <li className={styles.step} data-done={done || undefined}>
      <span aria-hidden="true">{done ? <Check size={14} strokeWidth={2.5} /> : n}</span>
      <div>
        <h4>{title}</h4>
        {children}
      </div>
    </li>
  )
}
interface StepProps {
  n: number
  title: string
  done?: boolean
  children?: ReactNode
}

/** The app at Spotify, the login, and the address that comes back from it. */
interface Props {
  asked: boolean
  /** The client ID is above, with the problem. */
  omit: SettingPath | null
  onTry: () => void
}
export function SpotifySettings({ asked, omit, onTry }: Props) {
  const { data, isError } = useSpotify()
  const id = omit !== CLIENT_ID.path && (
    <Field
      field={CLIENT_ID}
      asked={asked}
      needed={data?.enabled}
      onSaved={() => {
        newClientId()
        onTry()
      }}
    />
  )
  // the field stands in a step later, so nobody types in it before
  if (!data) return isError ? id : <Skeleton lines={3} />
  if (data.logged_in)
    return (
      <>
        <SpotifyAccount status={data.status} />
        {id}
      </>
    )
  return (
    <ol className={styles.steps}>
      <Step n={1} title="Make an app at Spotify" done={data.client_id_set}>
        {!data.client_id_set && (
          <>
            <p>
              Log in to the{" "}
              <Outside href="https://developer.spotify.com/dashboard">Spotify dashboard</Outside> and choose
              Create app. Any name will do. Tick Web API, and give it this redirect URI:
            </p>
            <p className={styles.copy}>
              <code>{REDIRECT}</code>
              <CopyButton value={REDIRECT} label="Copy the redirect URI" iconOnly variant="plain" />
            </p>
          </>
        )}
        {id}
      </Step>
      {data.client_id_set ? (
        <SpotifyLogin first={2} onDone={onTry} />
      ) : (
        <>
          <Step n={2} title="Log in to Spotify" />
          <Step n={3} title="Paste the address" />
        </>
      )}
    </ol>
  )
}

export function SpotifyAccount({ status }: { status: string }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className={styles.account}>
      <p>{status}</p>
      <Button
        size="sm"
        variant="secondary"
        loading={busy}
        onClick={() => {
          setBusy(true)
          api
            .spotifyLogout()
            .then(askAgain)
            .then(
              () => notice("Logged out of Spotify"),
              (e: unknown) => failure(errorMessage(e))
            )
            .finally(() => setBusy(false))
        }}
      >
        Log out
      </Button>
    </div>
  )
}

/** Two steps: allow it on any device, and bring back the address that the browser ends at. */
export function SpotifyLogin({ first = 1, onDone }: { first?: number; onDone: () => void }) {
  const login = useQuery({
    queryKey: keys.spotifyLogin,
    queryFn: api.spotifyLogin,
    staleTime: Infinity,
    refetchOnMount: "always",
    retry: false,
  })
  const [old, setOld] = useState(0)
  const { data, dataUpdatedAt } = login
  useEffect(() => {
    if (!data) return
    // the Pi gives the same link again while it works, so it can be older than this page
    const left = data.expires_in * 1000 - (Date.now() - dataUpdatedAt)
    const timer = setTimeout(() => setOld(dataUpdatedAt), left)
    return () => clearTimeout(timer)
  }, [data, dataUpdatedAt])
  const expired = old === dataUpdatedAt && !!data
  /** A phone cannot scan its own screen. */
  const phone = useMedia("(max-width: 640px)")
  const url = data?.url
  const qr = useQuery({
    queryKey: [...keys.spotifyLogin, "qr", url],
    queryFn: async () => {
      const { toString } = await import("qrcode")
      const svg = await toString(url!, { type: "svg", margin: 0, errorCorrectionLevel: "L" })
      return `data:image/svg+xml,${encodeURIComponent(svg)}`
    },
    enabled: !!url && !phone,
    staleTime: Infinity,
  })

  const renew = (label: string) => (
    <Button size="sm" loading={login.isFetching} onClick={() => void login.refetch()}>
      <RotateCw size={14} strokeWidth={2} aria-hidden="true" />
      {label}
    </Button>
  )

  return (
    <>
      <Step n={first} title="Log in to Spotify">
        <p>
          {phone
            ? "Open the page, log in, and choose Agree."
            : "Scan the code with your phone, or open the page here, and choose Agree."}
        </p>
        {login.isError ? (
          <div className={styles.failed} role="alert">
            <p>{spotifyRefusal(errorMessage(login.error)).text}</p>
            <Button size="sm" variant="secondary" onClick={() => void login.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <div className={styles.scan}>
            {!phone && (
              <div className={styles.qr} data-old={expired || undefined}>
                {qr.data ? (
                  <img src={qr.data} alt="QR code of the Spotify login" width={148} height={148} />
                ) : (
                  <Skeleton lines={1} />
                )}
                {expired && renew("New code")}
              </div>
            )}
            <div>
              {expired ? (
                <>
                  <p role="status">
                    This {phone ? "link" : "code"} is older than 10 minutes and does not work any more.
                  </p>
                  {phone && renew("New link")}
                </>
              ) : (
                <>
                  <Button
                    variant="secondary"
                    disabled={!url}
                    onClick={() => window.open(url, "_blank", "noopener,noreferrer")}
                  >
                    Open Spotify
                  </Button>
                  <CopyButton value={url ?? ""} label="Copy the link" variant="plain" disabled={!url} />
                </>
              )}
            </div>
          </div>
        )}
      </Step>
      <Step n={first + 1} title="Paste the address">
        <p>
          The page after that does not load. That is right. Copy the whole address from the top of the browser
          and paste it here.
        </p>
        <Paste onOver={() => void login.refetch()} onDone={onDone} />
      </Step>
    </>
  )
}

function Paste({ onOver, onDone }: { onOver: () => void; onDone: () => void }) {
  const [text, setText] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const finish = async (pasted: string) => {
    const problem = pastedProblem(pasted)
    if (problem) return setError(problem)
    setBusy(true)
    setError(null)
    try {
      await api.spotifyCallback(pasted.trim())
      setText("")
      if (configNow().config.spotify.enabled) notice("Logged in to Spotify")
      else await change({ text: "Spotify connected", set: { "spotify.enabled": true } })
      onDone()
      await askAgain()
    } catch (e) {
      const refusal = spotifyRefusal(errorMessage(e))
      setError(refusal.text)
      if (refusal.over) {
        setText("")
        onOver()
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <FormField label="Address from the browser" error={error || undefined}>
      {(control) => (
        <div className={styles.withButton}>
          <div className={field.shell}>
            <input
              {...control}
              value={text}
              placeholder={`${REDIRECT}?code=…`}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => {
                setText(e.target.value)
                setError(null)
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return
                e.preventDefault()
                void finish(text)
              }}
            />
          </div>
          <Button loading={busy} onClick={() => void finish(text)}>
            Finish
          </Button>
        </div>
      )}
    </FormField>
  )
}
