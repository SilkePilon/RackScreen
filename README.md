<h1 align="center">
  <br>
  <a href="/"><img src=".github/media/rackscreen-header.png" alt="RackScreen" width="900"></a>
  <br>
</h1>

<p align="center">
  <a href="https://github.com/silkepilon/RackScreen/releases/latest"><img src="https://img.shields.io/github/v/release/silkepilon/RackScreen?logo=github" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/silkepilon/RackScreen" alt="License"></a>
  <a href="https://github.com/silkepilon/RackScreen/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/silkepilon/RackScreen/ci.yml?branch=main&logo=github" alt="CI"></a>
  <img src="https://img.shields.io/badge/Raspberry%20Pi-3B%2B--aarch64-C51A4A?logo=raspberrypi&logoColor=white" alt="Raspberry Pi 3B+ aarch64">
  <img src="https://img.shields.io/badge/Rust-1.85%2B-orange?logo=rust&logoColor=white" alt="Rust 1.85+">
</p>

<p align="center">
  <a href="#install">Install</a> &nbsp;·&nbsp;
  <a href="#screens">Screens</a> &nbsp;·&nbsp;
  <a href="#shows">Shows</a> &nbsp;·&nbsp;
  <a href="#web-ui">Web UI</a> &nbsp;·&nbsp;
  <a href="#electricity-mode">Electricity mode</a> &nbsp;·&nbsp;
  <a href="#sky-roles">Sky roles</a> &nbsp;·&nbsp;
  <a href="#configuration">Configuration</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

---

RackScreen drives four GC9A01 240x240 round displays from a Raspberry Pi 3B+ and turns them into a live picture of your Kubernetes cluster and your grid. Each panel is one tile: a small icon in the gap of a round-capped ring, one big number, a status pill and a small card with the chart that suits the data (a sparkline, bars, a stacked bar, a compass). Values glide into place and only the digits that change roll; nothing wobbles while idle. A screen can cycle through several roles, crossfading via black in 0.4 s. Sixteen roles come from the cluster, two from [Electricity Maps](https://app.electricitymaps.com), seven from the sky over your house, two from GitHub, one from a Jellyfin server, one, the music screen, from Spotify and Jellyfin, and one is live video of the Earth from the ISS, so the same rack can show pods on one panel and the grid's power mix on the next.

## Screens

Every GIF below is the real renderer fed by the simulator, one panel, 20 fps.

|  |  |
|:--:|:--:|
| <img src=".github/media/screens/cpu.gif" alt="CPU role" width="200"> | <img src=".github/media/screens/mem.gif" alt="MEM role" width="200"> |
| **`cpu`** — cluster CPU load with the last minute as a sparkline; amber when the load is over the threshold | **`mem`** — cluster memory use, GB used of total, the last 90 s as a sparkline; amber when use is over the threshold |
| <img src=".github/media/screens/pods.gif" alt="PODS role" width="200"> | <img src=".github/media/screens/health.gif" alt="HEALTH role" width="200"> |
| **`pods`** — running pods; the ring split into running, pending and failed | **`health`** — one segment per node, alerts and not-ready counts; a live dot while the link is up |
| <img src=".github/media/screens/thermal.gif" alt="THERMAL role" width="200"> | <img src=".github/media/screens/storage.gif" alt="STORAGE role" width="200"> |
| **`thermal`** — the hottest node, amber and red near the threshold; a bar per node | **`storage`** — used capacity split per Longhorn volume; a degraded volume turns red |
| <img src=".github/media/screens/power-mix.gif" alt="POWER MIX role" width="200"> | <img src=".github/media/screens/renewable.gif" alt="RENEWABLE role" width="200"> |
| **`power-mix`** — twenty 5 % segments by source, the leader first from the top right, a capsule with icon and share for every source worth two segments | **`renewable`** — the renewable share, the fossil-free share in the pill, today as a sparkline |
| <img src=".github/media/screens/gh-activity.gif" alt="GH ACTIVITY role" width="200"> | <img src=".github/media/screens/weather.gif" alt="WEATHER role" width="200"> |
| **`gh-activity`** — today's contributions against your best day, this week as seven bars | **`weather`** — the temperature on the day's low to high, the condition and rain ahead in the pill, the next 12 h as a curve |
| <img src=".github/media/screens/wind.gif" alt="WIND role" width="200"> | <img src=".github/media/screens/aqi.gif" alt="AQI role" width="200"> |
| **`wind`** — wind speed, gusts in the pill, a compass strip that slides to the direction | **`aqi`** — the European air quality index on its six bands, the last 24 h as a sparkline |
| <img src=".github/media/screens/rain.gif" alt="RAIN role" width="200"> | <img src=".github/media/screens/sun.gif" alt="SUN role" width="200"> |
| **`rain`** — minutes until rain, the next two hours as five-minute bars | **`sun`** — the next event (Sunrise or Sunset) and its countdown in the pill, and how far the day or night has run |
| <img src=".github/media/screens/moon.gif" alt="MOON role" width="200"> | <img src=".github/media/screens/iss.gif" alt="ISS role" width="200"> |
| **`moon`** — the illuminated fraction, the phase, days to full and new moon | **`iss`** — the Earth as a globe that follows the ISS along its track, lit by the real sun, with a countdown to the next pass |
| <img src=".github/media/screens/ups.gif" alt="UPS role" width="200"> | <img src=".github/media/screens/net.gif" alt="NET role" width="200"> |
| **`ups`** — battery charge, on mains or on battery, runtime and load | **`net`** — total traffic, download and upload in the pill, download as a sparkline |
| <img src=".github/media/screens/deploys.gif" alt="DEPLOYS role" width="200"> | <img src=".github/media/screens/media.gif" alt="MEDIA role" width="200"> |
| **`deploys`** — Argo CD syncs today, one segment per application, syncs per hour | **`media`** — movies, series and artists on the ring; the active arr download in the card, or the last item added |
| <img src=".github/media/screens/traffic.gif" alt="WEB TRAFFIC role" width="200"> | <img src=".github/media/screens/restarts.gif" alt="RESTARTS role" width="200"> |
| **`traffic`** — Traefik requests per second, the three busiest services on the ring, the error share in the pill | **`restarts`** — container restarts in 24 h, one segment per hour coloured by count, the worst pod in the pill |
| <img src=".github/media/screens/uptime.gif" alt="UPTIME role" width="200"> | <img src=".github/media/screens/fans.gif" alt="FANS role" width="200"> |
| **`uptime`** — the longest node uptime, a segment per node, amber for a reboot in the last day | **`fans`** — fan power in % (pwm duty) of the busiest fan, a bar per node with a fan |
| <img src=".github/media/screens/mains.gif" alt="MAINS role" width="200"> | <img src=".github/media/screens/load.gif" alt="LOAD role" width="200"> |
| **`mains`** — UPS input voltage on six bands over 200–260 V, the last 24 h as a sparkline | **`load`** — the highest 1-minute load, a segment per node by load per core, cluster means in the card |
| <img src=".github/media/screens/ci.gif" alt="CI role" width="200"> | <img src=".github/media/screens/jellyfin.gif" alt="NOW PLAYING role" width="200"> |
| **`ci`** — the last twelve GitHub Actions runs as segments, passes over total, the newest run in the pill | **`jellyfin`** — time left on what is playing, the ring is the position, direct play or transcoding, title and viewer in the card |
| <img src=".github/media/screens/music.gif" alt="MUSIC role" width="200"> | <img src=".github/media/screens/printer.gif" alt="3D PRINTER role" width="200"> |
| **`music`** — the album cover, the track's progress on the ring (green Spotify, violet Jellyfin), time left in the pill, song, artist and device in the card | **`printer`** — a Bambu Lab print: progress on the ring in the filament's colour, time left in the pill, job, layer and temperatures in the card |
| <img src=".github/media/screens/sen.gif" alt="SEN LIVE role" width="200"> | <img src="web/public/roles/portwatch.webp" alt="PORTWATCH role" width="200"> |
| **`sen`** — [Sen](https://www.sen.com/live)'s live video of the Earth from the ISS, 15 fps over the whole panel (5 fps in this GIF); shown only while it is live and in daylight, skipped otherwise | **`portwatch`** — the leading GTA VI PC-port effort on [PortWatch VI](https://portwatch-vi.xyz): its score on a ring of milestones, its name in the pill, fps and GPUs in the tiles |
| <img src=".github/media/screens/watts.gif" alt="WATTS role" width="200"> |  |
| **`watts`** — rack power draw from the UPS, today as a 24-hour clock of hourly averages |  |

<p align="center">
  <img src=".github/media/screens/health-torrent.gif" alt="HEALTH as a download monitor" width="200">
</p>
<p align="center">
  <b>HEALTH doubles as a download monitor.</b> When every node is ready, nothing is firing and qBittorrent is pulling, the health tile shows the most complete download instead: its progress on the ring, its name in the pill, speed and ETA in the card.
</p>

<p align="center">
  <img src=".github/media/screens/all.gif" alt="One screen cycling through every role" width="320">
</p>
<p align="center">
  <b>One screen, every role.</b> A screen cycles through the roles you give it: the old role fades to black and the new one fades in, 0.4 s in all.
</p>

## Shows

Every `every_mins` minutes the four panels stop being four tiles and become one wide window: a short pixel-art animation plays across all of them as a single scene, objects passing behind the bezels between panels. The roles fade out over 0.2 s, the show plays (8–12 s), fades out, and the roles fade back in; role cycling pauses meanwhile. Shows never play at night, while a screen is mid-transition, or with fewer than two screens. Each start picks at random from `list`, never the same show twice in a row. The shows are original pixel art, drawn for RackScreen at 12 frames per second.

<p align="center">
  <img src=".github/media/shows/freight.gif" alt="Dusk freight show across four screens" width="720">
</p>
<p align="center">
  <b>Dusk freight</b> (<code>freight</code>) — a steam train with a blazing headlamp rolls through the sunset countryside; at the crossing a waiting cow gets the guard's cap tossed from the caboose and moos proudly after the train.
</p>

<p align="center">
  <img src=".github/media/shows/deep-sea.gif" alt="Deep sea lantern show across four screens" width="720">
</p>
<p align="center">
  <b>Deep sea lantern</b> (<code>deep-sea</code>) — a school of fish splits around a sea turtle on a sunlit reef and follows a little light into the deep, until an anglerfish opens its jaws; while it sulks, an octopus steals the lure as a reading lamp.
</p>

<p align="center">
  <img src=".github/media/shows/paper-plane.gif" alt="Air mail show across four screens" width="720">
</p>
<p align="center">
  <b>Air mail</b> (<code>paper-plane</code>) — a kid launches a paper plane from an attic window; it dodges a swiping cat over the rooftops, loops the loop so a chasing pigeon flies into a tree, and glides down the street straight into the slot of a post box.
</p>

<p align="center">
  <img src=".github/media/shows/storm.gif" alt="Thunderstorm show across four screens" width="720">
</p>
<p align="center">
  <b>Thunderstorm</b> (<code>storm</code>) — storm clouds pile up over a little town; a gust turns a walker's red umbrella inside out and blows it away, lightning strikes the church spire, and when the rainbow comes out the black cat from under the porch bench sails the upturned umbrella across the big puddle.
</p>

<p align="center">
  <img src=".github/media/shows/day.gif" alt="Day in a minute show across four screens" width="720">
</p>
<p align="center">
  <b>Day in a minute</b> (<code>day</code>) — a farm, a windmill, a village and a duck pond from dawn to past midnight: the rooster crows the sun up, shadows swing, the tractor and a cyclist pass, lights come on at dusk; then the full moon rises, the rooster crows at it and a pillow from the farmhouse window knocks him off his post.
</p>

<p align="center">
  <img src=".github/media/shows/space.gif" alt="Space hitchhiker show across four screens" width="720">
</p>
<p align="center">
  <b>Space hitchhiker</b> (<code>space</code>) — a little space liner cruises past a ringed gas giant, an asteroid belt, a nebula and an icy planet; it picks up a thumbing one-eyed alien, ducks a comet (the alien snaps off a chip of ice to lick) and drops it at its pocket-sized home, whose window blinks a thank-you.
</p>

<p align="center">
  <img src=".github/media/shows/birds.gif" alt="Birds at sunset show across four screens" width="720">
</p>
<p align="center">
  <b>Birds at sunset</b> (<code>birds</code>) — geese in a V cross a marsh at sunset with reeds, a heron and an angler's boat mirrored in the water; one little straggler lags behind, skims the water past the heron and drops onto a mooring post worn out, until the flock swings back for it and lets it lead them home across the sinking sun.
</p>

<p align="center">
  <img src=".github/media/shows/fireworks.gif" alt="Harbour fireworks show across four screens" width="720">
</p>
<p align="center">
  <b>Harbour fireworks</b> (<code>fireworks</code>) — peonies, a golden willow, a ring, a crossette and a glitter strobe burst over a city harbour, lighting the clouds and mirrored in the water while the crowd on the quay cheers; one rocket from the barge is a dud and falls back smouldering, the finale sends the dog under a bench, and in the quiet after, the dud goes off late as a big pink heart.
</p>

<p align="center">
  <img src=".github/media/shows/alpine.gif" alt="Mountains: alpine dawn show across four screens" width="720">
</p>
<p align="center">
  <b>Mountains: alpine dawn</b> (<code>alpine</code>) — the peaks turn from pink alpenglow to gold as the sun rises over misty valleys, pines, a chalet and a little cable car; a climber with a huge pack slogs up the ridge across every screen while a mountain goat bounds past him, and just as he plants his flag on the summit in the sunburst, the goat eats it.
</p>

<p align="center">
  <img src=".github/media/shows/caravan.gif" alt="Desert: caravan show across four screens" width="720">
</p>
<p align="center">
  <b>Desert: caravan</b> (<code>caravan</code>) — three roped camels with riders and a loaded pack camel cross blazing dunes in the heat shimmer and blowing sand; a lake ahead turns out to be a mirage, so the lead rider waves off the real oasis too, until the pack camel digs its heels in at the water, jerks the whole line to a halt and kneels down to drink.
</p>

<p align="center">
  <img src=".github/media/shows/desert-night.gif" alt="Desert: night tumbleweed show across four screens" width="720">
</p>
<p align="center">
  <b>Desert: night tumbleweed</b> (<code>desert-night</code>) — under a big full moon and the Milky Way a coyote on a rock tries to howl, but a tumbleweed bounces across every screen and sails over its head; it snags on a saguaro (an elf owl stares), the coyote gets its howl with a shooting star, then a gust bowls the weed back onto its head and it howls on in its new hat.
</p>

<p align="center">
  <b>Temple run</b> (<code>boulder</code>) — an explorer lifts a golden idol in a torch-lit temple, a giant boulder chases them across every screen, they dive out into the jungle and their hat sails back onto their head.
</p>

<p align="center">
  <b>Time machine</b> (<code>time-car</code>) — a boxy silver car floors it down a night street in sparks and blue lightning, vanishes in a flash leaving two burning tyre tracks, then drops back out of the sky and loses a hubcap.
</p>

<p align="center">
  <b>Monster in the harbour</b> (<code>kaiju</code>) — a giant lizard rises from a harbour at dusk, wades through and roars until the screens shake, then sneezes a buzzing jet out of the sky.
</p>

<p align="center">
  <b>The heist</b> (<code>heist</code>) — a cat burglar drops through a laser grid and swaps a jewel for a rock, until the museum cat walks through the last beam and the alarms go off.
</p>

<p align="center">
  <b>Beach day</b> (<code>shark</code>) — a fin cuts towards the swimmers, who flee up the sand, until it surfaces: a kid in a duck ring with a toy fin, which a gull then steals.
</p>

<p align="center">
  <b>Dinosaur chase</b> (<code>dino-chase</code>) — a puddle ripples to heavy footsteps, then a jeep races a big dinosaur through a prehistoric valley; its grin fills the side mirror, the jeep jumps a ridge and the dinosaur roars, wearing the driver's hat.
</p>

<p align="center">
  <b>Dragon over the castle</b> (<code>dragon</code>) — at sunset a dragon flaps in over a village (windmill turning, villagers running) and breathes fire at the knight on the castle wall; behind his shield he was only toasting a marshmallow.
</p>

<p align="center">
  <b>Broadside</b> (<code>pirates</code>) — two sailing ships trade cannon fire on rolling waves off a palm island; a ball brings down the dark ship's mainmast and the captain's parrot flies off wearing his hat.
</p>

<p align="center">
  <b>Northern lights</b> (<code>aurora</code>) — green and violet curtains ripple over snowy peaks and a log cabin, mirrored in a frozen lake; a fox trots across the ice, sits down to watch, and a shooting star goes by.
</p>

<p align="center">
  <b>Lift-off</b> (<code>launch</code>) — countdown lamps light up on a floodlit coastal pad at dawn, the engines ignite in billowing smoke, and the rocket climbs across the screens into space, drops its first stage and releases a tiny satellite that unfolds its solar panels.
</p>

<p align="center">
  <img src=".github/media/shows/hyperspace.gif" alt="Jump to hyperspace show across four screens" width="720">
</p>
<p align="center">
  <b>Jump to hyperspace</b> (<code>hyperspace</code>) — a small fighter cruises past a nebula and a night-side planet, spools up, the stars stretch into streaks and it shoots into the last screen with a white flash.
</p>

<p align="center">
  <img src=".github/media/shows/ufo.gif" alt="Close encounter show across four screens" width="720">
</p>
<p align="center">
  <b>Close encounter</b> (<code>ufo</code>) — a saucer drifts over a moonlit farm, beams up a wiggling cow and zips off; the cow floats back down under a parachute, wearing a new antenna.
</p>

<p align="center">
  <img src=".github/media/shows/moon-landing.gif" alt="Lunar landing show across four screens" width="720">
</p>
<p align="center">
  <b>Lunar landing</b> (<code>moon-landing</code>) — a lander descends over a cratered moonscape with the Earth rising, kicks up dust and touches down; a tiny astronaut bounces out, plants a flag and waves, and an old rover snaps a photo.
</p>

<p align="center">
  <img src=".github/media/shows/mech.gif" alt="Giant robot at dusk show across four screens" width="720">
</p>
<p align="center">
  <b>Giant robot at dusk</b> (<code>mech</code>) — searchlights sweep a sunset over a city of lit windows; a huge mech strides across, every step shaking the ground and flushing pigeons, then turns its glowing eyes to you and waves.
</p>

<p align="center">
  <img src=".github/media/shows/black-hole.gif" alt="Event horizon show across four screens" width="720">
</p>
<p align="center">
  <b>Event horizon</b> (<code>black-hole</code>) — a black hole's accretion disk swirls, lensed into a halo over its shadow and fed by a companion star; a tiny probe is caught, spirals in, stretches into a streak and vanishes in a flash that fires jets from the poles.
</p>

<p align="center">
  <img src=".github/media/shows/lighthouse.gif" alt="Lighthouse keeper show across four screens" width="720">
</p>
<p align="center">
  <b>Lighthouse keeper</b> (<code>lighthouse</code>) — a stormy night over rolling, spray-torn swells; the lighthouse beam sweeps every screen, lighting the rain, finds a little fishing boat lost in the waves and holds it all the way in, and the keeper's cat lowers a bucket from the gallery to collect its fish.
</p>

<p align="center">
  <img src=".github/media/shows/balloons.gif" alt="Balloon festival show across four screens" width="720">
</p>
<p align="center">
  <b>Balloon festival</b> (<code>balloons</code>) — a misty summer dawn over a river valley; patterned hot-air balloons inflate on the meadow, burners flaring, and drift off at their own heights; the last one up has a dog in the basket, who snatches a farm's washing line on the way past and flies off dressed in laundry bunting while the farmer shakes a fist.
</p>

<p align="center">
  <img src=".github/media/shows/rooftop-cat.gif" alt="Rooftop cat show across four screens" width="720">
</p>
<p align="center">
  <b>Rooftop cat</b> (<code>rooftop-cat</code>) — night over the city roofs, windows winking on and off and a neon fish buzzing; a ginger cat chases a moth roof to roof across the screens, nearly falls and hangs from a ledge, then leaps past the moon onto the water tower, whose hatch drops it in with a splash; a soggy head pops out and the moth settles on it.
</p>

<p align="center">
  <img src=".github/media/shows/sledding.gif" alt="Snow day show across four screens" width="720">
</p>
<p align="center">
  <b>Snow day</b> (<code>sledding</code>) — a bright winter noon over a hillside village, snow drifting down; a kid on a red sled pushes off from the log cabin and rushes down the slope across the screens, the dog bounding after, flies off a kicker straight through the snowman, skids across the frozen pond under a leaping skater and ends up wearing the snowman's top hat with its head riding pillion, until the dog arrives and steals the carrot nose.
</p>

<p align="center">
  <img src=".github/media/shows/meadow.gif" alt="Bee's day show across four screens" width="720">
</p>
<p align="center">
  <b>Bee's day</b> (<code>meadow</code>) — a bright summer meadow of swaying grass and wildflowers, butterflies, a far windmill and a stream; a chubby bee works its way across the screens flower to flower, getting yellower and rounder, dodges a frog's tongue (the frog gets a mouthful of dandelion clock instead) and lumbers home to its hive in the oak, where it is far too round for the door until a slim friend headbutts it in.
</p>

```yaml
shows:
  enabled: true            # pixel-art shows across all screens as one wide scene
  every_mins: 15           # minutes between shows, >= 2; never at night
  gap_mm: 25               # bezel gap between two panels
  # list: [freight]        # show ids to pick from (default: every show)
  # order: [0, 1, 2, 3]    # config index of each screen from the left (default: config order)
```

`gap_mm` is the physical gap between two panels, so a train leaving one screen reappears on the next after the right pause. `order` is for a rack whose screens are not wired left to right. To play one now, outside the schedule (still not at night):

    rackscreen play storm      # a show id, or: rackscreen play random

It drops the request in the service user's `~/.local/state/rackscreen/play` (run it as that user, or with `sudo` from their login); the service picks it up within a second. The **Shows** page of the web UI has the same settings, a picture of every show and a **Play** button for each.

### New Year's Eve

On the last day of the year the rightmost screen leaves its loop and stays on a countdown, through regular shows and night mode. At 23:59 all four panels take over: a spark burns along a fuse, from a clock tower on the first screen to a rocket on the last. The final ten seconds slam onto every panel, and at midnight each one shows a digit of the new year under fireworks and confetti. After five minutes the roles, or the night moon, come back.

<p align="center">
  <img src=".github/media/shows/new-year.gif" alt="The last seconds of the year across four screens" width="720">
</p>

```yaml
new_year:
  enabled: true            # a countdown on New Year's Eve, then a show on every screen
  hours: 24                # hours before midnight at which one screen goes to the countdown, 1 to 99
  # screen: 0              # config index of that screen (default: the rightmost)
```

The time comes from the Pi's own clock and time zone. To see the last minute beforehand, use **Play the last minute** under **Settings**, **New Year** in the web UI, or run `rackscreen play new-year`.

## Install

One line on the Pi, no clone:

    curl -fsSL https://github.com/silkepilon/RackScreen/releases/latest/download/install.sh | bash

It downloads the latest `aarch64` release and runs `sudo rackscreen install`: the binary goes to `/usr/local/bin`, a default `/etc/rackscreen/config.yaml` is written and handed to your user (so the web UI can save it), the `rackscreen@<user>` service is installed and started, a sudoers drop-in lets that user run `rackscreen update` and `rackscreen tailscale-setup` (and nothing else) so the web UI can update itself and set up Tailscale, and SPI is enabled in the boot files (it asks `y/N` on a terminal; piped from `curl` it just does it). At the end it prints the address of the web UI: open **http://&lt;pi&gt;:8740** and everything else happens there. `rackscreen install` is idempotent; `--yes` skips the boot question and `--no-boot` leaves the boot files alone. `sudo rackscreen uninstall` removes the service, drop-in and binary and keeps the config unless you add `--purge`.

> [!NOTE]
> Enabling SPI edits the boot files, so reboot the Pi afterwards before the panels light up.

To upgrade, press **Update** under Updates on the web UI's Settings page, re-run the one-liner, or run `sudo rackscreen update`. It downloads the latest release, verifies its minisign signature against the public key built into the binary (a release that is unsigned, signed with another key or signed for another version is not installed), swaps `/usr/local/bin/rackscreen` and restarts the service; `rackscreen update --check` only reports (exit 0 up to date, 1 update available, 2 unknown). Your config is left alone either way.

Config is YAML at `/etc/rackscreen/config.yaml`, with the defaults in [`config.example.yaml`](config.example.yaml). The kubeconfig defaults to `~/k8s-monitor.yaml` of the service user. Upgrading from v0.1: `~/.config/rackscreen/config.toml` is no longer read, so re-enter your settings in the web UI.

## Web UI

The running service serves a website on port 8740 (`web:` in the config; `bind: 127.0.0.1` keeps it local, `password` asks for a login once per browser). Open **http://&lt;pi&gt;:8740** from any device on the LAN; `rackscreen` with no arguments prints the address. No CDN, no internet needed: the frontend is built into the binary.

A dock at the bottom leads to six pages, and its search (or `/`) to every widget, show, source and setting:

- **Home** — the four panels mirrored live (what the glass shows, as PNG frames over a WebSocket); click one to show another widget on it for 30 seconds. Below them what comes next on each screen, shows to play, and the last 24 hours of cluster CPU, memory, temperature and rack power. When something is wrong it says so at the top, with the button that fixes it.
- **Screens** — each screen's loop on a line in time: drag a widget to move it, also to another screen, pull its edge to give it more or less time, or add one from the library.
- **Shows** — every pixel show, which of them play by themselves and how often, how the screens hang, and your GIFs (search GIPHY, or paste a link).
- **Sources** — where the widgets get their data: Kubernetes, the UPS, weather and sky, Spotify, Home Assistant and the others, with what each feeds, what it says now, and its settings and logins.
- **Power** — the UPS safe shutdown as a line in time, with its triggers, machines, tests, setup and history; see [UPS safe shutdown](#ups-safe-shutdown).
- **Settings** — brightness and night, transitions, the password, [Tailscale](#tailscale), the state of the Pi, updates and the theme. **Advanced** has calibration and wiring, rendering, thresholds, the web address, the config file and the logs.

A change applies at once and can be undone from the notice that follows it. What restarts the panels or the service is saved apart, and says so first.

Every change is validated, written atomically and taken over by the running panels at once: they keep their picture, and only sources whose settings changed fetch again. A change to the number of screens, their wiring, rotation or SPI clock, or to `display.fps` or `display.spi_chunk` opens the displays again (about a second; the panels go dark briefly) while the website stays up. A change to the `web:` block restarts the whole process; systemd brings it back and the page reconnects. Secrets (tokens, API keys, passwords) are never sent to the browser; a field shows whether one is set and can be replaced or cleared.

Everything the UI does is a JSON API under `/api` (`/api/status`, `/api/config`, `/api/control/...`, `/api/live` for frames, `/api/logs/stream` for logs). `PATCH /api/config` changes a few settings by path, `POST /api/control/show` puts any widget on one screen or all of them for 3 to 300 seconds, and `POST /api/control/stop` ends that and a running show. Non-GET requests need the header `X-RackScreen: 1`; with a password set, a session cookie.

    curl -X PATCH http://<pi>:8740/api/config -H 'X-RackScreen: 1' -H 'Content-Type: application/json' \
      -d '{"set": {"screens.0.roles": ["cpu", "moon"], "shows.every_mins": 20}}'
    curl -X POST http://<pi>:8740/api/control/show -H 'X-RackScreen: 1' -H 'Content-Type: application/json' \
      -d '{"role": "weather", "screen": 0, "secs": 30}'

## Tailscale

Reach the web UI (and SSH) from anywhere over your own [Tailscale](https://tailscale.com) network, set up under **From anywhere** on the Settings page. It only acts once a web password is set (Settings → Access), since Tailscale can give remote access to the Pi.

1. **Install Tailscale** runs `sudo rackscreen tailscale-setup` for you: Tailscale's official installer when it is missing, `systemctl enable --now tailscaled`, and `tailscale set --operator=<service user>` so the service can run `tailscale up/down/login/logout/set/serve` without root from then on. Installs from before this feature need `sudo rackscreen install` once more to allow the one-click button (it adds the command to the sudoers drop-in); until then the page shows `sudo rackscreen tailscale-setup` to run once over SSH.
2. **Log in** with your browser (a new tab plus a QR code for your phone; the page notices when you approve the Pi) or with an auth key from the admin console (handed to `tailscale up` in a private temporary file, never on the command line). Optionally pick the device name and turn on Tailscale SSH (off by default; your tailnet's access rules decide who may log in, possibly as root).
3. Once connected the page shows the Pi's MagicDNS name and Tailscale IPs, a connect switch, the other devices on your tailnet, **Share this page over Tailscale (HTTPS)** and **Tailscale SSH**.

Sharing over HTTPS runs `tailscale serve --bg --https=443 http://127.0.0.1:<web port>`: the UI opens at `https://<pi>.<tailnet>.ts.net` with a real certificate, for your tailnet only. That also makes **Use my location** under Sources → Weather and sky work, which browsers only allow over https. The first time, Tailscale may ask you to allow HTTPS certificates for the tailnet; the page links there. It needs `web.bind` to be `0.0.0.0` (the default) or `127.0.0.1`, and leaves https:443 alone when something else is served there.

Everything else is plain Tailscale: `tailscale status` over SSH shows the same state, and logging out on the page is `tailscale logout`.

## Screens and roles

Every screen shows one or more **roles** and cycles through them. Thirty-four roles exist:

| Role | Data source | Tile |
|---|---|---|
| `cpu` | Prometheus | ring the load, pill the node count or "High load", card the last minute |
| `mem` | Prometheus | ring memory use, pill GB used of total or "High memory", card the last 90 s |
| `pods` | Kubernetes API | ring running, pending and failed, card pending and failed counts |
| `health` | Kubernetes API + Prometheus | a segment per node, pill the first node not ready, card alerts and not-ready; the top download in download mode |
| `thermal` | Prometheus | ring the hottest node (amber from `hot node temp °C` − 5, red from + 5), card a bar per node |
| `storage` | Prometheus (Longhorn) | ring the used share per volume, pill used of total or the degraded volume, card a stacked bar and free space |
| `power-mix` | Electricity Maps | twenty 5 % segments by source, the leader first from the top right, a capsule per source worth two segments |
| `renewable` | Electricity Maps | ring the renewable share, pill the fossil-free share, card today |
| `gh-activity` | GitHub | ring today against the month's best, pill best day and streak, card this week |
| `weather` | Open-Meteo | ring the day's low to high, pill the condition and the rain hint, card the next 12 h |
| `wind` | Open-Meteo | ring the speed, pill the gusts, card a compass strip |
| `aqi` | Open-Meteo | six bands with a marker, pill the level, card the last 24 h |
| `rain` | Buienradar | minutes to rain (or mm/h while raining), card the next two hours |
| `sun` | computed | the next sunset or sunrise, ring the day or night so far, pill the next event (Sunrise/Sunset) and the countdown |
| `moon` | computed | ring the illuminated fraction, pill the phase, card days to full and new |
| `iss` | Celestrak + SGP4 | a globe following the station with day, night and city lights, its ground track (solid behind, dashed ahead), ring filling over the 90 minutes before a pass, pill countdown and height |
| `ups` | Prometheus (nut-exporter) | ring the charge, pill mains or battery, card runtime and load |
| `watts` | NUT (upsd) or Prometheus (nut-exporter) | ring today as a 24-hour clock of hourly averages (now white, later hours yesterday's, dimmed), pill today's peak, card kWh today and average watts |
| `net` | Prometheus (node-exporter) | ring the total, pill down and up, card a download sparkline |
| `deploys` | Argo CD | syncs today, a segment per application, card syncs per hour |
| `media` | Prometheus (scraparr) + Radarr/Sonarr/Lidarr | ring movies, series and artists, pill the download count or the library size, card the active download or the last item added |
| `traffic` | Prometheus (Traefik) | req/s, ring the three busiest services, pill the busiest and the 5xx share, card the last 90 s |
| `restarts` | Prometheus (kube-state-metrics) | restarts in 24 h, a segment per hour (green 1, amber 2–5, red 6+), pill the worst pod, card restarts per hour |
| `uptime` | Prometheus (node-exporter) | longest uptime in days, a segment per node, pill the latest reboot, card days per node |
| `fans` | Prometheus (node-exporter hwmon pwm) | busiest fan power in %, ring full at 100 %, amber over 85 %, pill the node or "All at 49 %", card a bar per node |
| `mains` | Prometheus (nut-exporter) | input voltage on six bands, pill stable or low/high voltage with the UPS load, card the last 24 h |
| `load` | Prometheus (node-exporter) | highest 1-minute load, a segment per node by load per core, card the cluster means |
| `ci` | GitHub Actions | passes over the last twelve runs, a segment per run, pill the newest run, card average run time and failures |
| `jellyfin` | Jellyfin | time left, ring the position (amber movie, cyan episode, dim when paused), pill direct play / transcoding / paused, card title, episode or year and viewer |
| `printer` | Bambu Lab (local or cloud MQTT) | print progress in %, ring in the filament colour (green when done, red when failed), pill time left / paused / done N ago, card job, layer and nozzle/bed temperatures |
| `ha:<name>` | Home Assistant | a number with its unit and a 30-minute sparkline, or a state as a word (On, Open, Away); the icon follows the device class |
| `music` | Spotify + Jellyfin | album cover, ring the track's progress (green Spotify, violet Jellyfin, dim when paused), pill time left / paused / played N ago, card song, artist and device |
| `sen` | Sen's ISS stream (YouTube) | the live picture of the Earth, full panel, nothing drawn over it; skipped at night, during camera switches and replays |
| `portwatch` | portwatch-vi.xyz (no key) | the leading GTA VI PC-port effort's score on a route ring with a marker per milestone, pill its name (a check when verified, a lock for a private build), tiles its fps and GPU logos, footer the site's update age; skipped until the first data arrives |

The **Screens** page of the web UI edits them; it calls a role a widget. A screen with a single role never cycles.

Only one screen changes at a time by default, the next one picked at random from those whose interval has elapsed, because four displays transitioning together stall the shared SPI bus; **Change one screen at a time** under Settings → Advanced → Rendering (or `display.one_at_a_time` in the config) turns that off.

### Transitions

How one role gives way to the next is a style you pick under **Transitions** on the **Settings** page (or `transitions:` in the config). Every style there plays a live preview. The styles: **fade** (via black, the default), **crossfade**, **cut**, **slide** (the next role pushes the old one out), **cover** (it slides in over the old one), **wipe** (a soft edge sweeps across), **iris** (a circle opens from the middle, or closes into it), **clock** (a sweep from twelve o'clock), **dissolve** (soft patches), **zoom** (the old one scales away as the next one scales in) and **blinds** (strips). Slide, cover and wipe take a direction (left, right, up, down), iris and zoom in or out, clock clockwise or not, blinds horizontal or vertical. The duration runs from 0.15 to 2 s; *Random* picks a style and direction per transition (never a cut).

Shows go in and out through the same style, or their own with *Its own style*; a directional style sweeps across the four panels one after the other, from the left (from the right for a leftward one), so a wipe runs along the rack. *Try it on the rack* makes every cycling screen change role now (not during a show, at night or under the test pattern). Styles that change every pixel every frame (crossfade, slide, cover, dissolve, zoom) push a full frame over SPI each time; they look smoothest at 30–60 fps. A config without a `transitions` block behaves exactly as before: the 0.4 s fade via black.

Besides these, a screen can show a GIF: the role `gif:<name>` plays the GIF called `<name>` in the `gifs:` list; see [GIF role](#gif-role). GIFs appear in the role picker after the built-in roles.

In the config each screen has a `roles` list and a `cycle_secs` (the default time per role; an entry `{ role: iss, secs: 30 }` sets its own); the old single `role` key is still read and upgraded on load. At night (`night.start` to `night.end`) the panels fade to black and then show a dim moon until morning, when the moon fades out and the screens come back on their own. The panels stay on all night.

## Electricity mode

The grid roles (`power-mix`, `renewable`) use [Electricity Maps](https://app.electricitymaps.com). Sign in there for a free personal API token, which is tied to one zone. In **Configure** set `electricity enabled` to on, `electricity zone` to your zone code (`NL`, `DE`, `FR`, ...) and paste the token into `electricity api token`. Polling is every `electricity poll secs` (300 by default, never faster than a minute) so the free quota lasts.

> [!NOTE]
> Without a token the grid roles say "Token needed" instead of a value: they are configured but have nothing to poll with.

**Status** shows a dot per link, including `electricity`: green after a successful poll, red after failures, grey while nothing has been logged yet.

> [!NOTE]
> The `price` and `carbon` roles were removed in 0.10.1. An older config still loads: those entries are dropped from each `roles` list with a warning (a screen left with no roles is an error naming them), and a `price:` block is ignored.

The mix colours and the source icons are the ones from the Electricity Maps web app, under their own licence; see [Licence](#licence).

## Sky roles

`weather`, `wind`, `aqi`, `rain`, `sun`, `moon` and `iss` all need to know where the rack is: set `location lat` and `location lon` in **Configure** (decimal degrees). Without them these roles say "Location needed".

- **Weather, wind and air quality** come from [Open-Meteo](https://open-meteo.com), free and without a key; turn on `weather enabled`. One forecast call and one air-quality call every `weather poll secs` (600 by default). The weather tile shows the day's low and high at the two ends of its ring and the next 12 hours as a curve; wind slides a compass strip to the direction; air quality draws the last 24 hours.
- **Rain** is the [Buienradar](https://www.buienradar.nl) two-hour nowcast, five-minute slots, free and without a key, for the Netherlands and Belgium; turn on `rain enabled`. The big number counts down to the first wet slot (or shows mm/h while it rains), and the card has the next two hours as bars.
- **Sun and moon** are computed on the Pi from the location and the clock, nothing to configure. The moon card counts the days to the next full and new moon.
- **ISS** fetches the station's orbital elements from [Celestrak](https://celestrak.org) once a day and predicts the next pass above `iss min elevation °` (10 by default); turn on `iss enabled`. The screen shows the Earth from above the station: where it has been and where it is heading, with the day and night sides as they are right now. The ring fills over the 90 minutes before a pass and the pill counts down to it ("Overhead" during one). While the station can be seen by eye (at least 10° up, a dark sky at home, the station still in sunlight) a white dot marks home on the globe.

The rain nowcast is decoded on the Dutch clock whatever the Pi is set to: Buienradar covers NL and BE and stamps its slots in `Europe/Amsterdam`, so the bars line up with "now" on a Pi left on UTC as well. The sun tile does use the Pi's own zone, so still set it once with `sudo timedatectl set-timezone Europe/Amsterdam`.

## GitHub role

`gh-activity` shows your contribution calendar: the ring is today against your best day of the last 30, the pill the best day and your streak, the card this week as seven bars.

Create a fine-grained personal access token at github.com with read access to contents, metadata and Actions on the repositories you care about (contributions and the events feed need no extra permission), turn on `github enabled` and paste it into `github token`. The calendar is refreshed every five minutes and the events feed every `github poll secs` (60, the minimum GitHub allows); together with the Actions checks for repositories pushed to recently that is a few hundred requests an hour, far below the limit. Without a token the role says "Token needed".

## Media role

`media` reads the library counts the [scraparr](https://github.com/thecfu/scraparr) exporter puts in Prometheus (`radarr_movies_total`, `sonarr_series_total`, `lidarr_artists_total`). The card shows the download with the least time left from the Radarr, Sonarr and Lidarr queues: turn on `media enabled` in **Configure** and paste each app's API key (Settings → General) into `radarr api key`, `sonarr api key` and `lidarr api key`; an app without a key is skipped. The services are reached over the same kube tunnel as Prometheus, in `media namespace` (`arr-stack`), `service: auto` picking the first service whose name contains the app's. Without any key the card falls back to the most complete qBittorrent torrent. When an item leaves a queue completed the card says "added just now" for a minute, then shows the last item added and its age.

## CI role

`ci` shows the last twelve GitHub Actions runs across your repositories: passes over total as the number, one segment per run (green passed, red failed, blue running, dark cancelled), the newest run in the pill and the average run time in the card. It uses the `github token`; set `github ci repos` to a comma-separated `owner/repo` list, or leave it empty to watch your non-fork repositories pushed in the last seven days (at most ten). A repository the token cannot read is skipped with one warning an hour.

## Jellyfin role

`jellyfin` shows what is playing on your Jellyfin server: the time left as the number, the position on the ring (amber for a movie, cyan for an episode, dimmed while paused), "Direct play", "Transcoding" or "Paused" in the pill, and the title, episode or year and the viewer in the card. With several sessions it picks the one that started most recently. Turn on `jellyfin enabled`, set `jellyfin url` to the server (`http://192.168.0.x:8096`; it lives outside the cluster, so the Pi must reach it directly) and paste a key from Dashboard → API Keys into `jellyfin api key`; `jellyfin poll` is 5 s by default. While the URL is empty the tile says "Check config"; an unreachable server says "Jellyfin offline" and a rejected key "Check API key". With nothing playing it shows the last thing watched this run. Music is not shown here: audio sessions go to the `music` role.

## Music role

`music` shows what you are listening to on Spotify or Jellyfin: the album cover, the track's progress on the ring (green for Spotify, violet for Jellyfin, dimmed while paused), the time left in the pill and the song, artist and device in the card. When both play, the one started last wins; a playing source beats a paused one. With nothing playing it shows the last track heard, dimmed, and "played 12 min ago"; before anything played this run it says "nothing playing". Without a Spotify login and without a Jellyfin URL the tile says "Check config".

Jellyfin needs nothing extra: the `jellyfin` settings above also feed the music screen. Spotify needs a free app of your own:

1. Create an app at [developer.spotify.com](https://developer.spotify.com/dashboard) (Web API), and add `http://127.0.0.1:8888/callback` as its redirect URI.
2. In the web UI, open **Spotify** under Sources and paste the app's client ID.
3. Open the login address it shows (or scan the QR code with your phone) and log in. The browser then fails to load `127.0.0.1`, which is expected; copy the whole address from its address bar and paste it into the field.

The login (Authorization Code with PKCE, no client secret) is written to `~/.local/state/rackscreen/spotify.json` of the service user, mode 0600; the config only holds the client ID. The access token is refreshed on its own. If Spotify ever refuses the login, the page says "Token expired, log in again". Spotify is polled every 3 s while playing and every 15 s otherwise.

## Printer role

`printer` shows a Bambu Lab printer (X1, P1, A1 series) over its own MQTT broker on the LAN, or through Bambu Lab's cloud with an account login: the progress as the number and the ring, in the colour of the loaded filament (from the AMS or the external spool; very dark filament is lightened so it shows on black), time left in the pill, and the job, layer and nozzle/bed temperatures in the card. Paused dims it, a finished print turns the ring green with "Done · 12 m ago", a failed one red. While the printer is idle or switched off the card shows the last job seen.

On the printer, turn on **LAN only mode** and then **Developer Mode** (Settings → WLAN on the screen; recent firmware only allows local access this way). Note the **access code** shown there and the **serial number** (Settings → Device), then fill in **Bambu Lab** under Sources, or `bambu` in the config, with the printer's IP address. RackScreen connects to port 8883 as `bblp`, asks for a full report once, and merges the partial updates after it. A printer that is off is retried quietly (5 s up to every minute); a wrong access code says "Check access code" and is retried every 5 minutes. The printer's certificate is issued by Bambu for the serial, not the address, so it is trusted on first use: the certificate the printer presents on the first connection is pinned in `~/.local/state/rackscreen/bambu-printer-cert.json` (its SHA-256, by serial), and a later connection that presents another one is refused with an error in the log (the role shows the printer as offline). If you reset or replace the printer, remove its serial from that file (or the file) to trust the new certificate.

**Bambu Cloud** instead needs no LAN only mode or Developer Mode (and the printer must not be in LAN only mode). Pick **Bambu Cloud** at **Bambu Lab** under Sources, log in with the Bambu Lab account's email and password, then enter the code Bambu Lab emails you (or the authenticator code, with two-factor login on), and pick the printer from the account's list. The password goes to Bambu Lab only; the Pi keeps the login's token in `~/.local/state/rackscreen/bambu.json` (mode 0600) and reads the printer from `us.mqtt.bambulab.com` (`cn.` for China accounts), with the certificate checked. A login lasts about three months; when it runs out or is refused the role says "Not logged in" until you log in again, which takes effect within seconds, without a restart. Accounts made with Google or Apple sign-in need a password set at bambulab.com first. This uses the same unofficial interface as Bambu Studio and Home Assistant's Bambu Lab integration, so Bambu Lab can change it.

## Home Assistant role

`ha:<name>` shows one Home Assistant entity; add as many as you like, each is a role of its own. A number shows big with its unit, the ring filled over the range you give (`min`/`max`), or 0–100 for percentages and −10–35 °C for temperatures, and the last 30 minutes as a sparkline (one sample a minute). Anything else reads as a word: `on`/`off`, `Open`/`Closed` for doors and windows, `Motion`/`Clear`, `Home`/`Away`, with when it last changed in the card. The icon and colour follow the device class (thermostat, humidity, power, battery, door, light, switch).

Open **Home Assistant** under Sources, set the address the Pi can reach (`http://homeassistant.local:8123`) and a **long-lived access token** (your profile → Security in Home Assistant), then add entities there or in the config:

```yaml
homeassistant:
  enabled: true
  url: http://homeassistant.local:8123
  token: "eyJ..."
  poll_secs: 15
  entities:
    - { name: living, entity: sensor.living_room_temperature }
    - { name: door,   entity: binary_sensor.front_door, label: Front door }
    - { name: hall,   entity: climate.hall, attribute: current_temperature, unit: "°C" }
    - { name: solar,  entity: sensor.solar_power, min: 0, max: 4000 }
screens:
  - { roles: [cpu, "ha:living", "ha:door"], cycle_secs: 10, ... }
```

`label` replaces the entity's friendly name in the pill, `attribute` shows an attribute instead of the state, and `unit` replaces the entity's unit. Only entities a screen shows are polled. A refused token says "Check token", a wrong id "Entity not found".

## SEN live role

`sen` shows [Sen](https://www.sen.com/live)'s live 4K view of the Earth from the International Space Station, the same stream as on sen.com and YouTube, at 15 frames a second over the whole panel with nothing drawn over it. There is nothing to configure: add `sen` to a screen. Give it more time than a tile, for example `{ role: sen, secs: 60 }`.

Only real live footage is shown. The stream also carries the night side (black), a "switching camera" card and replays; then the role is skipped: a screen goes on to its next role, and leaves `sen` right away if it was showing. A screen that has nothing else to show draws the `iss` globe until the live picture is back. The station's night (about a third of every 92-minute orbit) is predicted from its orbit, so turn on `iss enabled` and set the location (see [Sky roles](#sky-roles)); the globe needs both too.

The stream costs nothing while no screen shows it. It starts about 8 seconds before the role's turn (when it is not live by then, the turn is skipped) and stops 10 seconds after the last screen left it, which frees the decoder and its buffers. The Pi takes the 640×360 variant (about 0.2 Mbit/s for a calm view, up to 1 Mbit/s), decodes it with [OpenH264](https://www.openh264.org) and shows the 280×280 square above the stream's info bar. When YouTube cannot be reached the role is skipped and tried again after 1, 5, 15 and then every 60 minutes; the log says why.

The simulator (`--source fake`) plays a recorded five seconds of the stream in a loop instead.

## PortWatch role

`portwatch` shows who leads the race to port GTA VI to PC, as ranked by [PortWatch VI](https://portwatch-vi.xyz): the leader's score with the site's own formula, on a ring of ten bands with a marker per milestone (groundwork, exe runs, first frame, main menu, in the world, playable, complete), the effort's name in the pill, its fps and GPUs in the tiles. There is no key and nothing to configure: add `portwatch` to a screen. The Pi fetches the site's `tracker.json` only while a screen uses the role, every 15 minutes (`portwatch.poll_secs`, at least 300) and with its ETag, so an unchanged file costs one short request. Until the first fetch succeeds the role is skipped (a screen with nothing else shows "Waiting for data"); after that a failed fetch keeps the last leader on screen and is tried again after 1, 5, 15 and then every 60 minutes. The footer says how long ago the site updated, which shows when the data is stale.

## GIF role

`gif:<name>` shows a GIF over the whole panel, with no ring or icon, for the screen's `cycle_secs` like any role, and crossfades in and out like the rest. Add GIFs on the **Shows** page of the web UI (it checks the link and previews it), or in the config:

```yaml
gifs:
  - { name: party, url: "https://giphy.com/gifs/some-slug-AbCdEf123" }
  - { name: nod,   url: "https://tenor.com/view/some-slug-12345678" }
screens:
  - { roles: [cpu, "gif:party", mem], cycle_secs: 10, ... }
```

Paste the link from the browser; no API key is needed. To search GIPHY right on that page instead, add a free key from developers.giphy.com under Sources → GIF search (`gif_search.giphy_key`); the Pi makes the search calls, the key never reaches the browser, and results are cached for 10 minutes. With the box empty it shows what is trending. Tenor closed its search to others in June 2026; its links still work. A GIPHY page (`giphy.com/gifs/...`) or media link (`media*.giphy.com/media/<id>/...`) becomes `i.giphy.com/<id>.gif`; a Tenor page (`tenor.com/view/...`) is fetched once for its `.gif`; `media*.tenor.com` links and any other `https` link ending in `.gif` are used as is. Names are lowercase letters, digits and `-`.

The Pi downloads each GIF a screen uses once (at most 20 MB) and keeps it in `~/.cache/rackscreen/gifs` of the service user (`$XDG_CACHE_HOME/rackscreen/gifs` when that is set), so a restart works offline. It is scaled to fill the round panel (centre crop) and plays at its own frame timing; frames of 0 or 10 ms play at 100 ms, as in browsers. GIFs longer than 150 frames keep every n-th frame, with the timing kept. **Memory:** a decoded GIF takes up to about 35 MB (150 frames × 230 KB), so mind the Pi 3B+'s 1 GB when adding many. Until a GIF is ready the screen says "Loading"; if it cannot be fetched or decoded it says "GIF failed" (the reason is in the log). A failed download is tried again after 1, 5 and 15 minutes, then hourly, so a Pi that boots before its network is up still gets its GIFs; a GIF that downloads but does not decode (a canvas over 4 megapixels, say) is left until the next restart. GIFs are fetched only over `https` from internet hosts, redirects included: a link to `localhost` or a private, loopback or link-local address is refused. Two GIFs may not share a link.

## Configuration

<details>
<summary><code>config.example.yaml</code> — every key, with the defaults</summary>

```yaml
# RackScreen configuration. Installed to /etc/rackscreen/config.yaml.

k8s:
  kubeconfig: ~/k8s-monitor.yaml

prometheus:
  namespace: monitoring
  service: auto            # "auto" picks the first service containing "prometheus" that exposes `port`
  port: 9090
  poll_secs: 5
  ignore_alerts: [Watchdog, InfoInhibitor]

qbittorrent:
  enabled: true
  namespace: arr-stack
  service: qbittorrent
  port: 8080
  user: ""                 # empty = rely on "bypass auth for localhost"
  pass: ""
  poll_secs: 3

night:
  enabled: true
  start: "23:00"
  end: "07:00"

thresholds:
  hot_cpu: 90
  hot_mem: 90
  hot_temp: 70

electricity:
  enabled: false           # set true and add your free token from app.electricitymaps.com
  zone: NL
  token: ""
  poll_secs: 300

location:
  lat: null                # decimal degrees; needed by weather, wind, aqi, rain, sun, moon and iss
  lon: null

weather:
  enabled: false           # Open-Meteo current conditions + air quality, no key
  poll_secs: 600

rain:
  enabled: false           # Buienradar two-hour nowcast (NL/BE), no key
  poll_secs: 300

iss:
  enabled: false           # next ISS pass, computed from the Celestrak TLE
  min_elevation: 10        # degrees above the horizon that count as a pass

# portwatch:
#   poll_secs: 900         # how often portwatch-vi.xyz/data/tracker.json is
#                          # checked (min 300); used by the portwatch role

github:
  enabled: false           # fine-grained token: read access to contributions, events and Actions
  token: ""
  poll_secs: 60
  ci_repos: []             # owner/repo for the ci role; empty = your repos with runs in the last 7 days

argocd:
  enabled: true            # watch applications.argoproj.io for the deploys role
  namespace: argocd

media:
  enabled: false           # arr queues for the media role's download card (library counts come from Prometheus)
  namespace: arr-stack
  radarr: { service: auto, port: 7878, api_key: "" }
  sonarr: { service: auto, port: 8989, api_key: "" }
  lidarr: { service: auto, port: 8686, api_key: "" }

jellyfin:
  enabled: false           # now playing from a Jellyfin server, outside the cluster
  url: ""                  # e.g. http://192.168.0.x:8096
  api_key: ""              # Jellyfin Dashboard → API Keys
  poll_secs: 5             # >= 2

bambu:
  enabled: false           # a Bambu Lab printer for the printer role
  mode: lan                # lan (LAN only + Developer Mode) or cloud (a Bambu Lab login in the web UI)
  region: global           # cloud: global or china
  host: ""                 # lan: the printer's IP address
  serial: ""               # Settings → Device on the printer (cloud: picked in the web UI)
  access_code: ""          # lan: the LAN access code

homeassistant:
  enabled: false           # entities for the ha:<name> roles
  url: ""                  # e.g. http://homeassistant.local:8123
  token: ""                # profile → Security → long-lived access token
  poll_secs: 15            # >= 5
  # entities:
  #   - { name: living, entity: sensor.living_room_temperature }

spotify:
  enabled: false           # now playing from Spotify on the music role
  client_id: ""            # your own app at developer.spotify.com; log in from the web UI

shows:
  enabled: true            # pixel-art shows across all screens as one wide scene
  every_mins: 15           # minutes between shows, >= 2; never at night
  gap_mm: 25               # bezel gap between two panels
  # list: [freight]        # show ids to pick from (default: every show)
  # order: [0, 1, 2, 3]    # config index of each screen from the left (default: config order)

web:
  enabled: true            # the web UI the service serves; open http://<pi>:8740
  bind: 0.0.0.0            # every interface; 127.0.0.1 for local only
  port: 8740
  password: ""             # empty = no login; set one when the LAN is shared

# GIFs a screen can show as the role gif:<name>: paste a GIPHY or Tenor link, or
# any https link ending in .gif. Each GIF a screen uses takes up to ~35 MB of RAM;
# downloads are cached in ~/.cache/rackscreen/gifs ($XDG_CACHE_HOME/rackscreen/gifs).
# gifs:
#   - { name: party, url: "https://giphy.com/gifs/some-slug-AbCdEf123" }
#   - { name: nod,   url: "https://tenor.com/view/some-slug-12345678" }

# GIF search on the web UI's Shows page. The key is free and optional: create an
# app at developers.giphy.com and pick API. Only the web server uses it.
gif_search:
  giphy_key: ""
  rating: g                # the most a result may be rated: g, pg, pg-13 or r

display:
  brightness: 1.0
  fps: 60
  spi_chunk: 4096          # 65536 once spidev.bufsiz=65536 is in cmdline.txt
                           # (SPI1 writes at most 16384: its driver polls only short
                           # transfers; install/update set spi_bcm2835aux polling_limit_us)
  one_at_a_time: true      # one screen changes at a time, in random order (kinder to the SPI bus)

transitions:
  style: fade-black        # fade-black, crossfade, cut, slide, cover, wipe, iris, clock, dissolve, zoom, blinds
  direction: left          # for slide/cover/wipe: left, right, up, down; iris/zoom: in, out;
                           # clock: cw, ccw; blinds: horizontal, vertical (empty = the style's default)
  secs: 0.4                # 0.15 to 2
  random: false            # a random style (and direction) for every transition
  # shows: { style: wipe, direction: right, secs: 0.6 }   # the shows' own; default: the same as above

# Each screen cycles through its `roles` list, `cycle_secs` seconds each; an
# entry like `{ role: iss, secs: 30 }` keeps its own time (3 to 300 s).
# Roles: cpu, mem, pods, health, thermal, storage, power-mix, renewable, gh-activity,
#        weather, wind, aqi, rain, sun, moon, iss, ups, net, deploys, media,
#        traffic, restarts, uptime, fans, mains, load, watts, ci, jellyfin,
#        music, printer, sen (live video of Earth from the ISS),
#        portwatch (the leading GTA VI PC port on portwatch-vi.xyz),
#        gif:<name> (a GIF from the gifs: list),
#        ha:<name> (an entity from homeassistant.entities)
# hz: SPI clock. The Pi 3B+ divides a 400 MHz core clock, so the real steps
# are 40, 50 and 66.7 MHz. 50 MHz ran clean on all four panels; 66.7 MHz glitched.
screens:
  - { roles: [cpu],    cycle_secs: 15, spi: 0, cs: 0, dc: 6,  rst: 5,  rotate: 270, hflip: false, hz: 50000000 }
  - { roles: [mem],    cycle_secs: 15, spi: 0, cs: 1, dc: 13, rst: 26, rotate: 270, hflip: true,  hz: 50000000 }
  - { roles: [pods],   cycle_secs: 15, spi: 1, cs: 0, dc: 23, rst: 22, rotate: 270, hflip: true,  hz: 50000000 }
  - { roles: [health], cycle_secs: 15, spi: 1, cs: 1, dc: 4,  rst: 27, rotate: 270, hflip: true,  hz: 50000000 }
```

</details>

- **`k8s`** — the kubeconfig the pod, node and alert watches use; `~` is the service user's home.
- **`prometheus`** — where the metrics come from; `service: auto` picks the first service whose name contains "prometheus" and exposes `port`, and `ignore_alerts` keeps the always-on ones out of the health role.
- **`qbittorrent`** — the client behind the download monitor; turn it off and HEALTH stays a health ring.
- **`night`** — the window in which the panels fade to a dim moon, on the Pi's local clock.
- **`thresholds`** — when a node counts as hot: the CPU and memory percentages at which `cpu` and `mem` turn amber, and the temperature around which `thermal` turns amber (5 °C below) and red (5 °C above).
- **`electricity`** — see [Electricity mode](#electricity-mode).
- **`location`**, **`weather`**, **`rain`**, **`iss`** — see [Sky roles](#sky-roles).
- **`github`** — see [GitHub role](#github-role) and [CI role](#ci-role).
- **`argocd`** — the namespace whose Argo CD applications feed `deploys`; off, and the role shows no data.
- **`media`** — see [Media role](#media-role).
- **`jellyfin`** — see [Jellyfin role](#jellyfin-role).
- **`bambu`** — see [Printer role](#printer-role).
- **`homeassistant`** — see [Home Assistant role](#home-assistant-role).
- **`shows`** — see [Shows](#shows).
- **`gifs`** — see [GIF role](#gif-role).
- **`display`** — global brightness, frame rate, the SPI write chunk and whether screens change one at a time.
- **`web`** — the web UI: on/off, bind address, port and an optional password.
- **`screens`** — one entry per panel, top to bottom: which roles it cycles through, how long each is shown, and its wiring and orientation.

## UPS safe shutdown

With the UPS on this Pi's USB and NUT installed, RackScreen can shut the whole
rack down cleanly when mains fails for too long, and bring it back after.

- Every machine on the UPS runs NUT's `upsmon` as a secondary of this Pi
  (k3s nodes over the LAN, TrueNAS SCALE through its built-in UPS service).
- RackScreen reads the UPS straight from `upsd`. When a trigger fires
  (runtime left, time on battery, charge), it pauses ArgoCD, scales the
  apps to 0 (apps on the NAS first), waits for Longhorn volumes to detach and
  then raises NUT's forced shutdown. Every machine powers itself off; this Pi
  goes last (it stops waiting for the others when the battery runs low) and
  tells the UPS to cut its output. The UPS is expected to switch everything
  back on when mains returns, but that is not guaranteed: some Back-UPS
  models stay off when mains comes back during the off-delay (a drill checks
  the BX1600MI).
- After the boot, RackScreen puts the apps back and resumes ArgoCD; a failed
  restore is tried again every 5 minutes.
- On battery, all four panels show the outage 5 seconds in (`power.takeover_delay_secs`):
  runtime, the next trigger, progress, and load.
- Defaults: the runtime trigger fires at 480 s of runtime left (until a
  measurement recommends otherwise), time on battery at 600 s, charge is off;
  NUT's own failsafe (low battery, works without RackScreen) is at 300 s
  runtime or 10 % charge.

Set it up on the **Power** page in the web UI: run nut-setup, add `upsmon` to
each machine with the snippets shown there, commit the ServiceAccount manifest
and paste its token. The power controls need a web password. New installs
start in `dry` mode (shown as "Dry run" on the Power page): a real outage plays
through on the panels (the pill reads `DRY · …`) and in the history, but no app is stopped
and no shutdown is sent. Arm it once the setup checklist is complete, and test
with Dry run and App stop test first; the simulator's `x` key shows the panels.

Needs `sudo rackscreen install` once after updating (sudoers entry for
`rackscreen nut-setup`). The keys are under `power` in
[`config.example.yaml`](config.example.yaml).

## Wiring

BCM numbers, from the config:

| Screen | SPI | CS | DC | RST |
|---|---|---|---|---|
| CPU | 0 | 0 | 6 | 5 |
| MEM | 0 | 1 | 13 | 26 |
| PODS | 1 | 0 | 23 | 22 |
| HEALTH | 1 | 1 | 4 | 27 |

If a screen is rotated or mirrored, change `rotate` (0/90/180/270) and `hflip` for that screen in the config; **Calibration** in the web UI (Settings → Advanced) does it for you while the test pattern is on the glass.

RackScreen renders each screen on its own thread at up to 60 fps, skips frames that did not change and sends only the changed regions over SPI. At 50 MHz a full 240×240 frame takes about 18 ms, so a fully changing screen (a transition) runs at roughly 50 fps while its bus partner is idle.

## Development

The simulator draws the same scenes in a window, so none of this needs a Pi:

    cargo run -- run --sim                           # fake data, keyboard drives events, web UI on http://localhost:8740
    cargo run -- run --sim --source k8s              # real cluster through the config's kubeconfig
    cargo run -- run --sim --config /tmp/rs.yaml --web-port 9000   # a scratch config on another port; --no-web turns the UI off

The frontend lives in `web/` (Vite + React + TypeScript); `npm --prefix web ci && npm --prefix web run build` writes `web/dist`, which `crates/web/build.rs` embeds into the binary on the next `cargo build`. Without a build the binary serves a placeholder page and the API still works. `npm --prefix web run dev` runs the frontend against a running `cargo run -- run --sim` (or with `VITE_MOCK=1` against a mock API, no Pi needed).

Simulator keys: `1` pod started, `2` pod crashed, `3` node down, `4` node up, `5` alert toggle, `6` torrent done, `7` link down, `8` link up, `9` degrade volume, `0` heal volume, `h` hot node, `u` mains loss and back, `d` an application out of sync and back, `g` a GitHub push, `r` a new star, `f` a failed CI run, `l` thunder, `w` rain in five minutes, `i` an ISS pass now, `t` torrent mode, `n` night cycle, `m` the download finishes, `k` a restart burst, `b` a mains brownout and back, `j` Jellyfin playing → paused → idle, `s` music: Spotify playing → paused → Jellyfin → idle, `c` a passing CI run, `x` a UPS outage: on battery → stopping apps → volumes → hosts off → power back → normal, `Esc` quit. `--sim-grid` shows all four panels at once.

Tests: `cargo test --workspace --features sim,pi`. Golden images live in `crates/render/tests/goldens`; regenerate with `UPDATE_GOLDENS=1 cargo test -p rackscreen-render --test golden` and review the PNGs.

Build for the Pi:

    cargo install cross --version 0.2.5
    cross build --release --target aarch64-unknown-linux-gnu --no-default-features --features pi

The binary lands in `target/aarch64-unknown-linux-gnu/release/rackscreen`. CI builds the release binary natively on GitHub's arm64 runner instead (`cargo build --release --no-default-features --features pi`); pushing a `v*` tag publishes it once the tests pass.

Regenerate the media in this README:

    bash .github/media/generate-header.sh
    cargo run --release -p rackscreen-app --example gifs -- .github/media/screens .github/media/shows

The design notes are in [`docs/superpowers/specs/2026-09-05-rackscreen-design.md`](docs/superpowers/specs/2026-09-05-rackscreen-design.md).

## Licence

Code MIT, see [`LICENSE`](LICENSE). Icons: [Lucide](https://lucide.dev) (ISC), `assets/icons/LICENSE`; the role icons at the top of each screen are [Material Symbols](https://fonts.google.com/icons) Rounded (Apache 2.0), `assets/icons/ms-*.svg`, see `assets/icons/MATERIAL-LICENSE.txt`. Font: [Outfit](https://github.com/Outfitio/Outfit-Fonts) (OFL), `assets/fonts/Outfit-LICENSE.txt`.

The electricity source icons (`assets/icons/em-*.svg`) come from the Electricity Maps web app and stay under the GNU Affero General Public License v3.0; see [`assets/icons/EM-LICENSE.md`](assets/icons/EM-LICENSE.md). Grid data from Electricity Maps belongs to that service and is subject to its terms.

<p align="center">
  <a href="https://github.com/silkepilon/RackScreen">GitHub</a> &nbsp;·&nbsp;
  <a href="https://github.com/silkepilon/RackScreen/issues">Issues</a> &nbsp;·&nbsp;
  <a href="https://github.com/silkepilon/RackScreen/releases">Releases</a>
</p>
