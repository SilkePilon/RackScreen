import type { PowerCfg, PowerStatus, UpsReading } from "@/data/types"

export const UPS: UpsReading = {
  on_battery: false,
  low_battery: false,
  fsd: false,
  charging: false,
  charge_pct: 100,
  runtime_secs: 1470,
  load_pct: 7,
  input_v: 229,
  nominal_w: 900,
  offdelay_secs: 20,
}

export const CFG: PowerCfg = {
  mode: "armed",
  nut: { host: "127.0.0.1", port: 3493, ups: "apc" },
  triggers: {
    runtime_left: { enabled: true, secs: 480 },
    on_battery: { enabled: true, secs: 600 },
    charge: { enabled: false, pct: 50 },
  },
  failsafe: { charge_pct: 10, runtime_secs: 300 },
  ups_offdelay_secs: 20,
  takeover_delay_secs: 5,
  app_stop_timeout_secs: 180,
  volume_detach_timeout_secs: 120,
  final_wait_secs: 180,
  keep_namespaces: [],
  order: { first: [], last: [] },
  exclude: [],
  restore: { auto: true, timeout_secs: 900 },
  extra_hosts: [],
  lan_address: "",
  tailnet_address: "",
}

/** Triggers that are left out are off. */
export const triggers = (on: {
  runtime?: number
  battery?: number
  charge?: number
}): PowerCfg["triggers"] => ({
  runtime_left: { enabled: on.runtime !== undefined, secs: on.runtime ?? 480 },
  on_battery: { enabled: on.battery !== undefined, secs: on.battery ?? 600 },
  charge: { enabled: on.charge !== undefined, pct: on.charge ?? 50 },
})

const FRESH: PowerStatus = {
  running: true,
  mode: "armed",
  nut_ok: true,
  nut_error: null,
  ups: UPS,
  state: { state: "idle" },
  fsd_error: null,
  view: null,
  hosts: [
    { name: "node-1", ip: "10.0.0.1", connected: true, node: true },
    { name: "nas", ip: "10.0.0.2", connected: true, node: false },
  ],
  recs: {
    shutdown_needs_secs: 280,
    runtime_left_secs: 480,
    on_battery_secs: 600,
    charge_pct: 42,
    failsafe_runtime_secs: 250,
    full_runtime_secs: 1470,
  },
  warnings: [],
  measured: { app_stop_secs: null, hosts_off_secs: null, discharge: [] },
  plan: [["a/Deployment/web"], ["b/Deployment/api"], ["b/StatefulSet/db"]],
  restore_pending: false,
  setup: {
    nut_setup: true,
    nut_applied: {
      unix: 1,
      ups: "apc",
      failsafe_charge_pct: 10,
      failsafe_runtime_secs: 300,
      offdelay_secs: 20,
      shutdowncmd: "rackscreen power-final",
    },
    nut_drift: [],
    shutdowncmd: true,
    token: true,
    service_account: [["list apps/deployments", true]],
    k8s_error: null,
  },
  version: 1,
}

export const statusOf = (over: Partial<PowerStatus> = {}, ups: Partial<UpsReading> = {}): PowerStatus => ({
  ...FRESH,
  ups: { ...UPS, ...ups },
  ...over,
})
export const MEASURED: PowerStatus["measured"] = { app_stop_secs: 74, hosts_off_secs: 62, discharge: [] }
