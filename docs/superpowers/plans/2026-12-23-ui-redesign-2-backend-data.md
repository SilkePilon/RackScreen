# UI Redesign Step 2: Sources, History, Pictures and Strips

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** The API gives the new UI everything it shows and cannot get today: the health of every source, 24 hours of history, sharp widget pictures and moving show strips.

**Architecture:** Links in the model carry a reason and the time of the last good answer; one table in `crates/web/src/sources.rs` turns config, links and roles into sources. A history ring lives in the hub, outside the monitor. Show strips are rendered on request and cached on disk.

**Spec:** `docs/superpowers/specs/2026-12-23-web-ui-redesign-design.md`, "Sources", "History", "Pictures".

## Global Constraints

- Every existing endpoint and field stays as it is; this only adds.
- Problems are sentences for people and never contain a secret, a token, or a URL with credentials.
- A Pi 3B+ serves this next to 60 fps rendering: nothing here may run on the render loop beyond cheap copies; one strip render at a time, on a low-priority thread.
- End of every task: the full checks of CI pass for the crates touched.

## Contract (the frontend is built against exactly this)

`GET /api/sources`:

```json
{ "sources": [ {
  "id": "bambu", "name": "Bambu Lab",
  "state": "attention",
  "detail": "Last answer 4 min ago",
  "age_secs": 240,
  "problem": "The printer does not answer at 192.168.1.50.",
  "fix": "Check that the printer is on and in the same network.",
  "field": "bambu.host",
  "widgets": ["printer"]
} ] }
```

- `state`: `connected`, `waiting` (configured, no answer yet), `attention` (configured, failing or incomplete), `off` (not set up). `age_secs`, `problem`, `fix`, `field` can be `null`. `field` is the dotted config path that fixes it, when there is one.
- Ids, in this order: `kubernetes` (Prometheus and Argo CD included), `ups`, `electricity`, `weather` (weather, sky, rain and ISS), `sen`, `downloads` (Radarr, Sonarr, Lidarr, qBittorrent), `jellyfin`, `spotify`, `bambu`, `homeassistant`, `github`, `ai-models`, `portwatch`, `gif-search`.
- `widgets`: every pickable role of that source, including `gif:<name>` for `gif-search` and `ha:<name>` for `homeassistant`. Every role belongs to exactly one source.

`GET /api/roles`, per role, added: `"source": "bambu"`, `"color": "#8b5cf6"` (the role's own leading color on the panel), `"available": true`, `"reason": null` (when it cannot show right now: "Sen shows the day side of the Earth only.").

`GET /api/history`:

```json
{ "step_secs": 300, "end_unix": 1798000000,
  "cpu": [null, 21.5], "mem": [], "temp": [], "power": [] }
```

Each list has 288 values, oldest first, the last one ends at `end_unix`; `cpu`, `mem` in percent, `temp` the hottest node in °C, `power` the rack in watts; `null` without data; one decimal.

`GET /api/shows/{id}/strip.png` (still) and `?anim=1` (animated PNG, 378 by 60, loops, about 8 s at 12 fps); 404 for an unknown show; strong `Cache-Control` and an `ETag` with the version.

## Tasks

### Task 1: Links with a reason

`Event::Link` gets `reason: Option<String>`; the model keeps for every `LinkTarget` up/down, the reason, and when it last heard good news. New targets: UPS, ISS, Sen, Jellyfin, Arr, HomeAssistant, Spotify, Bambu, AiModels, PortWatch. Every source sends its link: up after a good answer, down with a short reason after a failed one. `SourceId::link` and `Model::forget` know the new targets. The status list `links` keeps its rows; the full table goes into the hub's snapshot for Task 2. Reasons go through one function that shortens errors to a sentence and strips URLs' user info and query strings; it has tests with tokens in URLs.

### Task 2: `GET /api/sources` and richer roles

`crates/web/src/sources.rs`: the table of sources, their roles and required config fields; pure `source_list(cfg, links, status, now)` with tests per state. A test fails when a `Role::ALL` entry has no source. Roles get `source`, `color`, `available`, `reason`.

### Task 3: History

`crates/app/src/history.rs`: a pure ring (288 buckets of 300 s, mean per bucket, gaps stay `null`, wall clock based) with save and load; the hub owns it, the render loop's once-a-second status feeds it, a file in the state directory is written every 30 minutes and on a clean stop (atomic, versioned, a broken file is ignored). Endpoint and tests, one across a restart.

### Task 4: Widget pictures

`scripts/widget-pictures.sh` renders every role from the golden scenes at three times the size to 480 px WebP in `web/public/roles/<name>.webp` (same path, so the current UI keeps working), about 0.5 MB in total. The test that none is missing stays. `scripts/role-previews.sh` goes if nothing else needs it.

### Task 5: Show strips

`crates/web/src/show_strips.rs` next to the existing cards: renders the wide scene, still or animated, caches files in the cache directory per version, one render at a time at low priority, removes other versions' files.
