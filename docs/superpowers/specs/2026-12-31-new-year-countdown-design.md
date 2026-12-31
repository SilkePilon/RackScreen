# New Year countdown

Approved by Silke on 2026-12-31.

## What it does

- From `new_year.hours` (default 24) before midnight, one screen leaves its loop and stays on the `new-year` widget: hours and minutes, the seconds in gold, a ring that runs empty. The default screen is the rightmost, the last one in `shows.order`.
- At 23:59:00 every panel goes to one pixel-art world for a minute of countdown, then five minutes of party. The rack then goes back to what it had: the roles, or the moon at night.
- Both go over night mode. A power outage goes over both.

## How it fits in

- `core/new_year.rs` turns local time into the seconds to or since the nearest turn of the year.
- `core/shows/new_year.rs` draws the show. It is not in `SHOWS`, so it never joins the rotation or `shows.list`.
- `core/model/new_year.rs` pins the screen and starts the show with a `ShowRun` whose start follows the wall clock. A restart joins in the middle.
- The run loop hands the model the exact time every tick, and draws the pinned screen and the show without the night fade.
- Regular shows play on the other screens while the last screen is pinned, as on a shorter rack. They stay away in the last two minutes.
- Stopping the show by hand keeps it off for that year.
- `rackscreen play new-year` and the button in Settings play a preview: the last minute and 40 seconds of party. It is refused at night, like any show.

## Tests

The timing is tested in `model/new_year.rs`: the second it starts, night mode, a restart before and after midnight, a stop, and a preview that runs into the real one. Goldens cover the widget and five moments of the show.
