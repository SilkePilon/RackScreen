import { useState } from "react"
import { useNavigate } from "react-router"

import { Button } from "@/components/arc/button/button"
import { CopyButton } from "@/components/arc/copy-button/copy-button"
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog"
import SegmentedControl from "@/components/arc/segmented-control/segmented-control"
import { usePowerSetup } from "@/data/queries"
import type { PowerHost } from "@/data/types"
import styles from "./Power.module.css"

type System = "fedora" | "debian" | "truenas"
const SYSTEMS = [
  { value: "fedora", label: "Fedora" },
  { value: "debian", label: "Debian, Ubuntu" },
  { value: "truenas", label: "TrueNAS" },
]
const DOTS = "••••••••"

/** A command with the password of NUT in it. It is copied, and never on the screen. */
export function Secretive({ text, secret, label }: { text: string; secret: string | null; label: string }) {
  return (
    <div className={styles.code}>
      <pre tabIndex={0} aria-label={label}>
        {secret ? text.replaceAll(secret, DOTS) : text}
      </pre>
      <CopyButton value={text} label="Copy" />
    </div>
  )
}

/** How a machine learns to listen to NUT on this Pi. */
export function Connect({ host, onClose }: { host: PowerHost | null; onClose: () => void }) {
  const { data: setup, isError } = usePowerSetup()
  const navigate = useNavigate()
  const [last, setLast] = useState(host)
  const [pick, setPick] = useState<System | null>(null)
  if (host && host !== last) {
    setLast(host)
    setPick(null)
  }
  const system = pick ?? (last?.node === false ? "truenas" : "fedora")
  const leave = (to: string) => {
    onClose()
    void navigate(to)
  }
  const address = system === "truenas" ? setup?.tailnet_address : setup?.lan_address
  const body = () => {
    if (!setup)
      return <p>{isError ? "The steps did not load. Close this and try again." : "Loading the steps."}</p>
    if (!setup.password_set)
      return (
        <>
          <p>
            The steps have the password of NUT in them, so they only show when this page has a password of its
            own.
          </p>
          <Button onClick={() => leave("/settings#web-password")}>Set a password</Button>
        </>
      )
    if (!setup.password)
      return (
        <>
          <p>NUT on this Pi is not set up yet. That makes the password that the machine needs.</p>
          <Button onClick={() => leave("#setup-nut")}>Go to Setup</Button>
        </>
      )
    const nas = setup.truenas
    return (
      <>
        <SegmentedControl
          label="System of the machine"
          options={SYSTEMS}
          value={system}
          onValueChange={(v) => setPick(v as System)}
          fullWidth
        />
        {!address && (
          <p className={styles.warning} data-tone="warn">
            <span>
              The address of this Pi is not filled in yet, so the steps are not complete.{" "}
              <button
                type="button"
                className={styles.link}
                onClick={() => leave(system === "truenas" ? "#power-tailnet-address" : "#power-lan-address")}
              >
                Fill it in
              </button>
            </span>
          </p>
        )}
        {system === "truenas" && nas ? (
          <>
            <p>In TrueNAS, open System, Services, UPS, and fill in:</p>
            <dl className={styles.values}>
              {(
                [
                  ["Identifier", nas.identifier],
                  ["UPS mode", nas.mode],
                  ["Remote host", nas.remote_host],
                  ["Remote port", String(nas.port)],
                  ["Monitor user", nas.user],
                  ["Monitor password", DOTS],
                  ["Shutdown mode", nas.shutdown_mode],
                ] as const
              ).map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                  <CopyButton
                    iconOnly
                    variant="plain"
                    label={`Copy ${name.toLowerCase()}`}
                    value={value === DOTS ? nas.password : value}
                  />
                </div>
              ))}
            </dl>
          </>
        ) : (
          <>
            <p>Run this on the machine. It installs NUT, and lets it listen to this Pi.</p>
            <Secretive
              label="Commands for the machine"
              text={(system === "debian" ? setup.debian : setup.fedora) ?? ""}
              secret={setup.password}
            />
          </>
        )}
        <p className={styles.quiet}>
          The password shows as dots, and is copied in full. The machine shows as connected here within a
          minute.
        </p>
      </>
    )
  }
  return (
    <Dialog open={host !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={styles.wide}
        title={`Connect ${last?.name ?? "a machine"}`}
        description="It then powers itself off when the battery is almost empty, or when RackScreen shuts the rack down."
      >
        <div className={styles.dialog}>{body()}</div>
      </DialogContent>
    </Dialog>
  )
}
