// The power controller for `npm run dev:mock`. `?outage` starts on battery.

import type { PowerLogEntry, PowerRunKind, PowerState, PowerStatus } from "@/lib/types"

const ups = {
  on_battery: false,
  low_battery: false,
  fsd: false,
  charging: true,
  charge_pct: 64,
  runtime_secs: 940,
  load_pct: 7,
  input_v: 229,
  nominal_w: 900,
  offdelay_secs: 20,
}

const hosts = [
  { name: "hp-elitedesk-800-g5-i7", ip: "192.168.0.158", connected: true, node: true },
  { name: "hp-elitedesk-800-g6-i5", ip: "192.168.0.223", connected: true, node: true },
  { name: "raspberrypi-5-16gb-1", ip: "192.168.0.98", connected: false, node: true },
  { name: "truenas-scale", ip: "100.113.227.66", connected: true, node: false },
]

const outage = new URLSearchParams(location.search).has("outage")

/** A run started from the Actions buttons: walks through the steps on a timer. */
let run: { kind: PowerRunKind; at: number } | null = null

function state(): PowerState {
  if (run) {
    const t = (Date.now() - run.at) / 1000
    const kind = run.kind
    if (t < 8) return { state: "stopping_apps", kind, trigger: "manual", started: run.at / 1000 }
    if (kind === "app_stop_test") {
      if (t < 14) return { state: "restoring", started: run.at / 1000 + 8 }
    } else {
      if (t < 14) return { state: "waiting_volumes", kind, trigger: "manual", started: run.at / 1000 }
      if (t < 20) return { state: "fsd", kind, trigger: "manual", at: run.at / 1000 + 14 }
    }
    log("restore", kind === "app_stop_test" ? "restore done" : "dry run done")
    run = null
  }
  return outage ? { state: "on_battery", since: 0 } : { state: "idle" }
}

function status(mode: PowerStatus["mode"]): PowerStatus {
  const u = { ...ups, on_battery: outage, charging: !outage }
  return {
    running: true,
    mode,
    nut_ok: true,
    nut_error: null,
    ups: u,
    state: state(),
    fsd_error: null,
    view: outage
      ? {
          stage: "on_battery",
          takeover: true,
          dry: mode !== "armed",
          ups: u,
          next: ["runtime_left", 520],
          trigger: null,
          progress: { apps_stopped: 0, apps_total: 22, volumes_left: 0, hosts_up: 3, hosts_expected: 4 },
          full_runtime_secs: 1470,
        }
      : null,
    hosts,
    recs: {
      shutdown_needs_secs: 280,
      runtime_left_secs: 420,
      on_battery_secs: 600,
      charge_pct: 38.6,
      failsafe_runtime_secs: 160,
      full_runtime_secs: 1470,
    },
    warnings: [
      ...(outage ? [] : [{ kind: "charging" as const, pct: 64 }]),
      { kind: "hosts_missing", names: ["raspberrypi-5-16gb-1"] },
      { kind: "final_wait_long", wait_secs: 250, failsafe_secs: 180 },
    ],
    measured: { app_stop_secs: null, hosts_off_secs: null, discharge: [] },
    plan: [
      ["arr-stack/Deployment/sonarr", "arr-stack/Deployment/radarr"],
      ["monitoring/Deployment/prometheus", "plane/Deployment/web"],
      ["plane/StatefulSet/db"],
    ],
    restore_pending: false,
    setup: {
      nut_setup: true,
      nut_applied: {
        unix: 1796100000,
        ups: "apc",
        failsafe_charge_pct: 10,
        failsafe_runtime_secs: 180,
        offdelay_secs: 20,
        shutdowncmd: "/usr/local/bin/rackscreen power-final || /sbin/shutdown -h +0",
      },
      nut_drift: [],
      shutdowncmd: true,
      token: false,
      service_account: null,
      k8s_error: null,
    },
    version: Date.now(),
  }
}

const history: PowerLogEntry[] = [
  { unix: Math.floor(Date.now() / 1000) - 7200, kind: "outage_start", text: "on battery" },
  { unix: Math.floor(Date.now() / 1000) - 7100, kind: "outage_end", text: "mains back" },
]

function log(kind: string, text: string) {
  history.push({ unix: Math.floor(Date.now() / 1000), kind, text })
}

/** `mode` is the saved `power.mode`. */
export function powerRoute(
  method: string,
  p: string,
  b: Record<string, unknown>,
  mode: PowerStatus["mode"]
): [number, unknown] | null {
  if (!p.startsWith("/power")) return null
  if (method === "GET" && p === "/power") return [200, status(mode)]
  if (method === "GET" && p === "/power/history") return [200, { entries: [...history].reverse() }]
  if (method === "GET" && p === "/power/setup")
    return [
      200,
      {
        nut_setup: true,
        password_set: true,
        ups: "apc",
        lan_address: "192.168.0.21",
        tailnet_address: "100.125.40.71",
        user: "secondary",
        password: "mock-secondary",
        upsmon_conf:
          'MONITOR apc@192.168.0.21 1 secondary mock-secondary secondary\nSHUTDOWNCMD "/sbin/shutdown -h +0"\n',
        fedora:
          "sudo dnf install -y nut-client\necho 'MODE=netclient' | sudo tee /etc/ups/nut.conf\nsudo tee -a /etc/ups/upsmon.conf <<'EOF'\nMONITOR apc@192.168.0.21 1 secondary mock-secondary secondary\nSHUTDOWNCMD \"/sbin/shutdown -h +0\"\nEOF\nsudo systemctl enable --now nut-monitor\n",
        debian:
          "sudo apt install -y nut-client\necho 'MODE=netclient' | sudo tee /etc/nut/nut.conf\nsudo tee -a /etc/nut/upsmon.conf <<'EOF'\nMONITOR apc@192.168.0.21 1 secondary mock-secondary secondary\nSHUTDOWNCMD \"/sbin/shutdown -h +0\"\nEOF\nsudo systemctl enable --now nut-monitor\n",
        truenas: {
          identifier: "apc",
          mode: "Secondary (Slave)",
          remote_host: "100.125.40.71",
          port: 3493,
          user: "secondary",
          password: "mock-secondary",
          shutdown_mode: "UPS reaches low battery",
        },
        manifest: "# ServiceAccount, ClusterRole, ClusterRoleBinding (mock)\n",
      },
    ]
  if (method === "POST" && p === "/power/action") {
    const a = b.action
    if ((a === "shutdown-now" || a === "app-stop-test") && String(b.confirm ?? "").trim() !== "shutdown")
      return [400, { error: "type shutdown to confirm" }]
    switch (a) {
      case "shutdown-now":
        if (mode !== "armed") return [409, { error: "arm the shutdown first (power.mode: armed)" }]
        return [409, { error: "the mock never shuts down" }]
      case "dry-run":
      case "app-stop-test":
        if (run) return [409, { error: "a run is already going" }]
        if (a === "app-stop-test" && outage) return [409, { error: "not while on battery" }]
        run = { kind: a === "dry-run" ? "dry" : "app_stop_test", at: Date.now() }
        log("trigger", `shutdown started (manual${a === "dry-run" ? ", dry run" : ", app stop test"})`)
        return [200, { ok: true }]
      case "cancel": {
        const st = state().state
        if (st === "fsd") return [409, { error: "FSD was sent; there is no way back" }]
        if (st !== "stopping_apps" && st !== "waiting_volumes") return [409, { error: "nothing to cancel" }]
        run = null
        log("cancel", "cancelled")
        return [200, { ok: true }]
      }
      case "restore":
        if (run) return [409, { error: "not while a run is going" }]
        log("restore", "restore done")
        return [200, { ok: true }]
    }
    return [400, { error: "unknown action" }]
  }
  if (method === "POST" && p === "/power/token") {
    const t = String(b.token ?? "").trim()
    if (!t || /\s/.test(t)) return [400, { error: "paste the ServiceAccount token (one line, no spaces)" }]
    return [200, { ok: true }]
  }
  if (method === "POST" && p === "/power/nut-setup")
    return [200, { ok: true, log: ["upsd.users: updated", "NUT restarted"] }]
  return [404, { error: `no route ${method} ${p}` }]
}
