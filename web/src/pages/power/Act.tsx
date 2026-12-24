import { useRef, useState, type ReactNode } from "react"
import { Link } from "react-router"

import { Button } from "@/components/arc/button/button"
import { Dialog, DialogClose, DialogContent } from "@/components/arc/dialog/dialog"
import { FormField } from "@/components/arc/form-field/form-field"
import { usePowerSetup } from "@/data/queries"
import type { PowerAction } from "@/data/types"
import { list } from "@/data/words"
import { act, running, useLive } from "./live"
import styles from "./Power.module.css"

const WORD = "shutdown"

/** What can be tried without harm, and what cannot. */
export function Act() {
  const { cfg, status, course } = useLive()
  const { data: setup } = usePowerSetup()
  const [busy, setBusy] = useState<PowerAction | null>(null)
  const [typing, setTyping] = useState<"app-stop-test" | "shutdown-now" | null>(null)
  const open = setup?.password_set !== false
  const free =
    status !== null && !running(course) && course.phase !== "restoring" && course.phase !== "failed"
  const waiting = status?.restore_pending && course.phase === "calm"

  const go = async (action: PowerAction, confirm?: string) => {
    setBusy(action)
    const done = await act(action, confirm)
    setBusy(null)
    if (done) window.scrollTo({ top: 0 })
    return done
  }
  const going = !status
    ? "The UPS page has no contact with the Pi."
    : free
      ? null
      : "Something is going on already."
  const testBlock =
    going ??
    (course.out
      ? "Not while the power is out."
      : cfg.mode === "off"
        ? "Not while automatic shutdown is off."
        : !status?.setup.token
          ? "It needs access to the cluster, under Setup."
          : null)
  const nowBlock = going ?? (cfg.mode !== "armed" ? "Only when automatic shutdown is armed." : null)
  return (
    <section className={styles.section} aria-labelledby="power-act">
      <h2 id="power-act">Test and act</h2>
      {!open && (
        <p className={styles.about}>
          Tests and shutting down need a password on this page.{" "}
          <Link to="/settings#web-password">Set a password</Link>
        </p>
      )}
      <ul className={styles.rows}>
        {waiting && (
          <Row
            title="Bring the apps back"
            text="Apps that were stopped for a shutdown are still waiting."
            block={null}
          >
            <Button loading={busy === "restore"} disabled={!open} onClick={() => void go("restore")}>
              Bring the apps back
            </Button>
          </Row>
        )}
        <Row
          title="Dry run"
          text="Walks through every step and writes down what it would do. Nothing stops, and it takes a few seconds."
          block={going}
        >
          <Button
            variant="secondary"
            loading={busy === "dry-run"}
            disabled={!open || going !== null}
            onClick={() => void go("dry-run")}
          >
            Start a dry run
          </Button>
        </Row>
        <Row
          title="App stop test"
          text="Really stops the apps, measures how long that takes, and starts them again. Your apps are away for a few minutes. No machine powers off."
          block={testBlock}
        >
          <Button
            variant="secondary"
            loading={busy === "app-stop-test"}
            disabled={!open || testBlock !== null}
            onClick={() => setTyping("app-stop-test")}
          >
            Test the app stop
          </Button>
        </Row>
        <Row
          title="Shut down now"
          text="The real thing: the apps stop, every machine powers off, this Pi too, and the UPS switches its output off."
          block={nowBlock}
        >
          <Button
            variant="danger"
            loading={busy === "shutdown-now"}
            disabled={!open || nowBlock !== null}
            onClick={() => setTyping("shutdown-now")}
          >
            Shut down now
          </Button>
        </Row>
      </ul>
      <Typed action={typing} busy={busy !== null} onClose={() => setTyping(null)} onGo={go} />
    </section>
  )
}

function Row(props: { title: string; text: string; block: string | null; children: ReactNode }) {
  return (
    <li>
      <span className={styles.name}>
        <b>{props.title}</b>
        <small>{props.text}</small>
        {props.block && <small className={styles.block}>{props.block}</small>}
      </span>
      {props.children}
    </li>
  )
}

/** Asks for the word itself: a slip of the finger does not type it. */
function Typed(props: {
  action: "app-stop-test" | "shutdown-now" | null
  busy: boolean
  onClose: () => void
  onGo: (action: PowerAction, confirm: string) => Promise<boolean>
}) {
  const { action, busy, onClose, onGo } = props
  const { status, course } = useLive()
  const [text, setText] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const [last, setLast] = useState(action)
  if (action && action !== last) setLast(action)
  const real = (action ?? last) === "shutdown-now"
  const ready = text.trim() === WORD
  const hosts = status?.hosts ?? []
  const off = hosts.filter((h) => h.connected).map((h) => h.name)
  const cut = hosts.filter((h) => !h.connected).map((h) => h.name)
  const close = () => {
    setText("")
    onClose()
  }
  return (
    <Dialog open={action !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          input.current?.focus()
        }}
        title={real ? "Shut the whole rack down?" : "Stop the apps for a test?"}
        description={
          real
            ? `The apps stop, and then the machines power off. ${course.out ? "They start again when the power is back." : "The UPS switches its output off, and on again when there is power."}`
            : "Every app stops for a few minutes and then starts again. No machine powers off."
        }
      >
        <form
          className={styles.dialog}
          onSubmit={(e) => {
            e.preventDefault()
            if (!ready || !action || busy) return
            void onGo(action, WORD)
            close()
          }}
        >
          {real && (
            <dl className={styles.values}>
              <div>
                <dt>Powers off</dt>
                <dd>{list([...off, "this Pi"])}</dd>
              </div>
              {cut.length > 0 && (
                <div data-tone="bad">
                  <dt>Loses its power while running</dt>
                  <dd>{list(cut)}</dd>
                </div>
              )}
            </dl>
          )}
          <FormField label={`Type ${WORD} to go on`}>
            <input
              ref={input}
              value={text}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setText(e.target.value)}
            />
          </FormField>
          <div className={styles.actions}>
            <Button type="submit" variant={real ? "danger" : "primary"} disabled={!ready}>
              {real ? "Shut down now" : "Test the app stop"}
            </Button>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Leave it on
              </Button>
            </DialogClose>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
