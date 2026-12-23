# UI Redesign Step 4: Home and Screens

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The two pages used most: what the rack does now, and what it plays.

**Architecture:** Both pages read `data/clock.ts`; the timeline is a pure layout (`components/timeline/layout.ts`) with a thin drag and keyboard layer on top; every edit is one `change()`.

**Spec:** "Home", "Screens". Mockup: `Home.tsx`, `Screens.tsx`, `Timeline.tsx`.

## Global Constraints

- Everything in "Global Constraints" and "Contracts" of `2026-12-23-ui-redesign-3-frontend-base.md` holds here too. Pages use its data layer and components; they never call `fetch` or write the cache.
- The spec section of a page is its full list of requirements. Mockup A2 is the approved look where it has the page; other pages are made in the same language.
- Each page has designed states for loading, empty, no connection, panels stopped and read-only config, works at 390, 820 and 1440 px, in light and dark, and by keyboard.
- Look at your own screenshots (light, dark, phone) as a strict art director, fix, and look again, at least two rounds. The first view at 1440x900 must be clear at once.
- Vitest for logic, Playwright for the main interactions against the mock.

## Tasks

### Task 1: Home
Status line with details that unfold, and the sentence for each problem; four live discs with name, seconds, loop line, "Then X"; click a disc to pick a widget and show it 30 s; Now and next as a real-time tape (rows not in step, 50 s on phones); Quick play; Last 24 hours from `GET /api/history` with one shared cursor. "Now and next" starts in view at every window height from 700 px.

### Task 2: Widget library
`components/Library`: a dialog (bottom sheet on phones) with pictures, search and categories, dimmed widgets that lead to their source. Used by Home, Screens, Sources and search.

### Task 3: Screens and the timeline
Tracks on one scale, a marker per track that rests at the end while waiting, drag within and between screens, resize in steps of 5 s from 3 to 300, inspector, full keyboard use, vertical one-screen layout below 820 px, hatched blocks for widgets that cannot show, "Screen 2 needs one widget". Vitest for the layout: blocks, snapping, drop places, scale. Playwright: move, resize, undo, add, remove, keyboard.
