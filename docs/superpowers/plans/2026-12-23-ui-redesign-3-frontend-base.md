# UI Redesign Step 3: Frontend Base

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The new app stands: Arc look, dock, search, theme, login, live discs, and a data layer in which a change applies at once and can be undone. The pages themselves are simple placeholders until steps 4 to 6.

**Architecture:** One react-query cache holds what the Pi says; `data/changes.ts` is the only way to edit the config: it patches the cached config at once, sends `PATCH /api/config` one after the other, rolls back on failure and keeps the undo list. `data/clock.ts` turns the once-a-second status into a place in each loop at any moment. Components read hooks, never `fetch`.

**Tech Stack:** Vite, React 19, TypeScript, react-query, react-router, CSS modules, Arc free components, Motion. New: `motion`, `simple-icons` (logos, imported one by one), `@fontsource-variable/geist`, the `@radix-ui/*` packages Arc's items need, `vitest`, `@playwright/test`. Leaves in this step: Tailwind, shadcn, cmdk, sonner, `radix-ui`, `tw-animate-css`, `class-variance-authority`, `tailwind-merge`, dnd-kit when unused.

**Spec:** `docs/superpowers/specs/2026-12-23-web-ui-redesign-design.md`, "How changes work", "Dock", "Frontend", "Rules". Mockup A2 for the look.

## Global Constraints

- The branch holds only the new UI: the old pages and components go out in this step; `main` keeps them for reference and releases. Logic worth keeping moves (types, tailscale, power, gif, transitions, settings list, mock).
- Files in `web/src/components/arc/` are installed copies and are not edited.
- Tokens only, weights 400 and 500, sentence case, no em dashes, no decorative gradients, shadow only on floating things (discs, dock, dialogs).
- Colour only from pictures and data marks. Light and dark are equal.
- Keyboard for everything, visible focus on keyboard only, live region for changes, 44 px targets on touch, reduced motion respected.
- First load of Home at most 250 KB of JavaScript, gzipped. Other pages and CodeMirror load when opened.
- Nothing is asked from the internet, except pictures of GIF search results and saved GIFs.
- The API contract of steps 1 and 2 is used as written; a missing endpoint is mocked, not worked around.

## Files

```
web/src/
  main.tsx  global.css
  app/         App.tsx (providers, routes), Shell, Dock, Tray, Search, theme.ts, redirects
  data/        api.ts types.ts queries.ts live.ts clock.ts changes.ts catalog.ts play.ts mock/
  components/  arc/  Disc/  ShowArt/  Page/  States/ (loading, empty, offline, stopped, read-only)
  pages/       home/ screens/ shows/ sources/ power/ settings/ advanced/ login/ not-found/
web/tests/     Playwright against the mock build
```

## Contracts

```ts
// data/changes.ts: the only way to change the config
type Path = string                              // "screens.0.roles"
interface Edit {
  text: string                                  // "Weather moved to Screen 2"
  set: Record<Path, unknown>
  key?: string                                  // edits with the same key within 2.5 s are one undo step
  undo?: false                                  // secrets
}
change(edit: Edit): Promise<void>               // cache at once, queue, PATCH with `expect`, roll back on failure
undo(): void                                    // newest first, 20 deep, sends old values with `expect`
useTray(): { id: number; text: string; state: "saving" | "saved" | "failed"; undo: boolean; retry?: () => void } | null
useConfig(): Config                             // the cached config, local edits included
useValue<T>(path: Path): T
notice(text: string): void                      // "Sen shows now", without undo

// data/clock.ts: pure functions over ScreenStatus and the arrival time, plus hooks
place(s: ScreenStatus, sinceMs: number): { entry: number | null; elapsed: number; dwell: number; waiting: boolean; left: number }
upcoming(s: ScreenStatus, entries: Entry[], sinceMs: number, ahead: number): { entry: number; from: number; to: number }[]
useNow(): MotionValue<number>                   // seconds, every frame, for markers
useTick(): number                               // five times a second, for text

// data/catalog.ts
widgets(roles: RoleInfo[]): Widget[]            // { id, name, about, category, source, color, available, reason, picture }
sources: SourceInfo[]                           // { id, name, logo, about, fields: FieldInfo[] }
places: Record<SettingPath, { page: string; anchor: string; label: string; keywords: string[] }>

// data/play.ts
showWidget(role, screen?, secs = 30), playShow(id), playGif(name), stop()
usePlaying(): { kind, id, title, left, picture } | null
```

`<Disc screen={i} size />` draws the live picture of a screen round with the soft shadow; `<Disc widget="cpu" size />` the still one. `data-screen` on live discs lets them glide from page to page.

## Tasks

### Task 1: New ground
Dependencies, fonts, tokens, Arc items, `global.css`, empty shell with routes for all pages, redirects of the old paths, theme (light, dark, system) without a flash, old UI and its packages out, ESLint and Vitest set up, CI runs `npm --prefix web test`.

### Task 2: Data layer
`api`, `types`, `queries`, `live` (frames over the WebSocket, drawn to canvas), `clock`, `changes`, `catalog`, `play`, and the mock: a small rack simulation with the new status fields, sources, history, PATCH with `expect`, holds, shows. URL switches of the mock: `?mock=offline|stopped|readonly|empty|attention|battery|login`. Vitest for clock (waiting, holds, skipped entries, a role twice, glide when off by more than 0.3 s), changes (queue order, rollback, merge, undo, conflict, secrets) and catalog (every widget has a source and picture, every key of `SETTINGS` has a place).

### Task 3: Shell
Dock (unfolding names, playing state with picture, seconds and stop), tray with undo and retry, search over pages, widgets, shows, sources and settings, discs that travel between pages, the page states, login and not-found, the reconnect notice. Playwright: every route in light, dark and at 390 px without console errors or sideways scrolling, keyboard through the dock and search, undo.
