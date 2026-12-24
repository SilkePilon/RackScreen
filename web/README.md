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
```

`npm run dev` expects `rackscreen run --sim` (or a real service) on port 8740.

## The mock API

`VITE_MOCK=1` loads `src/data/mock/` before the app starts: it patches `fetch`
for `/api/*`, runs a small rack (loops that take turns, holds, shows), draws
its frames for the live discs and streams fake log lines. Production builds
never contain it.

`?mock=` starts it in another state; several go together with commas:

| State       | What it shows                                                     |
| ----------- | ----------------------------------------------------------------- |
| `offline`   | The Pi does not answer                                            |
| `stopped`   | The service runs, the panels do not                               |
| `readonly`  | The config file cannot be written                                 |
| `empty`     | Just installed: only the cluster and the UPS, no history, no GIFs |
| `attention` | The printer, on Screen 2, does not answer                         |
| `battery`   | The power is out, the UPS runs on battery                         |
| `login`     | The API asks for a password (`rackscreen`)                        |

`?update` gives a newer release. From the console: `__mock.offline(true)`,
`__mock.login(true)`, `__mock.state`.

## Layout

- `src/app/`: providers, routes, the shell around the pages, the theme.
- `src/pages/`: one lazily loaded folder per page.
- `src/components/arc/`: installed copies of Arc items. Do not edit them;
  colors and sizes come from `foundation.css` and `src/global.css`.
- `src/components/hugeicons.tsx`: stands in for the Hugeicons packages that
  Arc items import, with Lucide icons (aliases in `vite.config.ts` and
  `tsconfig.app.json`). Add an icon there when a new Arc item needs one.
- `src/components/`: what more than one page uses, such as `Disc`.
- `src/data/api.ts`, `types.ts`, `queries.ts`: the typed client and a hook per
  endpoint. Every request that is not a GET sends `X-RackScreen: 1`.
- `src/data/changes.ts`: the only way to change the config. A change shows at
  once, is sent in order and can be undone (`edit-queue.ts` has the logic).
- `src/data/clock.ts`: where each screen is in its loop between two reports.
- `src/data/catalog.ts`: names, sources and pictures of widgets, the fields of
  each source, and the page of every setting for search.
- `src/data/settings.ts`: title, help text and default of each setting.
- `src/data/play.ts`: show a widget, a pixel show or a GIF now.
- `src/data/live.ts`: the shared `/api/live` socket and the log stream.
