// The power controller of the mock: the state machine of
// crates/core/src/power/machine.rs in small, with a UPS that drains and
// machines that power off. Nothing here is real, not even "Shut down now".
//
// The states of `?mock=` are in mock/index.ts. From the console and in tests:
// __mock.power.mains(false) cuts the power, __mock.power.skip(60) lets a
// minute pass at once.

import type {
  PowerAction,
  PowerCfg,
  PowerHost,
  PowerLogEntry,
  PowerRecs,
  PowerRunKind,
  PowerState,
  PowerStatus,
  PowerTrigger,
  PowerView,
  PowerWarning,
  UpsReading,
} from "../types"
import { mockHas } from "./switches"

/** Seconds a full battery lasts. */
const FULL = 1470
const LOAD_W = 63
const APPS = 22
const VOLUMES = 6
const STOP_SECS = 44
const DETACH_SECS = 16
/** A dry run only writes down what it would do. */
const DRY_SECS = 4
const RESTORE_SECS = 24
const PI_SECS = 95
const PERMISSIONS = [
  "list apps/deployments",
  "patch apps/deployments/scale",
  "list apps/statefulsets",
  "patch apps/statefulsets/scale",
  "list storage.k8s.io/volumeattachments",
]

const MACHINES: (Omit<PowerHost, "connected"> & { dark: number })[] = [
  { name: "hp-elitedesk-800-g5-i7", ip: "192.168.0.158", node: true, dark: 34 },
  { name: "hp-elitedesk-800-g6-i5", ip: "192.168.0.223", node: true, dark: 28 },
  { name: "raspberrypi-5-16gb-1", ip: "192.168.0.98", node: true, dark: 14 },
]
const SHUTDOWNCMD = "/usr/local/bin/rackscreen power-final || /sbin/shutdown -h +0"

const SNIPPET = (path: string, install: string) =>
  `sudo ${install} -y nut-client
echo 'MODE=netclient' | sudo tee ${path}/nut.conf
sudo tee -a ${path}/upsmon.conf <<'EOF'
MONITOR apc@192.168.0.21 1 secondary mock-secondary secondary
SHUTDOWNCMD "/sbin/shutdown -h +0"
EOF
sudo systemctl enable --now nut-monitor
`
const ceilMinute = (secs: number) => Math.ceil(secs / 60) * 60
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))

export class MockPower {
  /** Seconds that were skipped. */
  private skipped = 0
  private at = 0
  private state: PowerState = { state: "idle" }
  private mains = true
  private charge = 100
  private since: number | null = null
  private backUntil = -1
  private signalled: number | null = null
  private log: (Omit<PowerLogEntry, "unix"> & { t: number })[] = []
  private measured: PowerStatus["measured"] = { app_stop_secs: null, hosts_off_secs: null, discharge: [] }
  private counts = { stopped: 0, total: 0, volumes: 0 }
  private pending = false
  private stamp: PowerStatus["setup"]["nut_applied"] = null
  private token = !mockHas("nosetup") && !mockHas("empty")
  private nut = !mockHas("noups")
  private away = new Set<string>()
  private version = 0
  private cfg: () => PowerCfg
  private password: () => boolean
  private mode: PowerCfg["mode"]
  private dark = false

  constructor(cfg: () => PowerCfg, password: () => boolean) {
    this.cfg = cfg
    this.password = password
    this.mode = cfg().mode
    const day = 86_400
    if (!mockHas("nosetup") && !mockHas("empty")) this.apply(-9 * day)
    else for (const m of [...MACHINES, ...cfg().extra_hosts]) this.away.add(m.name)
    if (!this.ready()) this.away.add("raspberrypi-5-16gb-1")
    if (this.ready()) {
      const tight = mockHas("tight")
      this.measured = {
        app_stop_secs: tight ? 240 : 74,
        hosts_off_secs: tight ? 150 : 62,
        discharge: [{ load_w: 63, pct_per_min: 4.1 }],
      }
      this.note(-6 * day, "outage_start", "on battery")
      this.note(-6 * day + 600, "trigger", "shutdown started: OnBattery (Real)")
      this.note(-6 * day + 600, "step", "stopping 22 apps in 3 groups")
      this.note(-6 * day + 640, "step", "22 of 22 apps stopped")
      this.note(-6 * day + 674, "app_stop", "apps stopped in 74 s", 74)
      this.note(-6 * day + 674, "fsd", "sending FSD")
      this.note(-6 * day + 675, "note", "FSD set on upsd")
      this.note(-6 * day + 676, "discharge", "4.1 %/min at 63 W")
      this.note(-6 * day + 736, "hosts_off", "all 4 hosts dark after 62 s", 62)
      this.note(-6 * day + 2400, "note", "restore pending from before the shutdown")
      this.note(-6 * day + 2520, "restore", "restore done")
    }
    if (!mockHas("empty")) {
      this.note(-7200, "outage_start", "on battery")
      this.note(-7100, "outage_end", "mains back")
    }
    this.begin()
  }

  /** Set up to the end, and tested. */
  private ready = () =>
    (["armed", "shutdown", "signal", "nosignal", "back", "failed", "tight"] as const).some((s) => mockHas(s))

  private begin() {
    if (mockHas("battery")) {
      this.cut()
      this.run(95)
    }
    if ((["shutdown", "signal", "nosignal", "back"] as const).some((s) => mockHas(s))) {
      this.cut()
      this.run(this.cfg().triggers.on_battery.secs + 21)
      if (mockHas("signal") || mockHas("nosignal")) this.run(STOP_SECS + DETACH_SECS - 5)
      if (mockHas("back")) {
        this.mains = true
        this.run(18)
      }
    }
    if (mockHas("failed")) {
      this.pending = true
      this.note(-60, "note", "step failed: the cluster did not answer within 900 s")
      this.state = { state: "restore_failed", error: "the cluster did not answer within 900 s" }
    }
    // what led to it is in the past
    this.skipped = 0
    for (const e of this.log) e.t -= this.at
    if ("since" in this.state) this.state = { ...this.state, since: this.state.since - this.at }
    if ("started" in this.state) this.state = { ...this.state, started: this.state.started - this.at }
    if (this.state.state === "fsd") this.state = { ...this.state, at: this.state.at - this.at }
    if (this.since !== null) this.since -= this.at
    if (this.signalled !== null) this.signalled -= this.at
    this.backUntil -= this.at
    this.at = 0
    this.zero = performance.now() / 1000
  }
  private zero = performance.now() / 1000

  private note(t: number, kind: string, text: string, secs?: number) {
    this.log.push({ t, kind, text, ...(secs === undefined ? {} : { secs }) })
  }
  private apply(t: number) {
    const c = this.cfg()
    this.stamp = {
      unix: Math.floor(Date.now() / 1000 + t),
      ups: c.nut.ups,
      failsafe_charge_pct: c.failsafe.charge_pct,
      failsafe_runtime_secs: c.failsafe.runtime_secs,
      offdelay_secs: c.ups_offdelay_secs,
      shutdowncmd: SHUTDOWNCMD,
    }
  }

  // ---------------------------------------------------------------- time

  private run(secs: number) {
    for (let i = 0; i < secs; i++) this.second()
  }
  private catchUp() {
    const now = performance.now() / 1000 - this.zero + this.skipped
    while (this.at + 1 <= now) this.second()
  }
  skip(secs: number) {
    this.catchUp()
    this.skipped += secs
    this.catchUp()
  }
  /** Everything on the UPS is off, the Pi too. */
  isDark(): boolean {
    this.catchUp()
    return this.dark
  }
  /** Cuts the power, or puts it back. */
  power(on: boolean) {
    this.catchUp()
    if (on && this.dark) {
      // the UPS switches its output on, and everything starts again
      this.dark = false
      this.mains = true
      this.since = null
      this.signalled = null
      this.away.clear()
      this.note(this.at, "note", "restore pending from before the shutdown")
      this.restore()
    } else if (!on) this.cut()
    else this.mains = true
    this.second()
  }
  private cut() {
    this.mains = false
  }

  private second() {
    this.at += 1
    if (this.dark) return
    const cfg = this.cfg()
    if (this.mode !== cfg.mode) this.changeMode(cfg.mode)
    if (this.mains) this.charge = Math.min(100, this.charge + 0.02)
    else this.charge = Math.max(0, this.charge - 100 / FULL)
    if (!this.nut) return
    if (!this.mains && this.since === null) {
      this.since = this.at
      this.backUntil = -1
      this.note(this.at, "outage_start", "on battery")
    }
    if (this.mains && this.since !== null) this.mainsBack()
    this.work(cfg)
    this.settle(cfg)
    if (this.signalled !== null && this.at - this.signalled >= PI_SECS) this.dark = true
  }

  private changeMode(mode: PowerCfg["mode"]) {
    const { state } = this
    const disarmed = this.mode === "armed" && mode !== "armed"
    this.mode = mode
    if (!disarmed || (state.state !== "stopping_apps" && state.state !== "waiting_volumes")) return
    if (state.kind !== "real" || state.trigger === "manual") return
    this.note(this.at, "note", "cancelled: power.mode is no longer armed; restoring")
    this.restore()
  }
  private mainsBack() {
    const { state } = this
    const shown = this.at - this.since! >= this.cfg().takeover_delay_secs
    this.since = null
    this.note(this.at, "outage_end", "mains back")
    if (shown) this.backUntil = this.at + 10
    if (state.state === "on_battery" || (state.state === "fsd" && state.kind === "dry"))
      this.state = { state: "idle" }
    else if (
      (state.state === "stopping_apps" || state.state === "waiting_volumes") &&
      state.trigger !== "manual"
    ) {
      this.note(this.at, "note", "cancelled: mains back before FSD")
      if (state.kind === "real") this.restore()
      else this.state = { state: "idle" }
    }
  }
  private start(kind: PowerRunKind, trigger: PowerTrigger) {
    const name = { runtime_left: "RuntimeLeft", on_battery: "OnBattery", charge: "Charge", manual: "Manual" }
    const run = { real: "Real", dry: "Dry", app_stop_test: "AppStopTest" }
    this.note(this.at, "trigger", `shutdown started: ${name[trigger]} (${run[kind]})`)
    this.state = { state: "stopping_apps", kind, trigger, started: this.at }
    this.counts = { stopped: 0, total: APPS, volumes: 0 }
    if (kind !== "dry") this.pending = true
  }
  private restore() {
    if (!this.cfg().restore.auto && !this.pressed)
      this.fail("waiting for Restore on the Power page (restore.auto is off)")
    else this.state = { state: "restoring", started: this.at }
    this.pressed = false
  }
  private pressed = false
  private fail(error: string) {
    this.note(this.at, "note", `step failed: ${error}`)
    this.state = { state: "restore_failed", error }
  }

  /** What the running step got done in this second. */
  private work(cfg: PowerCfg) {
    const { state } = this
    if (state.state === "stopping_apps") {
      const ran = this.at - state.started
      const dry = state.kind === "dry"
      if (!dry) {
        this.counts.stopped = Math.min(APPS, Math.floor((ran / STOP_SECS) * APPS))
        if (this.counts.stopped && ran % 8 === 0)
          this.note(this.at, "step", `${this.counts.stopped} of ${APPS} apps stopped`)
      } else if (ran === 1)
        for (const app of this.plan()!.flat()) this.note(this.at, "step", `would scale ${app} to 0`)
      if (ran >= Math.min(dry ? DRY_SECS : STOP_SECS, cfg.app_stop_timeout_secs))
        this.state = { ...state, state: "waiting_volumes", started: this.at }
    } else if (state.state === "waiting_volumes") {
      const ran = this.at - state.started
      const dry = state.kind === "dry"
      this.counts.volumes =
        dry || ran < 2 ? 0 : Math.max(0, VOLUMES - Math.floor(((ran - 2) / DETACH_SECS) * 7))
      if (ran >= Math.min(dry ? DRY_SECS : DETACH_SECS, cfg.volume_detach_timeout_secs)) this.finish(state)
    } else if (state.state === "restoring") {
      const ran = this.at - state.started
      // the counts of the stop stay until the first app is started
      if (ran === 4) this.counts = { stopped: 0, total: APPS, volumes: 0 }
      if (ran > 4) this.counts.stopped = Math.min(APPS, Math.floor(((ran - 4) / (RESTORE_SECS - 4)) * APPS))
      if (ran >= RESTORE_SECS) {
        this.note(this.at, "restore", "restore done")
        this.pending = false
        this.state = { state: "idle" }
      }
    }
  }
  private finish(run: { kind: PowerRunKind; trigger: PowerTrigger }) {
    if (run.kind === "app_stop_test" || run.kind === "real") {
      const secs = STOP_SECS + DETACH_SECS
      this.measured = { ...this.measured, app_stop_secs: secs }
      this.note(this.at, "app_stop", `apps stopped in ${secs} s`, secs)
    }
    if (run.kind === "app_stop_test") {
      this.pressed = true
      this.restore()
    } else if (run.kind === "dry") {
      this.note(this.at, "note", "dry run: would send FSD now")
      this.state =
        run.trigger === "manual"
          ? { state: "idle" }
          : { state: "fsd", kind: "dry", trigger: run.trigger, at: this.at }
    } else {
      this.note(this.at, "fsd", "sending FSD")
      this.note(this.at, "note", "FSD set on upsd")
      this.signalled = this.at
      this.state = { state: "fsd", kind: "real", trigger: run.trigger, at: this.at }
    }
  }
  private settle(cfg: PowerCfg) {
    if (this.mode === "off") {
      if (this.state.state === "on_battery") this.state = { state: "idle" }
      return
    }
    if (this.state.state === "idle" && this.since !== null)
      this.state = { state: "on_battery", since: this.since }
    const next = this.next(cfg)
    if (!next || next[1] > 0 || this.since === null || this.at - this.since < cfg.takeover_delay_secs) return
    const real = this.mode === "armed"
    const { state } = this.state
    const byHand =
      (state === "stopping_apps" || state === "waiting_volumes") &&
      "kind" in this.state &&
      this.state.trigger === "manual" &&
      this.state.kind !== "real"
    if (state === "on_battery" || byHand || (real && (state === "restoring" || state === "restore_failed")))
      this.start(real ? "real" : "dry", next[0])
  }

  // -------------------------------------------------------------- answers

  private runtime = () => Math.round((this.charge / 100) * FULL)
  ups(): UpsReading {
    this.catchUp()
    return {
      on_battery: !this.mains,
      low_battery:
        this.stamp !== null &&
        (this.runtime() < this.stamp.failsafe_runtime_secs || this.charge < this.stamp.failsafe_charge_pct),
      fsd: this.signalled !== null,
      charging: this.mains && this.charge < 100,
      charge_pct: Math.floor(this.charge * 10) / 10,
      runtime_secs: this.runtime(),
      load_pct: (LOAD_W / 900) * 100,
      input_v: this.mains ? 229 : 0,
      nominal_w: 900,
      offdelay_secs: this.stamp?.offdelay_secs ?? 20,
    }
  }
  private next(cfg: PowerCfg): [PowerTrigger, number] | null {
    if (this.since === null) return null
    const { runtime_left, on_battery, charge } = cfg.triggers
    const all: [PowerTrigger, number][] = []
    if (runtime_left.enabled) all.push(["runtime_left", Math.max(0, this.runtime() - runtime_left.secs)])
    if (on_battery.enabled) all.push(["on_battery", Math.max(0, on_battery.secs - (this.at - this.since))])
    if (charge.enabled) all.push(["charge", Math.round((Math.max(0, this.charge - charge.pct) / 100) * FULL)])
    return all.reduce<[PowerTrigger, number] | null>((a, b) => (a && a[1] <= b[1] ? a : b), null)
  }
  private hosts(cfg: PowerCfg): PowerHost[] {
    const gone = this.signalled === null ? -1 : this.at - this.signalled
    const all = [...MACHINES, ...cfg.extra_hosts.map((h) => ({ ...h, node: false, dark: 52 }))]
    return all.map(({ dark, ...h }) => ({
      ...h,
      connected: this.nut && !this.away.has(h.name) && (gone < 0 || gone < dark || mockHas("nosignal")),
    }))
  }
  private recs(cfg: PowerCfg, offdelay: number): PowerRecs {
    const apps = this.measured.app_stop_secs ?? 120
    const machines = this.measured.hosts_off_secs ?? 90
    const rest = 50 + offdelay
    const needs = apps + machines + rest
    const failsafe = Math.min(900, Math.max(machines, cfg.final_wait_secs) + rest)
    const before = Math.min(apps + 60, cfg.app_stop_timeout_secs + cfg.volume_detach_timeout_secs)
    const runtime = Math.max(
      ceilMinute(needs * 1.5),
      ceilMinute(Math.max(cfg.failsafe.runtime_secs, failsafe) + before)
    )
    return {
      shutdown_needs_secs: needs,
      runtime_left_secs: Math.min(3600, runtime),
      on_battery_secs: clamp(Math.floor(FULL / 120) * 60, 60, 600),
      charge_pct: clamp((runtime / FULL) * 100 + 10, 5, 95),
      failsafe_runtime_secs: failsafe,
      full_runtime_secs: FULL,
    }
  }
  private warnings(cfg: PowerCfg, ups: UpsReading | null, recs: PowerRecs | null, hosts: PowerHost[]) {
    const out: PowerWarning[] = []
    const failsafe = cfg.failsafe.runtime_secs
    const wait = cfg.final_wait_secs + 50 + cfg.ups_offdelay_secs
    if (ups && recs) {
      if (ups.runtime_secs! < recs.shutdown_needs_secs)
        out.push({
          kind: "not_enough_runtime",
          needs_secs: recs.shutdown_needs_secs,
          have_secs: ups.runtime_secs!,
        })
      if (ups.charging && ups.charge_pct! < 90) out.push({ kind: "charging", pct: ups.charge_pct! })
      const names = hosts.filter((h) => !h.connected).map((h) => h.name)
      if (names.length) out.push({ kind: "hosts_missing", names })
      if (failsafe < recs.failsafe_runtime_secs)
        out.push({ kind: "failsafe_short", failsafe_secs: failsafe, needs_secs: recs.failsafe_runtime_secs })
    }
    if (wait > failsafe && !out.some((w) => w.kind === "failsafe_short"))
      out.push({ kind: "final_wait_long", wait_secs: wait, failsafe_secs: failsafe })
    return out
  }
  private plan(): PowerStatus["plan"] {
    if (!this.token) return null
    const names = (space: string, ...apps: string[]) => apps.map((a) => `${space}/Deployment/${a}`)
    return [
      names("media", "sonarr", "radarr", "lidarr", "jellyfin", "prowlarr", "qbittorrent"),
      [
        ...names("monitoring", "grafana", "prometheus", "alertmanager"),
        ...names("plane", "web", "api", "worker", "space"),
        ...names("home", "homeassistant", "zigbee2mqtt", "mosquitto", "esphome"),
        ...names("tools", "paperless", "vaultwarden"),
      ],
      ["plane/StatefulSet/db", "plane/StatefulSet/redis", "tools/StatefulSet/postgres"],
    ]
  }
  private drift(cfg: PowerCfg): string[] {
    const s = this.stamp
    if (!s) return []
    const pairs: [string, unknown, unknown][] = [
      ["failsafe charge", `${s.failsafe_charge_pct} %`, `${cfg.failsafe.charge_pct} %`],
      ["failsafe runtime", `${s.failsafe_runtime_secs} s`, `${cfg.failsafe.runtime_secs} s`],
      ["UPS off-delay", `${s.offdelay_secs} s`, `${cfg.ups_offdelay_secs} s`],
      ["UPS name", s.ups, cfg.nut.ups],
    ]
    return pairs.filter(([, a, b]) => a !== b).map(([name, a, b]) => `${name}: ${a} → ${b}`)
  }
  private view(ups: UpsReading, hosts: PowerHost[]): PowerView | null {
    const { state } = this
    const cfg = this.cfg()
    const running = ["stopping_apps", "waiting_volumes", "fsd"].includes(state.state)
    const back = !running && this.at < this.backUntil
    if (!back && state.state === "idle") return null
    const takeover =
      back ||
      state.state === "fsd" ||
      (running && "kind" in state && state.kind !== "app_stop_test") ||
      (state.state === "on_battery" && this.at - state.since >= cfg.takeover_delay_secs)
    return {
      stage: back ? "power_back" : (state.state as PowerView["stage"]),
      takeover,
      dry: "kind" in state ? state.kind === "dry" : state.state === "on_battery" && this.mode === "dry",
      ups,
      next: this.next(cfg),
      trigger: "trigger" in state ? state.trigger : null,
      progress: {
        apps_stopped: this.counts.stopped,
        apps_total: this.counts.total,
        volumes_left: this.counts.volumes,
        hosts_up: hosts.filter((h) => h.connected).length,
        hosts_expected: hosts.length,
      },
      full_runtime_secs: FULL,
    }
  }

  private status(): PowerStatus {
    this.catchUp()
    const cfg = this.cfg()
    const ups = this.nut ? this.ups() : null
    const hosts = this.hosts(cfg)
    const recs = ups && this.recs(cfg, ups.offdelay_secs)
    this.version += 1
    return {
      running: true,
      mode: cfg.mode,
      nut_ok: this.nut,
      nut_error: this.nut ? null : "connect 127.0.0.1:3493: Connection refused (os error 111)",
      ups,
      state: this.state,
      fsd_error: mockHas("nosignal") && this.state.state === "fsd" ? "upsd refused the command" : null,
      view: ups && this.view(ups, hosts),
      hosts,
      recs,
      warnings: this.warnings(cfg, ups, recs, hosts),
      measured: this.measured,
      plan: this.plan(),
      restore_pending: this.pending,
      setup: {
        nut_setup: this.stamp !== null,
        nut_applied: this.stamp,
        nut_drift: this.drift(cfg),
        shutdowncmd: this.stamp !== null,
        token: this.token,
        service_account: this.token ? PERMISSIONS.map((p) => [p, true]) : null,
        k8s_error: null,
      },
      version: this.version,
    }
  }

  private setup() {
    const open = this.password()
    return {
      nut_setup: this.stamp !== null,
      password_set: open,
      ups: this.cfg().nut.ups,
      lan_address: this.cfg().lan_address || "192.168.0.21",
      tailnet_address: this.cfg().tailnet_address || "100.101.102.103",
      user: "secondary",
      password: open ? "mock-secondary" : null,
      upsmon_conf: open
        ? 'MONITOR apc@192.168.0.21 1 secondary mock-secondary secondary\nSHUTDOWNCMD "/sbin/shutdown -h +0"\n'
        : null,
      fedora: open ? SNIPPET("/etc/ups", "dnf install") : null,
      debian: open ? SNIPPET("/etc/nut", "apt install") : null,
      truenas: open
        ? {
            identifier: "apc",
            mode: "Secondary (Slave)",
            remote_host: "100.101.102.103",
            port: 3493,
            user: "secondary",
            password: "mock-secondary",
            shutdown_mode: "UPS reaches low battery",
          }
        : null,
      manifest: "# ServiceAccount, ClusterRole, ClusterRoleBinding (mock)\n",
    }
  }

  private act(action: PowerAction, confirm: string): [number, unknown] {
    const refuse = (error: string): [number, unknown] => [409, { error }]
    const { state } = this
    const free = state.state === "idle" || state.state === "on_battery"
    if (action !== "cancel" && !this.password())
      return [403, { error: "set a web password first (Settings)" }]
    if ((action === "shutdown-now" || action === "app-stop-test") && confirm.trim() !== "shutdown")
      return [400, { error: "type shutdown to confirm" }]
    switch (action) {
      case "shutdown-now":
        if (this.mode !== "armed") return refuse("arm the shutdown first (power.mode: armed)")
        if (!free) return refuse("a run is already going")
        this.start("real", "manual")
        break
      case "dry-run":
        if (!free) return refuse("a run is already going")
        this.start("dry", "manual")
        break
      case "app-stop-test":
        if (this.mode === "off") return refuse("power.mode is off; set it to Dry run or Armed first")
        if (!this.mains) return refuse("not while on battery")
        if (!free) return refuse("a run is already going")
        this.start("app_stop_test", "manual")
        break
      case "cancel":
        if (state.state === "fsd") return refuse("FSD was sent; there is no way back")
        if (state.state !== "stopping_apps" && state.state !== "waiting_volumes")
          return refuse("nothing to cancel")
        this.note(this.at, "note", "cancelled from the web UI")
        if (state.kind === "dry") this.state = { state: "idle" }
        else this.restore()
        break
      case "restore":
        if (state.state !== "idle" && state.state !== "restore_failed")
          return refuse("not while a run is going")
        this.pressed = true
        this.restore()
        break
      default:
        return [400, { error: "unknown action" }]
    }
    return [200, { ok: true }]
  }

  route(method: string, p: string, b: Record<string, unknown>): [number, unknown] | null {
    if (!p.startsWith("/power")) return null
    this.catchUp()
    if (method === "GET" && p === "/power") return [200, structuredClone(this.status())]
    if (method === "GET" && p === "/power/history") {
      const now = Date.now() / 1000
      const entries = this.log.map(({ t, ...e }) => ({ unix: Math.round(now + t - this.at), ...e }))
      return [200, { entries: entries.reverse() }]
    }
    if (method === "GET" && p === "/power/setup") return [200, this.setup()]
    if (method === "POST" && p === "/power/action")
      return this.act(b.action as PowerAction, String(b.confirm ?? ""))
    if (method === "POST" && !this.password()) return [403, { error: "set a web password first (Settings)" }]
    if (method === "POST" && p === "/power/token") {
      const t = String(b.token ?? "").trim()
      if (!t || /\s/.test(t)) return [400, { error: "paste the ServiceAccount token (one line, no spaces)" }]
      this.token = true
      return [200, { ok: true }]
    }
    if (method === "POST" && p === "/power/nut-setup") {
      this.apply(0)
      return [
        200,
        { ok: true, log: ["upsd.users: updated", "upsmon.conf: updated", "nut-server: restarted", "done"] },
      ]
    }
    return [404, { error: `no route ${method} ${p}` }]
  }
}
