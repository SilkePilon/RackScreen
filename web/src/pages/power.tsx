import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import { LockKeyholeIcon } from "lucide-react"
import { Link } from "react-router"
import { toast } from "sonner"

import { CopyButton } from "@/components/copy-button"
import { PageBody, PageIntro } from "@/components/page"
import { RestoreDefaults } from "@/components/restore-defaults"
import {
  NumberRow,
  Row,
  RowSkeleton,
  Section,
  SettingsCard,
  SwitchRow,
  TagsRow,
  TextRow,
  useEnabled,
} from "@/components/settings"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { api, ApiError, errorMessage } from "@/lib/api"
import { useDraft, useField } from "@/lib/draft"
import { canCancel, fmtSecs, isIdle, stateLabel, triggerLabel, warningText } from "@/lib/power"
import { keys, usePower, usePowerHistory, usePowerSetup } from "@/lib/queries"
import { SETTINGS } from "@/lib/settings"
import type { PowerAction, PowerHost, PowerMode, PowerStatus } from "@/lib/types"

const PAGE = "/power"

const PATTERN = /^[a-z0-9-]+\/(\*|(Deployment|StatefulSet)\/[A-Za-z0-9._-]+)$/
const validPattern = (v: string) =>
  PATTERN.test(v) ? null : "Use ns/*, ns/Deployment/name or ns/StatefulSet/name."

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/
const validIp = (v: string) =>
  !v.trim() || IPV4.test(v.trim()) || v.includes(":") ? null : "Use an IP address, for example 192.168.0.21."

const MODES: { value: PowerMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "dry", label: "Dry run" },
  { value: "armed", label: "Armed" },
]

const STARTED: Record<PowerAction, string> = {
  "dry-run": "Dry run started",
  "app-stop-test": "App stop test started",
  "shutdown-now": "Shutdown started",
  cancel: "Cancelled, putting the apps back",
  restore: "Restoring the apps",
}

/** No web password: everything that can stop apps or power machines off is refused. */
function useLocked(): boolean {
  const setup = usePowerSetup()
  return setup.data ? !setup.data.password_set : false
}

function NeedsPassword() {
  return (
    <Alert>
      <LockKeyholeIcon />
      <AlertTitle>Set a web password first</AlertTitle>
      <AlertDescription>
        <p>
          These controls can stop every app and power off every machine on the UPS, so RackScreen only allows
          them once this page asks for a password. Until then you can watch the status and cancel a run. Set
          one under System → Web access, then come back here.
        </p>
        <Button asChild size="sm" className="mt-2 no-underline!">
          <Link to="/system#web.password">Set a password</Link>
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export default function Power() {
  const { ready } = useDraft()
  const status = usePower()
  const locked = useLocked()
  const s = status.data
  return (
    <PageBody>
      <RestoreDefaults page={PAGE} />
      <PageIntro title="Power">
        When mains fails for longer than the UPS can carry, RackScreen stops the cluster's apps, then NUT
        powers every machine off. The UPS is expected to switch them back on when power returns, but some
        UPS models stay off if power returns during their off-delay.
      </PageIntro>
      {status.isError ? <p className="px-1 text-sm text-muted-foreground">{errorMessage(status.error)}</p> : null}
      {locked ? <NeedsPassword /> : null}
      {s ? <StatusCard s={s} /> : status.isPending ? <RowSkeleton count={3} /> : null}
      {s ? <Actions s={s} locked={locked} /> : null}
      {s ? <Checklist s={s} locked={locked} /> : null}
      {ready ? <Settings s={s ?? null} locked={locked} /> : <RowSkeleton count={6} />}
      {ready ? <StopOrder s={s ?? null} /> : null}
      <History />
    </PageBody>
  )
}

// ---------------------------------------------------------------------------
// Status

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      <span className="text-[15px] font-medium text-foreground tabular-nums">{value}</span>
    </div>
  )
}

function StatusCard({ s }: { s: PowerStatus }) {
  const u = s.ups
  const connected = s.hosts.filter((h) => h.connected).length
  const load = !u
    ? "—"
    : u.nominal_w > 0
      ? `${Math.round((u.load_pct / 100) * u.nominal_w)} W`
      : `${Math.round(u.load_pct)} %`
  return (
    <Section title="Status">
      <SettingsCard>
        <div className="grid grid-cols-2 gap-x-4 gap-y-5 px-5 py-4 sm:grid-cols-4">
          <Stat label="State" value={stateLabel(s.state)} />
          <Stat label="Mode" value={MODES.find((m) => m.value === s.mode)?.label ?? s.mode} />
          <Stat label="Charge" value={u?.charge_pct != null ? `${Math.round(u.charge_pct)} %` : "—"} />
          <Stat label="Runtime" value={fmtSecs(u?.runtime_secs)} />
          <Stat label="Load" value={load} />
          <Stat label="Input" value={u && u.input_v > 0 ? `${Math.round(u.input_v)} V` : "—"} />
          <Stat label="Full battery lasts" value={fmtSecs(s.recs?.full_runtime_secs)} />
          <Stat label="Protected" value={`${connected}/${s.hosts.length} machines`} />
        </div>
        {!s.nut_ok ? (
          <p className="px-5 py-3 text-[13px] text-destructive">
            NUT server not reachable{s.nut_error ? `: ${s.nut_error}` : ""}
          </p>
        ) : null}
        {s.fsd_error ? (
          <p className="px-5 py-3 text-[13px] text-destructive">
            FSD did not reach the NUT server ({s.fsd_error}); sending it again while on battery. NUT's
            low-battery failsafe still works.
          </p>
        ) : null}
        {s.view?.next && s.state.state === "on_battery" ? (
          <p className="px-5 py-3 text-[13px] text-foreground">
            Shutdown in {fmtSecs(s.view.next[1])} ({triggerLabel[s.view.next[0]]})
          </p>
        ) : null}
        {s.warnings.length > 0 ? (
          <ul className="flex flex-col gap-1 px-5 py-3 text-[13px] text-warning">
            {s.warnings.map((w, i) => (
              <li key={i}>{warningText(w)}</li>
            ))}
          </ul>
        ) : null}
      </SettingsCard>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Actions

function Actions({ s, locked }: { s: PowerStatus; locked: boolean }) {
  const qc = useQueryClient()
  const [confirm, setConfirm] = React.useState<PowerAction | null>(null)
  const [typed, setTyped] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const close = () => {
    setConfirm(null)
    setTyped("")
  }
  const run = async (a: PowerAction, c = "") => {
    setBusy(true)
    try {
      await api.powerAction(a, c)
      toast.success(STARTED[a])
    } catch (e) {
      // The controller can be busy past the 5 s the API waits; the action may still run.
      if (e instanceof ApiError && e.status === 503 && e.message.includes("did not answer"))
        toast.warning("No answer from the power controller yet", {
          description: "The action may still run. Watch the state above before you try again.",
        })
      else toast.error(errorMessage(e))
    } finally {
      setBusy(false)
      close()
      void qc.invalidateQueries({ queryKey: keys.power })
    }
  }
  const idle = isIdle(s.state)
  const showRestore = s.state.state === "restore_failed" || (s.restore_pending && s.state.state === "idle")
  return (
    <Section
      title="Actions"
      description="Dry run touches nothing. The app stop test really stops the apps and puts them back, without powering anything off. Cancel puts the apps back, but on battery a trigger that still holds starts the shutdown again: set the mode to Off or Dry run to stop an automatic shutdown before FSD."
    >
      <SettingsCard>
        <div className="flex flex-wrap gap-2 px-5 py-4">
          <Button variant="outline" disabled={!idle || locked || busy} onClick={() => run("dry-run")}>
            Dry run
          </Button>
          <Button
            variant="outline"
            disabled={s.state.state !== "idle" || s.mode === "off" || locked || busy}
            title={s.mode === "off" ? "Set the mode to Dry run or Armed first" : undefined}
            onClick={() => setConfirm("app-stop-test")}
          >
            App stop test
          </Button>
          <Button
            variant="destructive"
            disabled={!idle || s.mode !== "armed" || locked || busy}
            onClick={() => setConfirm("shutdown-now")}
          >
            Shut down now
          </Button>
          <Button variant="outline" disabled={!canCancel(s.state) || busy} onClick={() => run("cancel")}>
            Cancel
          </Button>
          {showRestore ? (
            <Button variant="outline" disabled={locked || busy} onClick={() => run("restore")}>
              Restore again
            </Button>
          ) : null}
        </div>
      </SettingsCard>
      <Dialog open={confirm !== null} onOpenChange={(o) => (o ? null : close())}>
        <DialogContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (confirm && typed.trim() === "shutdown" && !busy) void run(confirm, typed.trim())
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {confirm === "shutdown-now" ? "Shut everything down?" : "Stop all apps?"}
              </DialogTitle>
              <DialogDescription>
                {confirm === "shutdown-now"
                  ? "The apps stop, then every machine on the UPS powers off. Type shutdown to confirm."
                  : "Every app outside the keep list is scaled to 0 and then put back. Type shutdown to confirm."}
              </DialogDescription>
            </DialogHeader>
            <Input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="shutdown"
              aria-label="Type shutdown to confirm"
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Back
              </Button>
              <Button type="submit" variant="destructive" disabled={typed.trim() !== "shutdown" || busy}>
                {confirm === "shutdown-now" ? "Shut down" : "Run the test"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Setup checklist

function Check({ ok, title, children }: { ok: boolean; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 px-5 py-4">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <span className={ok ? "text-[13px] text-muted-foreground" : "text-[13px] text-warning"}>
          {ok ? "Done" : "To do"}
        </span>
      </div>
      {children}
    </div>
  )
}

function Snippet({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] text-muted-foreground">{label}</span>
        <CopyButton text={text} />
      </div>
      <pre className="overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground">
        {text}
      </pre>
    </div>
  )
}

function HostList({ hosts }: { hosts: PowerHost[] }) {
  if (hosts.length === 0) return <span className="text-[13px] text-muted-foreground">None known yet.</span>
  return (
    <ul className="grid grid-cols-1 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-2">
      {hosts.map((h) => (
        <li key={h.ip} className="flex min-w-0 justify-between gap-2">
          <span className="truncate text-foreground">{h.name}</span>
          <span className={h.connected ? "shrink-0 text-muted-foreground" : "shrink-0 text-warning"}>
            {h.connected ? h.ip : `${h.ip} · not connected`}
          </span>
        </li>
      ))}
    </ul>
  )
}

function Checklist({ s, locked }: { s: PowerStatus; locked: boolean }) {
  const qc = useQueryClient()
  const setup = usePowerSetup()
  const [token, setToken] = React.useState("")
  const [log, setLog] = React.useState<string[]>([])
  const [busy, setBusy] = React.useState(false)
  const runNutSetup = async () => {
    setBusy(true)
    try {
      const r = await api.nutSetup()
      setLog(r.log)
      if (r.ok) toast.success("NUT is set up")
      else toast.error("nut-setup failed, see the log")
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
      void qc.invalidateQueries({ queryKey: keys.power })
    }
  }
  const saveToken = async () => {
    try {
      await api.powerToken(token)
      setToken("")
      toast.success("Token saved")
      void qc.invalidateQueries({ queryKey: keys.power })
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const sa = s.setup.service_account
  const saOk = !!sa && sa.every(([, ok]) => ok)
  const nodes = s.hosts.filter((h) => h.node)
  const extra = s.hosts.filter((h) => !h.node)
  const d = setup.data
  return (
    <Section
      title="Setup"
      description="Every machine on the UPS runs NUT's upsmon and powers itself off when this Pi says so."
    >
      <SettingsCard>
        <Check ok={s.setup.nut_setup && s.setup.nut_drift.length === 0} title="NUT users and settings on this Pi">
          {s.setup.nut_applied ? (
            <span className="text-[13px] text-muted-foreground">
              Applied: failsafe at {s.setup.nut_applied.failsafe_charge_pct} % or{" "}
              {fmtSecs(s.setup.nut_applied.failsafe_runtime_secs)}, UPS off-delay{" "}
              {fmtSecs(s.setup.nut_applied.offdelay_secs)}.
            </span>
          ) : null}
          {s.setup.nut_drift.length > 0 ? (
            <span className="text-[13px] text-warning">
              Changed since nut-setup ran ({s.setup.nut_drift.join(", ")}): run nut-setup again.
            </span>
          ) : null}
          <div>
            <Button variant="outline" size="sm" disabled={locked || busy} onClick={runNutSetup}>
              {busy && <Spinner data-icon="inline-start" />}
              {s.setup.nut_setup ? "Run nut-setup again" : "Run nut-setup"}
            </Button>
          </div>
          {log.length > 0 ? <Snippet label="nut-setup output" text={log.join("\n")} /> : null}
        </Check>
        <Check ok={s.setup.shutdowncmd} title="This Pi powers off through power-final">
          <span className="text-[13px] text-muted-foreground">
            {s.setup.shutdowncmd
              ? "upsmon runs rackscreen power-final last, so the Pi waits for the other machines."
              : s.setup.nut_applied
                ? `upsmon's SHUTDOWNCMD is "${s.setup.nut_applied.shutdowncmd}", not power-final: run nut-setup again.`
                : "Set by nut-setup."}
          </span>
        </Check>
        <Check ok={nodes.length > 0 && nodes.every((h) => h.connected)} title="k3s nodes connected">
          <HostList hosts={nodes} />
          {d?.fedora ? (
            <>
              <Snippet label="Fedora (the EliteDesks)" text={d.fedora} />
              <Snippet label="Debian / Raspberry Pi OS (the Pi 5s)" text={d.debian ?? ""} />
            </>
          ) : (
            <span className="text-[13px] text-muted-foreground">
              {locked ? "Set a web password to see the snippets." : "Run nut-setup first to get the snippets."}
            </span>
          )}
        </Check>
        <Check ok={extra.length > 0 && extra.every((h) => h.connected)} title="TrueNAS connected">
          <HostList hosts={extra} />
          {d?.truenas ? (
            <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
              <span className="col-span-2 text-muted-foreground">System → Services → UPS</span>
              {Object.entries(d.truenas).map(([k, v]) => (
                <React.Fragment key={k}>
                  <span className="text-muted-foreground">{k.replace(/_/g, " ")}</span>
                  <span className="min-w-0 font-mono break-all text-foreground">{String(v)}</span>
                </React.Fragment>
              ))}
            </div>
          ) : null}
        </Check>
        <Check ok={saOk} title="Cluster access (ServiceAccount)">
          {s.setup.k8s_error ? (
            <span className="text-[13px] text-destructive">{s.setup.k8s_error}</span>
          ) : null}
          {sa && !saOk ? (
            <span className="text-[13px] text-warning">
              Missing:{" "}
              {sa
                .filter(([, ok]) => !ok)
                .map(([n]) => n)
                .join(", ")}
            </span>
          ) : null}
          {d ? <Snippet label="Manifest for your GitOps repo" text={d.manifest} /> : null}
          <Textarea
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={
              s.setup.token ? "A token is saved; paste a new one to replace it" : "Paste the token"
            }
            aria-label="ServiceAccount token"
            disabled={locked}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-[13px] break-all"
            rows={3}
          />
          <div>
            <Button size="sm" disabled={locked || !token.trim()} onClick={saveToken}>
              Save token
            </Button>
          </div>
        </Check>
      </SettingsCard>
    </Section>
  )
}

// ---------------------------------------------------------------------------
// Settings

/** Setup checklist complete: the only state in which arming is allowed. */
function setupComplete(s: PowerStatus): boolean {
  const sa = s.setup.service_account
  return (
    s.setup.nut_setup &&
    s.setup.nut_drift.length === 0 &&
    s.setup.shutdowncmd &&
    s.hosts.length > 0 &&
    s.hosts.every((h) => h.connected) &&
    !!sa &&
    sa.every(([, ok]) => ok)
  )
}

/** `power.mode`, refusing Armed until the setup checklist is done. */
function ModeRow({ s, locked }: { s: PowerStatus | null; locked: boolean }) {
  const id = "power.mode"
  const f = useField<PowerMode>(id)
  const ok = !!s && setupComplete(s)
  const unsafe = f.value === "armed" && !!s && !ok
  return (
    <Row
      id={id}
      dirty={f.dirty}
      onReset={f.reset}
      description={
        unsafe ? (
          <>
            {SETTINGS[id].description}
            <span className="mt-1 block text-destructive">
              Armed, but the setup checklist is not complete: some machines would not shut down.
            </span>
          </>
        ) : undefined
      }
    >
      <Select
        value={f.value}
        onValueChange={(v) => {
          if (v === "armed" && locked) {
            toast.error("Set a web password before arming.")
            return
          }
          if (v === "armed" && !ok) {
            toast.error("Finish the setup checklist before arming.")
            return
          }
          f.set(v as PowerMode)
        }}
      >
        <SelectTrigger className="w-44" aria-label={SETTINGS[id].title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          <SelectGroup>
            {MODES.map((m) => (
              <SelectItem key={m.value} value={m.value}>
                {m.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Row>
  )
}

/** A row's help line plus the recommended value and an Apply button. */
function Rec({
  id,
  value,
  show,
  note,
  min,
  max,
}: {
  id: string
  value: number | undefined
  show: (v: number) => string
  note: string
  min: number
  max: number
}) {
  const f = useField<number>(id)
  const rec = value === undefined ? undefined : Math.min(max, Math.max(min, Math.round(value)))
  return (
    <>
      {SETTINGS[id].description}
      {rec !== undefined ? (
        <span className="mt-1 flex flex-wrap items-center gap-x-2">
          <span>
            Recommended: {show(rec)} · {note}
          </span>
          {f.value === rec ? null : (
            <Button variant="link" size="xs" className="h-auto px-0" onClick={() => f.set(rec)}>
              Apply
            </Button>
          )}
        </span>
      ) : null}
    </>
  )
}

function Settings({ s, locked }: { s: PowerStatus | null; locked: boolean }) {
  const r = s?.recs ?? undefined
  const m = s?.measured
  const stopNote =
    m?.app_stop_secs != null ? "from your last app stop" : "default guess until an App stop test runs"
  const hostsNote =
    m?.hosts_off_secs != null ? "from the last real shutdown" : "default guess until a real shutdown"
  const fullNote = m && m.discharge.length > 0 ? "from a measured outage" : "from the UPS's own estimate"
  const runtimeOn = useEnabled("power.triggers.runtime_left.enabled")
  const batteryOn = useEnabled("power.triggers.on_battery.enabled")
  const chargeOn = useEnabled("power.triggers.charge.enabled")
  const pct = (v: number) => `${v} %`
  return (
    <>
      <Section
        title="Triggers"
        description={
          r
            ? `A shutdown needs about ${fmtSecs(r.shutdown_needs_secs)} from start to the UPS cutting power.`
            : undefined
        }
      >
        <SettingsCard>
          <ModeRow s={s} locked={locked} />
          <SwitchRow id="power.triggers.runtime_left.enabled" />
          <NumberRow
            id="power.triggers.runtime_left.secs"
            min={60}
            max={3600}
            unit="s"
            muted={!runtimeOn}
            description={
              <Rec
                id="power.triggers.runtime_left.secs"
                value={r?.runtime_left_secs}
                show={fmtSecs}
                note={stopNote}
                min={60}
                max={3600}
              />
            }
          />
          <SwitchRow id="power.triggers.on_battery.enabled" />
          <NumberRow
            id="power.triggers.on_battery.secs"
            min={30}
            max={7200}
            unit="s"
            muted={!batteryOn}
            description={
              <Rec
                id="power.triggers.on_battery.secs"
                value={r?.on_battery_secs}
                show={fmtSecs}
                note={fullNote}
                min={30}
                max={7200}
              />
            }
          />
          <SwitchRow id="power.triggers.charge.enabled" />
          <NumberRow
            id="power.triggers.charge.pct"
            min={5}
            max={95}
            unit="%"
            muted={!chargeOn}
            description={
              <Rec
                id="power.triggers.charge.pct"
                value={r?.charge_pct}
                show={pct}
                note={fullNote}
                min={5}
                max={95}
              />
            }
          />
        </SettingsCard>
      </Section>
      <Section
        title="Failsafe"
        description="NUT's own low-battery limits. Every machine shuts down here even when RackScreen is not running. Applied by nut-setup."
      >
        <SettingsCard>
          <NumberRow id="power.failsafe.charge_pct" min={5} max={50} unit="%" />
          <NumberRow
            id="power.failsafe.runtime_secs"
            min={60}
            max={900}
            unit="s"
            description={
              <Rec
                id="power.failsafe.runtime_secs"
                value={r?.failsafe_runtime_secs}
                show={fmtSecs}
                note={hostsNote}
                min={60}
                max={900}
              />
            }
          />
          <NumberRow id="power.ups_offdelay_secs" min={10} max={600} unit="s" />
        </SettingsCard>
      </Section>
      <Section title="Shutdown">
        <SettingsCard>
          <NumberRow id="power.takeover_delay_secs" min={0} max={60} unit="s" />
          <NumberRow id="power.app_stop_timeout_secs" min={30} max={1800} unit="s" />
          <NumberRow id="power.volume_detach_timeout_secs" min={30} max={1800} unit="s" />
          <NumberRow id="power.final_wait_secs" min={30} max={900} unit="s" />
          <SwitchRow id="power.restore.auto" />
          <NumberRow id="power.restore.timeout_secs" min={60} max={3600} unit="s" />
          <TextRow id="power.lan_address" placeholder="192.168.0.21" mono validate={validIp} />
          <TextRow id="power.tailnet_address" placeholder="100.125.40.71" mono validate={validIp} />
          <ExtraHosts />
        </SettingsCard>
      </Section>
    </>
  )
}

function ExtraHosts() {
  const f = useField<{ name: string; ip: string }[]>("power.extra_hosts")
  const hosts = f.value ?? []
  const set = (i: number, k: "name" | "ip", v: string) =>
    f.set(hosts.map((h, j) => (j === i ? { ...h, [k]: v } : h)))
  return (
    <Row
      title="Other machines on the UPS"
      description="Not k3s nodes, e.g. the NAS. Its address as this Pi sees its upsmon connect (Tailscale IP for TrueNAS)."
      dirty={f.dirty}
      onReset={f.reset}
      stack
    >
      <div className="flex w-full flex-col gap-2">
        {hosts.map((h, i) => (
          <div key={i} className="flex min-w-0 gap-2">
            <Input
              value={h.name}
              placeholder="truenas-scale"
              aria-label="Name"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => set(i, "name", e.target.value)}
            />
            <Input
              value={h.ip}
              placeholder="100.113.227.66"
              aria-label="IP address"
              aria-invalid={!!validIp(h.ip) || undefined}
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-[13px]"
              onChange={(e) => set(i, "ip", e.target.value)}
            />
            <Button variant="ghost" onClick={() => f.set(hosts.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button variant="outline" size="sm" onClick={() => f.set([...hosts, { name: "", ip: "" }])}>
            Add machine
          </Button>
        </div>
      </div>
    </Row>
  )
}

// ---------------------------------------------------------------------------
// Stop order and history

function StopOrder({ s }: { s: PowerStatus | null }) {
  const groups = s?.plan
  return (
    <Section
      title="Stop order"
      description="Apps that use the NAS stop first, then everything else, then the last group. ArgoCD is paused before and resumed after."
    >
      <SettingsCard>
        <TagsRow id="power.keep_namespaces" placeholder="namespace" />
        <TagsRow id="power.order.first" placeholder="ns/*" validate={validPattern} />
        <TagsRow id="power.order.last" placeholder="ns/StatefulSet/name" validate={validPattern} />
        <TagsRow id="power.exclude" placeholder="ns/Deployment/name" validate={validPattern} />
        {groups ? (
          <div className="grid grid-cols-1 gap-4 px-5 py-4 sm:grid-cols-3">
            {(["First", "Then", "Last"] as const).map((t, i) => (
              <div key={t} className="flex min-w-0 flex-col gap-1">
                <span className="text-[12px] text-muted-foreground">
                  {t} ({groups[i].length})
                </span>
                {groups[i].map((w) => (
                  <span key={w} className="font-mono text-xs break-all text-foreground">
                    {w}
                  </span>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <p className="px-5 py-4 text-[13px] text-muted-foreground">
            The plan shows once cluster access works.
          </p>
        )}
      </SettingsCard>
    </Section>
  )
}

function History() {
  const h = usePowerHistory()
  const entries = h.data?.entries ?? []
  return (
    <Section title="History">
      <SettingsCard>
        {h.isError ? (
          <p className="px-5 py-4 text-[13px] text-destructive">{errorMessage(h.error)}</p>
        ) : entries.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-muted-foreground">No outages or tests yet.</p>
        ) : (
          <ul className="flex max-h-96 scrollbar-thin flex-col divide-y divide-hairline overflow-y-auto">
            {entries.map((e, i) => (
              <li key={i} className="flex flex-col gap-x-4 gap-y-0.5 px-5 py-2 text-[13px] sm:flex-row">
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {new Date(e.unix * 1000).toLocaleString()}
                </span>
                <span
                  className={
                    e.kind === "outage_start" || e.kind === "trigger" || e.kind === "fsd"
                      ? "text-warning"
                      : "text-foreground"
                  }
                >
                  {e.text}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>
    </Section>
  )
}
