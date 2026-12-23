# UI Redesign Step 6: Power, Settings and Advanced

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The outage plan as a picture people understand, and every remaining setting in a place that makes sense.

**Spec:** "Power", "Settings". No mockup: same language as Home and Screens. Behaviour: `power.tsx`, `system*.tsx`, `display.tsx`, `calibrate.tsx`, `logs.tsx`, `connections/tailscale.tsx` on `main`.

## Global Constraints

- Everything in "Global Constraints" and "Contracts" of `2026-12-23-ui-redesign-3-frontend-base.md` holds here too. Pages use its data layer and components; they never call `fetch` or write the cache.
- The spec section of a page is its full list of requirements. Mockup A2 is the approved look where it has the page; other pages are made in the same language.
- Each page has designed states for loading, empty, no connection, panels stopped and read-only config, works at 390, 820 and 1440 px, in light and dark, and by keyboard.
- Look at your own screenshots (light, dark, phone) as a strict art director, fix, and look again, at least two rounds. The first view at 1440x900 must be clear at once.
- Vitest for logic, Playwright for the main interactions against the mock.
- The safety rules of Power stay on the server. The page adds: Shut down now needs typing "shutdown"; arming without a web password explains and leads to it; mode, triggers and failsafe ask first while the UPS is on battery.
- Changes that restart the panels (pins, rotation, mirror, SPI, frame rate) or the service (password, port, address) ask first and say what will happen.

## Tasks

### Task 1: Power
State disc and sentence, mode, the outage track with measured or estimated lengths and its triggers, warnings at their place, live marker and counts during an outage with Cancel, machines, test and act, setup checklist, history, More.

### Task 2: Settings
Display with the 24-hour night track, transitions as moving previews with "Try it on the rack", access with password, addresses, QR code and Tailscale, this Pi, updates with progress across the restart, appearance.

### Task 3: Advanced
Calibration, rendering, thresholds, configuration (CodeMirror loaded here only; download, upload, address and port, restart the panels), logs. The test that every key of `SETTINGS` has a place passes with real anchors, and search opens each one.
