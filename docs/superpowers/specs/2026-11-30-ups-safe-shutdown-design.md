# UPS safe shutdown: design

Date: 2026-11-30. Status: approved in brainstorming, awaiting spec review.

When mains power fails for longer than the UPS can carry, RackScreen stops the
cluster's apps cleanly and then lets every machine on the UPS power itself off,
so no data is lost and no SD card or Longhorn replica is corrupted. When mains
returns, the UPS power-cycles, everything boots, and RackScreen puts the apps
back. Users can change almost every setting; next to each setting the web UI
shows a recommendation computed from the UPS's own numbers and from measured
shutdown times.

Background found while brainstorming:
- UPS: APC Back-UPS BX1600MI (900 W nominal), USB into the RackScreen Pi 3B+.
  The Pi already runs NUT 2.8.1 (`usbhid-ups`, `upsd` on 0.0.0.0:3493, `upsmon`
  as primary with `/etc/killpower` and the `nutshutdown` systemd hook). UPS
  name `apc`.
- On the UPS: the 7 k3s nodes (3 HP EliteDesk control-plane/etcd on Fedora 44,
  4 Pi 5 workers on Debian 13), the RackScreen Pi, the network gear and a
  TrueNAS SCALE NAS (192.168.1.222, on the tailnet as `truenas-scale`,
  100.113.227.66).
- Pods mount the NAS live: `arr-stack-media-pv` uses `smb.csi.k8s.io`. Most
  other app data lives on Longhorn.
- Prometheus scrapes NUT through `nut-exporter` in the cluster, so it dies with
  the cluster. The shutdown logic must not depend on it.
- The Pi's addresses: eth0 192.168.0.21 (same subnet as the nodes, wired,
  fixed), wlan0 192.168.1.172, tailscale 100.125.40.71 (`raspberrypi`).
- On 2026-11-30 the Pi rebooted at 12:47 after an outage; afterwards the UPS sat
  at 36 % charge, ~522 s runtime at 7 % load (~63 W).

## 1. Who does what

NUT does the actual power-offs; RackScreen decides when, stops the apps first,
shows everything and helps with setup.

| Machine | Role | How |
|---|---|---|
| RackScreen Pi | NUT primary (exists) | `upsd` + `upsmon` primary; `SHUTDOWNCMD` becomes `rackscreen power-final` (section 5) |
| 7 k3s nodes | NUT secondary | `nut-client`, `upsmon` with `MONITOR apc@192.168.0.21 1 <user> <pass> secondary` |
| TrueNAS SCALE | NUT secondary | built-in UPS service, Mode "Secondary", remote host `100.125.40.71`, port 3493 |
| RackScreen service | brain | NUT client on `127.0.0.1:3493`; Kubernetes API with its own ServiceAccount |

No SSH keys and no TrueNAS API key are used. Only the Pi's address needs to
stay fixed; node and NAS addresses may change.

## 2. Outage flow

States (pure state machine in `core/power.rs`):
`Idle → OnBattery → Triggered → StoppingApps → WaitingVolumes → Fsd`, plus
`Cancelled` and `Restoring`.

1. **On battery** (`ups.status` contains `OB`) for `takeover_delay_secs`
   (default 5): state `OnBattery`, all four panels switch to the outage view
   (section 7). Shorter flickers are ignored and only logged.
2. **Trigger.** The first enabled trigger that hits wins (section 3). The
   reason is recorded. Triggers are only checked once the UPS has been on
   battery for `takeover_delay_secs`, so a flicker never starts a run, even
   with a part-charged battery.
3. **Stop apps** (`StoppingApps`), each step logged with its duration:
   1. Pause ArgoCD: save the replica count of the
      `argocd-application-controller` StatefulSet and scale it to 0, so
      self-heal does not undo the next steps.
   2. Cordon all nodes.
   3. Suspend all CronJobs outside `keep_namespaces` (save their `suspend`
      value).
   4. Scale Deployments and StatefulSets outside `keep_namespaces` to 0 in
      three groups, each group waiting until its pods are gone before the next:
      - **first**: workloads whose pods mount a NAS volume (a PVC bound to a PV
        with CSI driver `smb.csi.k8s.io` or `nfs.csi.k8s.io`, or an inline
        `nfs` volume), plus anything the user put in `order.first`;
      - **middle**: everything else;
      - **last**: `order.last`.
      Original replica counts go to the restore file before any change.
      DaemonSets are not touched.
   5. `WaitingVolumes`: wait until no Longhorn `volumes.longhorn.io` is
      `attached` (except volumes used by pods in `keep_namespaces`).
   The whole step has `app_stop_timeout_secs` (default 180) and the volume
   wait has `volume_detach_timeout_secs` (default 120). When either runs out,
   the run goes on to FSD anyway and the log says what was left.
4. **FSD.** RackScreen sends `FSD apc` to `upsd`. Every secondary sees the FSD
   flag and powers itself off. The Pi's primary `upsmon` also treats FSD as
   critical and runs its `SHUTDOWNCMD` (section 5), which waits for the other
   machines to go dark, then powers the Pi off. The `nutshutdown` hook tells
   the UPS to cut its output after the off-delay and to switch back on when
   mains returns (expected, not guaranteed: some Back-UPS models stay off
   when mains returns during the off-delay; the drills in section 11 check
   it).
   If the FSD does not reach `upsd` (three tries, e.g. a wrong password or no
   `nut.json`), nothing powers off. While on battery it is sent again every
   30 s until mains returns, with no give-up and also after the mode left
   `armed` (it counts as "after FSD"; NUT's low-battery failsafe still works
   meanwhile). When mains is back, or when it failed on mains (a manual *Shut
   down now*), the run ends in `RestoreFailed` ("FSD failed: …"); with
   `restore.auto` the restore is tried at the next tick (about a second
   later, not after the usual 5 minutes), otherwise it waits for *Restore
   again*.
5. **Mains returns before FSD** (`OL` again while in `Triggered`,
   `StoppingApps` or `WaitingVolumes`): the run is `Cancelled` and a restore
   starts right away. After FSD there is no cancel; the UPS power-cycle is
   expected to bring everything back.
   **Leaving `armed` before FSD** (mode set to `dry` or `off`) does the same
   for an automatic run: it is cancelled and the apps are restored. A manual
   *Shut down now* goes on, and after FSD nothing stops it.
   **Cancel** (web UI) also restores, but on battery a trigger that still
   holds starts the shutdown again at once; to stop an automatic shutdown,
   leave `armed`.
6. **Restore** (`Restoring`), after a cancel or on the first start after a
   boot with a pending restore file: wait until every node is `Ready` and the
   NAS is logged in to `upsd` (or `restore.timeout_secs`, default 900, runs
   out: restore anyway and warn). Then, in reverse group order: scale back to
   the saved counts, un-suspend CronJobs, uncordon nodes, scale the ArgoCD
   controller back. The restore file is deleted only when every step
   succeeded; a failed step stays listed in the web UI with a "Restore again"
   button, panel 3 shows "Restore failed", and with `restore.auto` (and the
   restore file still on disk) the restore is tried again every 5 minutes.
   `restore.auto: false` waits for that button instead.

A second outage during a restore starts a new run from the current state; the
restore file keeps the original counts (it is never overwritten with zeros).

## 3. Triggers and failsafe

RackScreen triggers (each can be switched off):

| Trigger | Config | Default |
|---|---|---|
| Runtime left below | `triggers.runtime_left.secs` | recommendation (section 4), 480 until measured |
| Time on battery above | `triggers.on_battery.secs` | recommendation, 600 until measured |
| Charge below | `triggers.charge.pct` | off |

The UPS low-battery flag (`LB`) is **not** a RackScreen trigger: at `LB` every
`upsmon` (secondaries and the Pi) shuts down by itself. It is the failsafe that
works even when the RackScreen service is dead. Its thresholds come from
`power.failsafe` and are written into `ups.conf` by `rackscreen nut-setup`
(`ignorelb` plus `override.battery.charge.low` and
`override.battery.runtime.low`), so NUT raises LB itself. Defaults: 10 %,
300 s. 300 s covers the failsafe path with the default `final_wait_secs`:
180 s wait + HOSTSYNC 15 s + FINALDELAY 5 s + the Pi's halt 30 s + off-delay
20 s = 250 s. The default runtime trigger (480 s) leaves 180 s before LB:
the 120 s app stop guess plus 60 s for the volumes to detach.

Master switch `power.mode`:
- `off`: nothing runs (the App stop test is refused too); the UPS still shows
  on the panels' normal `ups` role.
- `dry` (shown as "Dry run"): everything runs except the actions. The panels
  show the pill as `DRY · …` (e.g. `DRY · Stopping apps`), and the log lists each workload that *would* be scaled and the FSD that
  *would* be sent. Default after install.
- `armed`: real. The web UI allows `armed` only while the setup check
  (section 6) passes; if it later fails, the mode stays armed but the page
  shows a red warning.

## 4. Recommendations

Measured numbers (stored in `power-log.jsonl`, newest wins; defaults until a
measurement exists):
- `app_stop`: duration of step 3, from the App stop test or a real run. Default
  120 s.
- `hosts_off`: FSD until every expected host stops answering ping, measured by
  `power-final` (section 5). Default 90 s.
- `ups_offdelay`: `ups.delay.shutdown` (now 20 s).
- `discharge`: charge drop per minute at load W, from every real outage.

Recommendations:
- **Shutdown needs** = `app_stop + hosts_off + HOSTSYNC (15 s) + FINALDELAY
  (5 s) + ups_offdelay + 30 s` (the 30 s covers the Pi's own power-off;
  HOSTSYNC and FINALDELAY are upsmon's waits before `SHUTDOWNCMD`).
- **Runtime trigger** = shutdown needs × 1.5, and never below
  `max(failsafe runtime, recommended failsafe runtime) + min(app_stop + 60 s,
  app_stop_timeout_secs + volume_detach_timeout_secs)`, so NUT's LB does not
  come while the apps are still stopping or the Longhorn volumes are still
  attached (60 s for the volume wait; never more than the two step timeouts
  let the run take before FSD). Rounded up to a whole minute, at most
  3600 s. With the defaults: max(420, 300 + 180) = 480 s, the default.
  Using the larger failsafe means applying the failsafe recommendation never
  breaks `runtime_left.secs ≥ failsafe.runtime_secs`.
- **Full-battery runtime at the current load** = `battery.runtime /
  (battery.charge / 100)`, labelled as an estimate. When at least one real
  outage was logged, the measured discharge rate at a similar load (±20 %)
  replaces it.
- **Time-on-battery trigger** = min(10 min, half the full-battery runtime).
  Short outages ride through; long ones shut down early and keep charge for a
  second outage, which is also easier on the battery.
- **Charge trigger** = the charge at which the estimated runtime equals the
  runtime trigger, plus 10 points.
- **Failsafe runtime** = `max(hosts_off, final_wait_secs) + HOSTSYNC +
  FINALDELAY + 30 s + ups_offdelay` (the larger of the UPS's and the config's
  off-delay): on LB the Pi waits for the hosts up to `final_wait_secs`, so
  the recommendation never asks for less than the final-wait warning below.
  At most 900 s (the config's maximum), so it can always be applied.
  250 s with the defaults, under the 300 s default.

Every setting shows: current value, recommended value, an "Apply
recommendation" button, and one line saying where the number comes from.

Warnings on the Power page only (no badge on the nav item: the sidebar has
no badge slot); the ServiceAccount one shows in the setup checklist:
- "Shutdown needs ~N min, the UPS has only M min now" (red).
- "Battery at N %, still charging" while `CHRG` and charge < 90 %.
- "N/M hosts protected: <names> not connected."
- "Failsafe runtime (N s) is shorter than the machines need (M s)", against
  the failsafe recommendation above.
- When `final_wait_secs + HOSTSYNC + FINALDELAY + 30 s + ups_offdelay`
  exceeds `failsafe.runtime_secs`: on the failsafe path the Pi may wait
  longer than the battery lasts; `power-final` then stops waiting once the
  battery is down to its reserve (section 5), so a slow machine may lose
  power. A warning, not an error; never shown with the defaults (250 s
  against 300 s), and left out when the failsafe warning above already
  shows.
- "ServiceAccount cannot <verb> <resource>" from the setup check.

## 5. Final step on the Pi: `rackscreen power-final`

`rackscreen nut-setup` sets the Pi's `upsmon.conf`:

```
SHUTDOWNCMD "/usr/local/bin/rackscreen power-final || /sbin/shutdown -h +0"
```

`power-final` runs as root from `upsmon`, not from the service, so it also
works when the service is dead. It:
1. reads only `/var/lib/rackscreen/power-hosts.json`, written by the service:
   the node InternalIPs and `power.extra_hosts` (only entries that parse as
   IP addresses; the others are dropped and logged), `final_wait_secs` (held
   to 30..=900 whatever the file says), the `upsc` target
   (`ups@host:port`) and `power.ups_offdelay_secs`. It never reads
   `config.yaml`;
2. every 2 s reads the battery with `upsc` and pings the hosts (`ping -c 1
   -W 1 -- <ip>`) until none answers or `final_wait_secs` (default 180) runs
   out. `upsc` is run by absolute path (`/usr/bin/upsc`, else `/bin/upsc` on
   Debian 12), never via PATH, and killed after 5 s. Only a reading that
   says the battery is going stops the wait early:
   - `battery.runtime` at or below the Pi's halt (30 s) + the off-delay (the
     larger of the file's and `ups.delay.shutdown`) + 20 s margin (70 s by
     default);
   - no `battery.runtime`, but `ups.status` holds `LB` (the UPS itself says
     the battery is low).
   Anything else keeps waiting, bounded by `final_wait_secs` as without a
   battery check: `FSD` alone without a runtime, `upsc` missing, `upsd` down
   or silent. Stopping early on a guess would be the data loss this avoids:
   the UPS cuts every machine about `ups_offdelay` seconds after the Pi is
   off. The first reason the battery could not be read is logged once
   (stderr and the power-log note);
3. appends `hosts_off` to the power log (only when every host went dark; a
   timeout or an early stop is a note);
4. runs `systemctl poweroff`.

If the hosts file is missing or broken it waits `final_wait_secs` (watching
the battery the same way) and powers off anyway.

## 6. Setup

**`rackscreen nut-setup`** (root helper, sudoers entry added by `rackscreen
install`, same pattern as `tailscale-setup`; started from the web UI, which
refuses it without a web password). Idempotent; backs up each file it changes
to `<file>.rackscreen.bak` once. It holds an flock on
`/run/rackscreen-nut-setup.lock` (a second run fails at once), refuses
symlinked NUT files before changing anything, and replaces each file through
a synced temp file with the old owner and mode, renamed over it. It writes:
- `upsd.users`: user `rackscreen` (`actions = FSD`) and user `secondary`
  (`upsmon secondary`), both with random passwords. Passwords are stored in
  `/var/lib/rackscreen/nut.json` (0600, service user).
- `upsmon.conf`: `SHUTDOWNCMD` above, `HOSTSYNC 15`, `FINALDELAY 5`.
- `ups.conf`: `ignorelb`, the two `override.battery.*.low` values, `offdelay`
  from `power.ups_offdelay_secs` (default 20).
- Then restarts the driver, `upsd` and `upsmon`, always (an earlier run may
  have written the files and failed to restart).
- Only after that restart succeeded: `/var/lib/rackscreen/nut-setup.ok` (0600,
  service user) with the applied UPS name, failsafe values, off-delay and the
  live `SHUTDOWNCMD` read back from `upsmon.conf`. A run removes the old one
  first, so a failed run leaves none.

**Kubernetes access.** The current kubeconfig is read-only, so the Power page
shows a manifest for the GitOps repo: namespace-less ClusterRole
`rackscreen-power` + ServiceAccount `rackscreen-power` in `kube-system` + a
token Secret. Rights: get/list/patch on `deployments`, `statefulsets`,
`cronjobs`, `nodes`; get/list on `pods`, `persistentvolumes`,
`persistentvolumeclaims`, `volumes.longhorn.io`. (Scaling is a merge patch of
`spec.replicas`, so no `/scale` subresource rights are needed.) The user pastes the token on
the Power page; RackScreen builds its own client from the existing kubeconfig's
server and CA plus that token, and stores the token in
`/var/lib/rackscreen/power-token` (0600).

**Setup checklist** on the Power page, each with a live check:
1. NUT set up: `nut.json` and the `nut-setup.ok` stamp exist. Shows the
   applied values and flags drift when `power.failsafe` or
   `power.ups_offdelay_secs` (or the UPS name) differ from the stamp ("run
   nut-setup again").
2. Each expected host connected to `upsd` (`LIST CLIENT apc`; IPs mapped to
   node names via the API and to `extra_hosts`). For a host that is missing,
   a copy-paste snippet: Fedora (`dnf install nut-client`) or Debian
   (`apt install nut-client`), the `upsmon.conf` lines with the secondary
   password filled in, `nut.conf` `MODE=netclient`, enable `nut-monitor`.
   TrueNAS: the UPS service fields to fill in.
3. ServiceAccount works (a `SelfSubjectRulesReview` covers every verb above).
4. The Pi's `SHUTDOWNCMD` is `power-final` (from the stamp).

Arming needs every item done and no drift.

## 7. Panels

When `OnBattery` or later, all four panels leave their roles and show the
outage view, like a show takes over the rack. It overrides night mode but
keeps night brightness. Panel order follows `shows.order`.

1. **Runtime**: large minutes left, ring drains with runtime / full-battery
   runtime.
2. **Next trigger**: countdown and rule ("Shutdown in 4:12", pill "runtime").
   After a trigger: "Shutting down".
3. **Progress**: "Apps 14/22 stopped", "Volumes 3 left", then
   "Hosts 5/8 off".
4. **Load**: watts (`ups.load` × 900 W / 100), charge %, hosts protected
   ("8/8").

`dry` shows the pill on every panel as `DRY · …` (e.g.
`DRY · Stopping apps`). When mains returns:
"Power back" for 10 s, then normal cycling. While restoring after a boot,
panel 3 shows "Restoring apps N/M" on top of normal cycling (that panel
only); after a failed restore it shows the apps put back so far with a red
"Restore failed" pill until a restore succeeds. The look of
these four views is picked from browser mockups before the build, in the P2
style (Outfit, no gradients, no icons above numbers).

The normal `ups` role reads from the NUT client when `power.nut` is reachable
and falls back to Prometheus otherwise.

## 8. Web UI: Power page

New top-level nav item "Power".
- **Status card**: UPS status, charge, runtime, load W, input voltage, mode
  (off/dry/armed), current state and step, connected hosts with last-seen.
- **Setup checklist** (section 6).
- **Triggers & failsafe**: each setting with value, recommendation and
  "Apply recommendation".
- **Stop order**: namespaces and workloads in first / middle / last groups
  (auto-detected NAS writers pre-filled in first), keep list, per-workload
  exclude. Shows the plan as it would run now.
- **Actions** (all but Cancel need a web password to be set: without one the
  API answers 403 "Set a web password first", the page says so and disables
  them; the real ones also need typing `shutdown`):
  - *Dry run*: runs the flow in `dry` with a simulated outage; shows each step
    and what it would touch.
  - *App stop test*: real steps 3.1–3.5 then an immediate restore, no FSD;
    measures `app_stop`. Refused in mode `off`.
  - *Shut down now*: the real flow from step 3 on, e.g. before maintenance.
  - *Cancel*: allowed before FSD, even without a web password; restores (and
    re-fires while a trigger holds, see section 2).
  - *Restore again*: only when a restore failed or `restore.auto` is false.
- **History**: the power log as a list of events (outage start and end,
  trigger, FSD, restore, measurements), newest first, not one row per outage.

API (crate `web`, module `power.rs`): `GET /api/power`,
`GET /api/power/history`, `GET /api/power/setup` (the secondary password and
the snippets that carry it only while a web password is set),
`POST /api/power/action` (`{ action: "dry-run" | "app-stop-test" |
"shutdown-now" | "cancel" | "restore", confirm }`), `POST /api/power/nut-setup`,
`POST /api/power/token` (token and nut-setup also need a web password).
Settings go through the existing config API, which refuses a save that
would make the config armed without a web password (arming, or clearing the
password while armed). A config that already was armed without a password
(e.g. edited by hand) can still be saved for other changes, so nothing gets
locked out; the power actions stay refused until a password is set. `VITE_MOCK` gets power data
including one outage in progress.

## 9. Config

```yaml
power:
  mode: dry                      # off | dry | armed
  nut: { host: 127.0.0.1, port: 3493, ups: apc }
  triggers:
    runtime_left: { enabled: true, secs: 480 }
    on_battery:   { enabled: true, secs: 600 }
    charge:       { enabled: false, pct: 50 }
  failsafe: { charge_pct: 10, runtime_secs: 300 }
  ups_offdelay_secs: 20
  takeover_delay_secs: 5
  app_stop_timeout_secs: 180
  volume_detach_timeout_secs: 120
  final_wait_secs: 180
  keep_namespaces: [kube-system, longhorn-system, tailscale, kured, external-secrets, pihole]
  order: { first: [], last: [] }  # "ns/*" or "ns/Kind/name"
  exclude: []                     # "ns/Kind/name"
  restore: { auto: true, timeout_secs: 900 }
  extra_hosts:
    - { name: truenas-scale, ip: 100.113.227.66 }
  lan_address: 192.168.0.21       # the Pi, as the k3s nodes reach it
  tailnet_address: 100.125.40.71  # the Pi, as TrueNAS reaches it
```

`extra_hosts` and both addresses default to empty; the values above are this setup's.

`argocd` is never in the scale plan: it is paused and resumed (section 2).
`pihole` is kept by default because stopping it takes down DNS for the house
during the outage. Validation: secs/pct ranges, `runtime_left.secs` ≥
`failsafe.runtime_secs`, known namespace names only warn (a namespace may not
exist yet).

## 10. Code layout

- `crates/sources/src/nut.rs`: NUT network protocol over tokio TCP: `LIST VAR`,
  `LIST CLIENT`, `USERNAME`/`PASSWORD`, `FSD`. Poller every 2 s emitting the
  existing `Event::Ups` plus a new `Event::NutClients`. Reconnects with
  backoff.
- `crates/core/src/power.rs`: state machine (inputs: UPS snapshot, clock,
  config, step results; outputs: actions to run and view state) and the
  recommendation math. No I/O.
- `crates/sources/src/k8s_power.rs`: executor behind a trait (`pause_argocd`,
  `cordon`, `suspend_cronjobs`, `scale_group`, `volumes_attached`,
  `restore`), real kube implementation plus a fake for tests. Restore file
  `/var/lib/rackscreen/power-restore.json`, log
  `/var/lib/rackscreen/power-log.jsonl`.
- `crates/app`: power task wiring state machine, NUT poller, executor and the
  panel takeover.
- `crates/ops/src/nut_setup.rs` and `power_final.rs`; `src/main.rs` gets the
  `nut-setup` and `power-final` subcommands; `install.rs` adds `nut-setup` to
  the sudoers drop-in.
- `crates/render`: the four outage views; goldens.
- `crates/web/src/power.rs` and `web/src/pages/power` (+ mock data).

## 11. Testing

- Unit (`core/power.rs`): trigger precedence, takeover debounce, cancel on
  mains return before FSD, no cancel after FSD, each timeout leading to FSD,
  `dry` emitting no actions, second outage during restore keeps the original
  counts, recommendation math against hand-computed numbers.
- NUT client against a scripted fake `upsd` (tokio listener): var parsing,
  client list, auth, FSD, reconnect.
- Executor flow with the fake: group order, NAS-writer detection from PV
  fixtures, restore file round trip, partial restore failure.
- `power-final` with a fake pinger and a fake battery: all-dark, timeout,
  missing hosts file, a draining battery, a silent `upsd`, bad host entries,
  the final-wait bounds.
- Goldens for the four outage views (dry and armed).
- On the Pi, with Silke watching, in this order:
  1. `nut-setup`, secondaries on all 8 hosts, checklist green.
  2. Dry run.
  3. App stop test (measures `app_stop`, checks restore).
  4. First full unplug drill in `dry`: UPS unplugged from the wall until the
     trigger. Watch the `DRY ·` panels and the history (every workload it
     would stop, the FSD it would send) and check that nothing is stopped;
     plug back in well before the failsafe runtime (NUT's LB shuts down in
     any mode). An unplug that lasts longer than planned must never start a
     real shutdown on the first try.
  5. Full drill, a later and separate one: `armed`, UPS unplugged from the
     wall, *Shut down now* (or wait for a trigger). Check that every host
     powers off before the UPS cuts output, that the UPS switches back on when
     plugged in (expected, not guaranteed), that everything boots and that
     apps come back.
  6. Same drill but plug mains back in during the UPS off-delay: some Back-UPS
     models stay off in that case. If the BX1600MI does, document it and add
     the fix (e.g. `shutdown.reboot` when mains is present) as a follow-up.
  BIOS "power on after AC loss" must be on for the EliteDesks and the
  TrueNAS box before step 5. The plan's Task 12 adds drills for a flicker
  under 5 s with a low battery, a refused FSD, and the failsafe path with the
  service stopped (time LB → HOSTSYNC → power-final → Pi halt).

## 12. Out of scope

- Notifications (Home Assistant, ntfy): later, if wanted.
- Tailscale on the k3s nodes: they use the Pi's LAN address.
- Shutting down machines that are not NUT secondaries (no SSH path).
- Battery health or replacement prediction.
