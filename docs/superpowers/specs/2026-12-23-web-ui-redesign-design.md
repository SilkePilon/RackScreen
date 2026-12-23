# Web UI redesign

Date: 2026-12-23

## Goal

Replace the whole web UI with a new one in the style of Arc (uiarc.dev). The
current one is grey, spread over 19 pages, full of terms nobody explains, and
nothing on it moves. The new one shows the rack itself: live discs, a timeline
you drag, and pictures instead of help text.

The approved mockup is "A2": `.superpowers/brainstorm/ui-redesign/dist/d.html`
(source in `src/d`). Where this document and the mockup differ, this document
wins. Power and Settings have no mockup; they are described here.

## Decisions

| Subject | Decision |
|---|---|
| Feel | Calm premium, pure Arc. Light and dark are equal |
| Accent | Neutral black and white. Color only for data and widget blocks |
| Panels | Clean floating discs, no bezel |
| Navigation | One floating dock: Home, Screens, Shows, Sources, Power, Settings, search |
| Changes | Apply at once, with Undo. No save bar |
| Words | "Widget" replaces "role", "source" replaces "integration" |
| Technical settings | Only under Settings, Advanced |
| Timeline | Every screen repeats its own loop, with its own marker |
| Home | The start of "Now and next" is visible above the dock |
| Components | Free Arc items plus our own. No Arc Pro code, no copies of it |
| Devices | Mostly desktop; everything also works at 390 px |

The API and the config file keep the word `role`. Only the UI says "widget".

## Not in this project

- A synced mode where all screens restart together.
- Several racks, user accounts, drag and drop between browser tabs.
- New widgets, sources or shows.
- A redesign of the panels' own pictures.

## Pages

| Page | Path | Replaces |
|---|---|---|
| Home | `/` | Overview |
| Screens | `/screens` | Screens |
| Shows | `/shows` | Shows, GIFs |
| Sources | `/sources`, `/sources/:id` | the nine integration pages |
| Power | `/power` | Power |
| Settings | `/settings` | Display, System, Tailscale |
| Advanced | `/settings/advanced` | Calibrate, Logs, YAML, technical rows |

Old paths redirect, so bookmarks keep working: `/integrations/gifs` to
`/shows`, other `/integrations/*` to their source, `/display`, `/system` and
`/connections/tailscale` to `/settings`, `/calibrate` and `/logs` to
`/settings/advanced`. Login and "not found" get the new style too.

### Dock

- Icons; the current page and the one you point at or focus unfold their name.
- While a show or a held widget runs, a small picture, its name, the seconds
  left and a stop button sit inside the dock.
- After a change, a tray above the dock says what changed, with Undo. It
  stays 8 s, and stays longer while pointed at or focused.
- Search opens with the last icon, `/` or Ctrl+K. It finds pages, widgets
  (show now, put on a screen), shows (play), sources, and every setting in the
  table below by name.
- The light and dark switch is at the top right on every page except Shows,
  and in Settings and search. It has three values in Settings: light, dark,
  system.

### Home

1. **Status line.** One sentence. "Everything is running" unfolds to nodes,
   pods, alerts, rack power, UPS and Pi temperature. When a widget on a screen
   has no data it becomes "Printer on Screen 2 has no data" with the reason and
   a button to its source. A source that fails without being on a screen is
   named in the same line: "Everything on the rack is running, Bambu Lab is
   offline". On battery the line says so first and links to Power.
2. **Four live discs** with widget name, seconds left, loop line and "Then X".
   A click opens the widget library and shows the pick on that disc for 30 s.
   The title is about 238 px above the bottom of the window, so the next
   section always starts in view.
3. **Now and next.** The next two minutes in real time (50 s on phones). Rows
   are screens, the left edge is now, blocks slide left and the current one
   shrinks. Rows are not in step, because the rack is not.
4. **Quick play.** Six shows: the last played first, then the rest of the
   rotation.
5. **Last 24 hours.** CPU, memory, temperature and rack power, one shared
   cursor. Without enough data a chart says "Collecting, the line starts in a
   few minutes".

### Screens

- Four discs with name and time left, then the timeline.
- One track per screen, all on the same scale (seconds from the start of the
  loop). A track is as long as its own loop; a dashed block after it says
  "Starts again".
- **Marker per track**: a dot with a line, at the place of that screen in its
  loop. When a dwell is over but the rack makes the screen wait for its turn,
  the marker rests at the end of the block and the disc says "Next up". The
  marker passes behind the block's text.
- Drag a block to move it, also to another screen. Pull its edge for its time:
  steps of 5 s, 3 to 300 s. Near a screen edge on phones the page scrolls along.
- A click opens the inspector: picture, what it shows, source link, exact
  seconds, screen, Show now, Remove.
- Keyboard: arrows move, Shift with arrows changes time, Enter opens, Delete
  removes, Escape cancels a drag.
- The plus button opens the library: a grid of real pictures with search and
  categories. Widgets whose source is not set up are dimmed and lead to it.
- A screen keeps at least one widget (the config requires it). Removing or
  dragging away the last one is refused with "Screen 2 needs one widget".
- Below 820 px: one screen at a time, chosen by disc, with a vertical track.
- A widget that cannot show right now (Sen at night, PortWatch without data) is
  skipped by the rack. Its block is hatched and the inspector says why.

New widgets get the screen's `cycle_secs`. An edited time is written to that
entry only, as `{ role, secs }`.

### Shows

- A wide moving picture of the chosen show, sharp inside the four discs and
  faded between them, with name, length, previous, next and "Play on the rack".
- A grid of all shows: a still, moving when pointed at. Each has Play and a
  switch "In the rotation". The last one in the rotation cannot be switched
  off.
- Schedule in one sentence with fields in it: "Play a show every [15] minutes",
  with an on/off switch. It also says when the next one comes.
- Arrangement: the four discs in a row, draggable, "as they hang from left to
  right", plus the gap between two screens in millimetres.
- GIFs: a grid of saved GIFs, each with its own picture, memory use, Play (all
  screens, 10 s), Rename and Delete. "Add GIF" opens search (GIPHY, Tenor) or a
  pasted link. One memory line shows how many more fit; the details open from
  it.

### Sources

- Problems first, as a panel with the affected widget, the reason, the way to
  fix it and the field that fixes it.
- Then connected sources: logo, one line of live detail, its widgets as small
  pictures (bright when on a screen) and four places for the screens. Pointing
  at a widget lights the screens that show it.
- Then sources that are not set up, with the widgets you would get.
- Opening a row shows its settings, its widgets (each can be put on a screen)
  and Disconnect. Fields that most people never touch (namespace, service,
  port, poll interval) sit under "More" in that row.

| Source | Contains |
|---|---|
| Kubernetes | kubeconfig, Prometheus, ignored alerts, Argo CD |
| UPS | status only; settings are on Power |
| Electricity Maps | zone, token |
| Weather and sky | location (typed, or from the browser, with a link to a map), weather, rain, ISS elevation |
| Sen | frame rate; needs location and ISS |
| Downloads | Radarr, Sonarr, Lidarr, qBittorrent |
| Jellyfin | address, key |
| Spotify | client ID, login in three steps |
| Bambu Lab | cloud login or local address, printer |
| Home Assistant | address, token, entities with live preview |
| GitHub | token, watched repositories |
| Artificial Analysis | key, seconds per page |
| PortWatch | nothing to set |
| GIF search | GIPHY and Tenor keys, content rating |

### Power

The page explains the outage plan as a timeline, in the same language as the
Screens page.

1. **State**: a large disc with charge and runtime, then one sentence: "On
   mains, the battery lasts 49 min". Rack power, input voltage and load follow.
   Mode is a choice of three with a sentence each: off, dry run, armed.
2. **What happens when the power fails**: one track from "Power fails" to
   "UPS off", with blocks for screens show the outage, wait, apps stop, volumes
   detach, machines off, and a separate zone for the failsafe. Block lengths
   come from measured times when there are any, otherwise from the timeouts, and
   the picture says which. The enabled trigger that fires first is marked. The
   triggers (runtime left, time on battery, charge) are handles or fields next
   to it. Warnings appear at the place on the track where they apply.
3. **During an outage** the same track gets a live marker, with counts for
   apps, volumes and machines, and Cancel.
4. **Machines**: every host with its connection, plus other machines on the UPS
   (name and IP address).
5. **Test and act**: Dry run, Test stopping apps, Restore, and Shut down now.
   Shut down now keeps typing "shutdown" as the confirmation.
6. **Setup**: the checklist with commands and snippets. It is open until every
   check passes, then it is one line, "Setup is complete".
7. **History**: the event log.
8. "More": timeouts, off-delay, takeover delay, stop order, namespaces that
   keep running, exclusions, addresses.

All safety rules stay: armed needs a password, leaving armed stops an automatic
shutdown, and the server checks both. Changes to `power.mode`, triggers and
failsafe ask first when the UPS is on battery.

### Settings

| Section | Contents |
|---|---|
| Display | brightness, night (follow the schedule, on, off), sleep and wake time on one 24-hour track |
| Transitions | style as moving previews on a disc, direction, length, random, own style for shows, Try it on the rack |
| Access | password, addresses with QR code, Tailscale (login, state, devices, SSH, HTTPS, log out) |
| This Pi | model, temperature, memory, disk, uptime, network, undervoltage warnings |
| Updates | version, what is new, Update with progress |
| Appearance | light, dark, system |
| Advanced | link to the Advanced page |

**Advanced** has five tabs:

- Calibration: the four discs with rotation, mirror, identify and test pattern,
  and pins and bus under each.
- Rendering: frames per second, SPI chunk, SPI clock, one screen at a time.
- Thresholds: hot CPU, memory and temperature.
- Configuration: YAML editor, download, upload, web address and port, restart
  the panels.
- Logs: live log with filter, level, pause and copy.

Every key in `SETTINGS` (`web/src/lib/settings.ts`) keeps a place. A test fails
when a key has none.

## How changes work

### In the browser

- A change shows at once and is sent at once. Sliders and dragged edges send on
  release, typed fields on blur or Enter.
- Changes are sent one after the other. A failed one is rolled back in the UI,
  and the tray says why with "Try again".
- Undo sends the previous values back. It covers the last 20 changes of this
  tab, also with Ctrl+Z outside text fields. If the value has changed on the Pi
  since, Undo says so and does nothing.
- Secrets have no Undo, because the browser never gets the old value. The tray
  only says "Saved".
- Two kinds of change ask first, and say what will happen: those that restart
  the panels (pins, rotation, mirror, SPI, frame rate) and those that restart
  the service (password, port, address).
- A change made elsewhere (other tab, YAML, SSH) arrives with the status poll:
  the status carries a `config_rev`, and the UI reloads the config when it
  differs.

### `PATCH /api/config`

Body: `{ "set": { "screens.0.roles": [...], "shows.every_mins": 20 },
"expect": { "shows.every_mins": 15 } }`.

- The server loads the stored config, sets the paths, runs the same checks as
  `PUT`, saves, and applies. An unknown path or a bad value answers 400 and
  changes nothing. Several paths succeed or fail together.
- `expect` is optional; when a stored value differs the answer is 409 with the
  current config. Undo uses it.
- Secret paths follow the existing rule: `null` keeps, `""` clears.
- The answer has the masked config, `rev`, and `apply`: `none`, `live`,
  `monitor` or `process`.
- `PUT /api/config` and the YAML endpoints stay, and use the same apply code.

### Live apply

Today almost every save restarts the monitor: the panels go dark for about a
second and all data is fetched again. That does not fit "changes apply at once".

`restart_kind` becomes `apply_kind`:

| Kind | When |
|---|---|
| `process` | anything in `web` |
| `monitor` | number of screens, `spi`, `cs`, `dc`, `rst`, `rotate`, `hflip`, `hz`, `display.fps`, `display.spi_chunk` |
| `live` | everything else |
| `none` | nothing changed, or only `gif_search` |

Live changes go `web` to supervisor (`SupervisorCmd::Apply`) to
`Monitor::apply(&Config)`, which does two things.

**1. Sources.** The spawned source tasks move into a `SourceSet`. Each source has
a key, the settings it was started with, and its own cancellation token (a child
of the monitor's). `reconcile(&Config)` stops sources that are gone or changed,
waits for them to end, and starts new ones. Untouched sources keep running, so
moving a widget fetches nothing. Starting the monitor uses the same function, so
there is one code path. When a source stops or changes, the model forgets its
data.

**2. The render loop** gets `Control::Apply(LiveConfig)`: loops, thresholds, night
window, brightness, transitions, show schedule, the "configured" flags, GIF and
entity names. It empties the event queue once more before it applies, because
GIF and Home Assistant events carry list positions. Decoded GIFs move to their
new position by URL.

A loop edit keeps the picture on the panel: when the current entry is still in
the list, the screen stays on it with the same time elapsed. When it is gone the
screen changes to the next entry in the normal transition.

If applying fails, the supervisor falls back to a monitor restart and logs why.

## Other backend work

### Status

`GET /api/status` gets, per screen: `entry` (place in the list, because a widget
can be in a loop twice), `elapsed_secs`, `dwell_secs`, `waiting` (dwell over,
waiting for its turn), `next` (the entry that comes, after skipping those that
cannot show), and `hold` (`role`, `left_secs`). For the rack: `play` (id, title,
kind, seconds left), `next_show_secs` and `config_rev` (a hash of the
config file, so an edit over SSH counts too). Existing fields stay.

The browser moves markers between polls on its own clock, and glides to the
reported place when it is off by more than 0.3 s.

### Show now and stop

- `POST /api/control/show` `{ "role", "screen", "secs" }` holds any widget on
  one screen, or on all without `screen`, for 3 to 300 s (30 by default). It
  does not have to be in that screen's loop. Its source is started when needed
  and stopped after. The loop waits and continues where it was. Refused during a
  show, at night and during a power takeover, with the reason in the answer. A show
  that starts ends every hold.
- `POST /api/control/stop` ends holds and the running show, with the show's own
  transition out.
- `POST /api/control/role` stays for existing users of the API.

### Sources

`GET /api/sources` gives per source: id, name, `state` (`connected`,
`waiting`, `attention`, `off`), detail, seconds since the last update, problem,
fix and its widgets. Problems are sentences for people ("The printer does not
answer at 192.168.1.50."), and never contain secrets.

Only 8 of the links report their state today. `Event::Link` gets an optional
reason, and these start to report: UPS, ISS, Sen, Jellyfin, Radarr/Sonarr/Lidarr,
Home Assistant, Spotify, Bambu Lab, Artificial Analysis, PortWatch.

`GET /api/roles` adds `source`, `color` and `available` with a reason.

### History

`GET /api/history` returns 24 hours of cluster CPU, memory, hottest node and rack
power: 288 points of five minutes, `null` where there was no data. A small ring
in the hub collects them, so it survives monitor restarts. It is written to the
state directory every 30 minutes and on a clean stop, and read at start.

### Pictures

- Widgets: 480 px WebP pictures replace `web/public/roles` (about 0.5 MB in
  total). `scripts/widget-pictures.sh` makes them from the golden scenes drawn
  at three times the size. The existing test keeps checking that none is missing.
- Shows: `GET /api/shows/{id}/strip.png` renders the wide scene on the Pi as a
  still, or with `?anim=1` as an animated PNG (378 by 60 pixels). All 31 as files
  would add 12 MB to the binary. Rendered files are cached in the cache
  directory per version, one render at a time, and the browser caches them too.

### Sharp live discs

The live view sends 240 px frames. A disc is 288 px on Home, 576 on a sharp
display, so it looks soft. The widget scenes can be drawn larger without a new
renderer; the mockup pictures were made that way.

A screen that has not changed for 300 ms gets one extra 480 px frame, drawn on a
low-priority thread, only while someone watches Home or Screens, and at most two
per second for the whole rack. Moving pictures stay 240 px. The browser fades
from soft to sharp in 150 ms.

This is the last step and has a condition: on the Pi 3B+, with a browser open on
Home, the 95th percentile of the frame time may rise by at most 1 ms and the
panels may not drop frames. If it fails, it is left out and nothing else
changes.

## Frontend

- Same base: Vite, React 19, TypeScript, react-query, react-router. Arc brings
  CSS modules, `foundation.css` and Motion.
- Tailwind, shadcn, cmdk, sonner, dnd-kit and the old pages go at the end.
  CodeMirror stays, loaded only on the Configuration tab.
- Fonts (Geist, Inter) are bundled. The UI asks nothing from the internet,
  except the pictures of GIF search results and saved GIFs, as today.
- First load for Home: at most 250 KB of JavaScript, compressed. Pages load when
  opened.

```
web/src/
  app/         shell, dock, search, routes, theme
  data/        api, queries, live frames, rack clock, changes and undo, mock
  components/  arc/ (installed, not edited) and our own: disc, timeline, library
  pages/       home, screens, shows, sources, power, settings, advanced, login
```

Units with one job, testable without a browser:

- `data/clock.ts`: from status to "where is this screen in its loop" and "what
  comes in the next N seconds".
- `data/changes.ts`: queue, rollback, undo.
- `components/timeline/layout.ts`: blocks, snapping, drop places.
- `data/catalog.ts`: widgets, sources and settings with their names and places.

Our own components: disc, dock, loop timeline, power timeline, real-time tape,
widget library, source story, wide show picture, transition picker, day track.

### Rules

- Arc's checklist: weights 400 and 500, sentence case, tokens only, no
  decorative gradients, shadows only on floating things, no em dashes.
- One clear way to read every number: tabular digits, unit next to it.
- Full keyboard use, visible focus, live messages for screen readers, 44 px
  targets on touch, contrast AA in both themes, reduced motion respected.
- Every page has designed states for loading, empty, no connection to the Pi,
  panels stopped, and read-only config file.
- Without connection the last known state stays, greyed, with "Reconnecting".

## Testing

- Rust: `apply_kind` per field, `SourceSet` (untouched sources keep running,
  changed ones restart, order of events around an apply), loop edits that keep
  the current widget, holds, stop, `PATCH` (rollback, `expect`, secrets), history
  across a restart, every widget has a source, picture and color.
- Web: Vitest for the units above. Playwright against the mock API: move, resize,
  undo, add, remove, connect a source, play and stop, dry run; each page in light,
  dark and at 390 px without console errors or sideways scrolling. Both run in CI.
- On the Pi: change a loop while a panel is watched (no dark panel), frame times
  before and after, memory, the power dry run.

## Order of work

All on the branch `ui-redesign`. The current UI stays in releases until the end.
Each step gets its own plan and ends in something that works.

1. **Backend**: live apply, `PATCH`, status, show now and stop. The old UI
   already profits, since saving no longer restarts the panels.
2. **Backend**: sources, history, pictures and strips.
3. **Frontend base**: Arc, tokens, dock, search, data layer, undo, mock, disc,
   login.
4. **Home and Screens.**
5. **Shows and Sources.**
6. **Power, Settings and Advanced.**
7. **Finish**: old UI and dependencies out, redirects, accessibility, bundle
   size, Pi measurements, sharp discs, release.

Opus agents build, one at a time, each step reviewed before the next.

## Risks

| Risk | Answer |
|---|---|
| Live apply leaves something from the old config | One function builds the live part for start and apply; a test compares an applied monitor with a freshly started one |
| Undo during fast edits | One queue; `expect` guards against stale values |
| Power page redesign breaks a safety rule | Rules stay on the server with their tests; dry run on the Pi before release |
| The Pi 3B+ gets too busy | Measured per step; sharp discs are optional |
| Long build | Every step stands on its own |
