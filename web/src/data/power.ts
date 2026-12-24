import type { PowerState, PowerTrigger, PowerWarning } from "./types"

export function fmtSecs(s: number | null | undefined): string {
  if (s === null || s === undefined) return "Unknown"
  const m = Math.floor(s / 60)
  if (m >= 60) return `${Math.floor(m / 60)} h ${m % 60} min`
  if (m >= 1) return `${m} min${s % 60 ? ` ${s % 60} s` : ""}`
  return `${s} s`
}

export const triggerLabel: Record<PowerTrigger, string> = {
  runtime_left: "runtime left",
  on_battery: "time on battery",
  charge: "charge",
  manual: "manual",
}

export function stateLabel(s: PowerState): string {
  switch (s.state) {
    case "idle":
      return "On mains"
    case "on_battery":
      return "On battery"
    case "stopping_apps":
      return s.kind === "dry" ? "Dry run: stopping apps" : "Stopping apps"
    case "waiting_volumes":
      return s.kind === "dry" ? "Dry run: waiting for volumes" : "Waiting for volumes to detach"
    case "fsd":
      return s.kind === "dry" ? "Dry run: would have sent FSD" : "FSD sent, machines powering off"
    case "restoring":
      return "Restoring apps"
    case "restore_failed":
      return `Restore failed: ${s.error}`
  }
}

export function warningText(w: PowerWarning): string {
  switch (w.kind) {
    case "not_enough_runtime":
      return `Shutdown needs about ${fmtSecs(w.needs_secs)}, the UPS has only ${fmtSecs(w.have_secs)} now.`
    case "charging":
      return `Battery at ${Math.round(w.pct)} %, still charging.`
    case "hosts_missing":
      return `Not protected: ${w.names.join(", ")} (no upsmon connected).`
    case "failsafe_short":
      return `The low-battery failsafe (${fmtSecs(w.failsafe_secs)}) is shorter than the machines need (${fmtSecs(w.needs_secs)}).`
    case "final_wait_long":
      return `On the low-battery failsafe the Pi may wait up to ${fmtSecs(w.wait_secs)} for the other machines, but the failsafe starts with only ${fmtSecs(w.failsafe_secs)} of runtime. The Pi stops waiting when the battery runs low, so a slow machine may lose power: raise the failsafe runtime or lower "Wait for machines".`
  }
}

export const canCancel = (s: PowerState) => s.state === "stopping_apps" || s.state === "waiting_volumes"
export const isIdle = (s: PowerState) => s.state === "idle" || s.state === "on_battery"
