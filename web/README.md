# RackScreen web UI

The site that the RackScreen service serves on port 8740. Vite, React 19,
TypeScript, CSS modules and the free items of Arc UI (Radix and Motion). The
Rust crate `crates/web` embeds `web/dist`; the design is in
`docs/superpowers/specs/2026-12-23-web-ui-redesign-design.md`.

## Commands

```sh
npm ci                 # install (Node 20+)
npm run dev:mock       # http://localhost:5173 against a fake API, no Pi needed
npm run dev            # same, proxying /api (and the /api/live websocket) to localhost:8740
npm run build          # type-check, then build to dist/ with .br and .gz siblings
npm run lint           # eslint
npm test               # vitest
npm run test:ui        # playwright, against the mock build
```

`npm run dev` expects `rackscreen run --sim` (or a real service) on port 8740.

`test:ui` needs a browser: `npx playwright install chromium`, or a Chromium that
is already there in `CHROMIUM_PATH`.

## The mock API

`VITE_MOCK=1` loads `src/data/mock/` before the app starts: it patches `fetch`
for `/api/*`, runs a small rack (loops that take turns, holds, shows), draws
its frames for the live discs and streams fake log lines. Production builds
never contain it.

`?mock=` starts it in another state; several go together with commas:

| State       | What it shows                                                     |
| ----------- | ----------------------------------------------------------------- |
| `offline`   | The Pi does not answer                                            |
| `stopped`   | The service runs, the panels do not, until they are started       |
| `readonly`  | The config file cannot be written                                 |
| `empty`     | Just installed: only the cluster and the UPS, no history, no GIFs |
| `attention` | The printer, on Screen 2, does not answer                         |
| `trouble`   | Four sources need a new token, a login, a switch or an entity ID  |
| `login`     | The API asks for a password (`rackscreen`)                        |

The UPS and the shutdown are set to dry run. These change that:

| State        | What it shows                                                   |
| ------------ | --------------------------------------------------------------- |
| `battery`    | The power is out, the UPS runs on battery                       |
| `armed`      | Set up, tested and armed; with `battery` an outage that is real |
| `off`        | The shutdown is off                                             |
| `shutdown`   | Armed, and the apps are being stopped now                       |
| `signal`     | Armed, and the machines are powering off now                    |
| `nosignal`   | The same, but the signal did not reach NUT                      |
| `back`       | The power came back before that, the apps are being put back    |
| `failed`     | The apps did not come back                                      |
| `tight`      | A shutdown that takes longer than the battery lasts             |
| `noups`      | NUT does not answer                                             |
| `nosetup`    | Nothing of the shutdown is set up                               |
| `nopassword` | No web password, so nothing can be armed or tested              |

`__mock.power.mains(false)` cuts the power, `mains(true)` puts it back, and
`__mock.power.skip(60)` lets a minute pass at once. Nothing powers off for real.

In the mock a token, key or password `wrong` is refused and an address with
`nowhere` in it does not answer. Bambu Lab takes the code `123456`, says that
`000000` is too old, has an authenticator app for `2fa@…`, two printers for
`two@…` and none for `none@…`. Spotify takes
`http://127.0.0.1:8888/callback?code=x&state=mockstate`.

`?update` gives a newer release. From the console: `__mock.offline(true)`,
`__mock.login(true)`, `__mock.state`.

## Layout

- `src/app/`: providers, routes, the theme, and the shell around the pages: the
  dock with the tray, search and what plays now (`Dock`), the notice while the
  Pi does not answer (`Connection`), where a link to `#a-setting` ends
  (`place.ts`), and what a screen shows, in words (`caption.ts`).
- `src/pages/`: one lazily loaded folder per page.
- `src/components/arc/`: installed copies of Arc items. Do not edit them;
  colors and sizes come from `foundation.css` and `src/global.css`.
- `src/components/hugeicons.tsx`: stands in for the Hugeicons packages that
  Arc items import, with Lucide icons (aliases in `vite.config.ts` and
  `tsconfig.app.json`). Add an icon there when a new Arc item needs one.
- `src/components/`: what more than one page uses. `Page` is the container of
  every page, `States` has loading, empty, offline, stopped and read-only, and
  the large live `Disc` of a screen travels from page to page by itself.
- `src/components/Library/`: the widget library, a dialog that is a sheet on a
  phone. It says which widget was picked; what happens with it is up to the
  page. `purpose="now"` dims what cannot show at this moment, `"loop"` only
  what is not set up yet. A dimmed widget leads to its source.
- `src/components/Field/`: a field with its label and help that saves itself, and
  `Anchor`, where a link to a setting ends.
- `src/components/LoopLine/`, `ShowTile/`, `Roll/`: the loop of a screen as a
  line, a show that plays at a click, and a number whose digits roll.
- `src/components/timeline/`: the loops of the screens, to move, pull, add and
  take out: all of them from left to right, or one from top to bottom. `layout.ts`
  has the geometry and `loops.ts` the edits, both without React; `usePointer.ts`
  is the mouse and the finger. What is in hand stays in the timeline until it is
  put down, and is then one `change()`.
- `src/pages/screens/`: Screens, the page around the timeline.
- `src/pages/home/`: Home. The logic is apart from the drawing: `tape.ts` (what
  comes on each screen), `health.ts` (the line at the top) and `day.ts` (the
  charts).
- `src/pages/sources/`: Sources. A problem (`Problem.tsx`) is told with the one
  field that fixes it, every other source is a `Row`; both open to the widgets
  with their screens (`Story`) and all `Settings`. Without React: `check.ts` (what is wrong with a value),
  `login.ts` (what a login refuses, in words), `entities.ts` (Home Assistant
  entities and the loops that name them), `disconnect.ts`, `location.ts` and
  `phases.ts` (a problem that was just fixed). An element with the anchor of its
  setting is there in every state, so links and search end at it.
- `src/pages/power/`: Power. `plan.ts` makes the outage into steps in time from
  the settings and what the Pi measured, each with how sure its length is;
  `course.ts` reads from a report how far a real one is; `say.ts` has the words
  and `ask.ts` what is asked before a change during an outage. All four are
  without React. `Track.tsx` draws the plan and holds the triggers. The Pi
  decides everything about power: the page only shows and asks. The password of
  the machines is copied, and never drawn (`Secretive`).
- `src/data/api.ts`, `types.ts`, `queries.ts`: the typed client and a hook per
  endpoint. Every request that is not a GET sends `X-RackScreen: 1`. `piNow()`
  is the clock of the Pi, from its answers.
- `src/data/changes.ts`: the only way to change the config. A change shows at
  once, is sent in order and can be undone (`edit-queue.ts` has the logic).
  A change of `power.*` is only undone or tried again on mains: during an outage
  it could start a shutdown, and only the Power page asks about that.
- `src/data/clock.ts`: where each screen is in its loop between two reports.
- `src/data/rack.ts`: the screens with their loops and the last report, and what
  the rack as a whole does (`useRack`). `useRackTick` in `src/app/lost.ts` is
  the clock for it, which stands still while the Pi does not answer.
- `src/data/recent-shows.ts`: the shows that played last, for Quick play.
- `src/data/trouble.ts`: why a widget has nothing to show, and where to fix it.
- `src/data/catalog.ts`: names, sources and pictures of widgets, the fields of
  each source, and the page of every setting for search.
- `src/data/settings.ts`: title, help text and default of each setting.
- `src/data/words.ts`: lists, counts and lengths of time in words.
- `src/data/play.ts`: show a widget, a pixel show or a GIF now.
- `src/data/live.ts`: the shared `/api/live` socket and the log stream.

The dock floats over the page. `--dock-height` on the root is what it and the
messages above it cover, for anything that sticks to the bottom.
