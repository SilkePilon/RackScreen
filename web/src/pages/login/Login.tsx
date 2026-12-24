import { useRef, useState, type FormEvent } from "react"

import { Button } from "@/components/arc/button/button"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { Faces } from "@/components/States/States"
import { ThemeSwitch } from "@/components/ThemeSwitch/ThemeSwitch"
import { api, ApiError, errorMessage } from "@/data/api"
import { queryClient } from "@/data/query-client"
import { loggedIn, loginExpected } from "@/data/restart"
import styles from "./Login.module.css"

function reason(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) return "That is not the password. Try again."
  const text = errorMessage(e)
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`
}

export default function Login() {
  const field = useRef<HTMLInputElement>(null)
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [expected] = useState(loginExpected)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await api.login(password)
      loggedIn()
      await queryClient.invalidateQueries()
    } catch (e) {
      setError(reason(e))
      setBusy(false)
      field.current?.focus()
      field.current?.select()
    }
  }

  return (
    <main className={styles.login}>
      <title>Log in · RackScreen</title>
      <ThemeSwitch />
      <form className={styles.form} onSubmit={submit}>
        <Faces />
        <h1>Log in to RackScreen</h1>
        {expected && <p className={styles.why}>RackScreen restarted, so everyone has to log in again.</p>}
        <PasswordField
          ref={field}
          label="Password"
          autoComplete="current-password"
          autoFocus
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby="login-error"
        />
        <p id="login-error" className={styles.error} role="alert">
          {error}
        </p>
        <Button type="submit" loading={busy}>
          Log in
        </Button>
      </form>
    </main>
  )
}
