# UI Redesign Step 7: Finish and Release

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The new UI runs on the Pi.

**Spec:** "Rules", "Testing", "Sharp live discs", "Risks".

## Tasks

### Task 1: Whole-app review
A reviewer walks every page in light, dark and phone against the spec; another reads the code. Findings are fixed.

### Task 2: Clean up
Unused packages, files and mock parts out; bundle sizes measured (Home at most 250 KB gzipped); README with the new pages and pictures; Playwright in CI.

### Task 3: Release
Merge to main, version 0.26.0, tag, release workflow, `sudo rackscreen update` on the Pi, then the checks at the end of the step 1 plan.

### Task 4: Sharp live discs, only if the Pi can take it
As the spec describes, measured on the Pi with a browser on Home. The 95th percentile of the frame time may rise by at most 1 ms and no frame may drop; otherwise it is left out.
