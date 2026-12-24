import { useState, type FormEvent } from "react"

import { Button } from "@/components/arc/button/button"
import { PasswordField } from "@/components/arc/password-field/password-field"
import { api, errorMessage } from "@/data/api"
import { queryClient } from "@/data/query-client"
import styles from "./Login.module.css"

export default function Login() {
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.login(password)
      await queryClient.invalidateQueries()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <main className={styles.login}>
      <title>Log in · RackScreen</title>
      <form onSubmit={submit}>
        <h1>Log in to RackScreen</h1>
        <PasswordField
          label="Password"
          autoComplete="current-password"
          autoFocus
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby="login-error"
        />
        <p id="login-error" role="alert">
          {error}
        </p>
        <Button type="submit" loading={busy}>
          Log in
        </Button>
      </form>
    </main>
  )
}
