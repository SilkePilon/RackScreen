# UI Redesign Step 5: Shows and Sources

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Play and plan the pixel shows and GIFs; see at a glance what feeds the widgets and set it up.

**Spec:** "Shows", "Sources", "Pictures". Mockup: `Shows.tsx`, `ShowTile.tsx`, `Sources.tsx`. Behaviour of the forms: the old pages under `web/src/pages/integrations` on `main`.

## Global Constraints

- Everything in "Global Constraints" and "Contracts" of `2026-12-23-ui-redesign-3-frontend-base.md` holds here too. Pages use its data layer and components; they never call `fetch` or write the cache.
- The spec section of a page is its full list of requirements. Mockup A2 is the approved look where it has the page; other pages are made in the same language.
- Each page has designed states for loading, empty, no connection, panels stopped and read-only config, works at 390, 820 and 1440 px, in light and dark, and by keyboard.
- Look at your own screenshots (light, dark, phone) as a strict art director, fix, and look again, at least two rounds. The first view at 1440x900 must be clear at once.
- Vitest for logic, Playwright for the main interactions against the mock.

## Tasks

### Task 1: Shows
Wide moving picture (`strip.png?anim=1`), play and stop, grid with stills that move when pointed at, "In the rotation", schedule as a sentence with fields, next show time, arrangement of the discs with the gap in millimetres.

### Task 2: GIFs
Saved GIFs with picture, memory, play on all screens for 10 s, rename (loops that use it follow), delete (asks when a screen uses it, and takes it out of the loops in the same change); add by link or by GIPHY and Tenor search; the memory line with its details.

### Task 3: Sources
Problems first with the field that fixes them, connected sources with their widgets and places on the four screens, sources that are not set up, a row that opens to its settings with "More", Disconnect. Every source of the spec's table with every field the old pages had: Spotify login in three steps with QR code, Bambu Cloud login with code or LAN address, Home Assistant entities with live preview, location from the browser and map link, GitHub repositories, GIF search keys. `/sources/:id` opens that row.
