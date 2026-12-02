# Fart Attack

3D arena brawler. Spheres crop-dust each other. Everything (meshes, gas, maps, sound) is generated in code.

## Run it

```bash
npm install
npm run build      # client -> dist/index.html, server -> dist/server.cjs
npm start          # http://localhost:8080
```

- **Solo:** Free Play (no score or clock, 0 bots by default: explore and practice), Free-for-all, Teams, Last Sphere Standing. Same setup module as the online lobby: modes on the left, description on the right, option lines below.
- **Quick Play:** always-on public free-for-all, 3-minute matches; results, then a fresh arena every match.
- **Create Room:** private lobby with a 5-letter code. Warm up in the arena while the host sets mode, limits, max players, bots, bot skill and low gravity; players ready up (FREE PLAY in the lobby roams the arena and readies you; a LOBBY button brings you back); the host can start once everyone else is ready. New rooms start with 0 bots. After results: Rematch (new arena) or Back to Lobby.
- **Title screen:** a random arena under a blue sky with four spheres that never share a color, eyes or mouth, idling, spinning, jumping and turning around to show off their butts. They fart rarely and stop after two minutes. PLAY SOLO, PLAY ONLINE, CHARACTER, HOW TO PLAY, OPTIONS. ESC steps back through menus; in a match ESC pauses (pause menu has How to Play and Options too).
- **Look:** cel shading (stepped toon lighting + ink outlines; toggle outlines in Options). Display font: Modak (OFL), embedded at build time.
- **Invite links:** the lobby's COPY INVITE LINK gives `…/?room=CODE`; opening it lands on the join screen with the code filled in.
- **Character:** name, 7 colors, flat 2D faces (eyes: dots, googly, spiral, stoned, star; mouths: line, wavy, spiky, open O), eye spacing, eye/mouth position, smile-frown bend, butt size. Preview is still by default (spin toggle, drag to turn). Saved in your browser.
- Dropped connection or page refresh: you get 30 s to reclaim your sphere and score (auto, or the REJOIN button).
- Idle 3 min mid-match = AFK kick (hiding is allowed). Alt-tab / hidden tab: your sphere stops instead of running on held keys. Host leaves = longest-present player becomes host.
- **LAN play:** friends open `http://<your-ip>:8080`. Port and page path via `PORT` / `CLIENT_HTML` env vars.
- **Over the internet:** deploy to Fly.io (below), or tunnel port 8080 for a quick session.

Online play needs the page served by this server (browsers block game sockets from other sites), so the claude.ai preview link is solo-only.

## The arena

- **Gas** flies out as puffs (soft smoke sprites, contact hits), then settles as a heavy volumetric fog (raymarched per pixel; a noise sheet on low graphics): it spreads on the floor, pours off platforms, pools in pits, stops at walls, gets blown by fans, fades over ~6 s. Standing in an enemy's gas hurts (more the thicker it is); jump or climb above it to escape. Team gas is tinted; your own reads pale.
- **Arena edge:** a wrought-iron fence (2.6 m: a plain jump can't clear it; fart-boosting or low gravity can — your own fault) with two mirrored 7.5 m gaps per side. Get pushed through a gap or over the fence and you fall off: an edge kill for whoever hit you last. Outside is open sky.
- **Floors:** each arena mixes 2-3 of concrete, grass and sand in big mirrored patches. Sand is lumpy: gentle sphere-sized rises (up to 22 cm) you roll over. Grass is short dense turf (shell-textured: 7 see-through layers, no per-blade geometry) that spheres sink into slightly; every floor is mottled in a few shades.
- **Hazards:** jump pads (launch you ~7 m up and onward in whatever direction you hit them; standing still goes straight up), slick floor (almost no grip), wall fans (the lane's air moves at 11 m/s — faster than you can run — and carries you and the gas along; bunny hop or fart-boost to beat it; the housing is solid).
- **Collisions:** spheres push each other, you can stand on heads, and ramming someone above ~8.5 m/s body-checks them (shove + short stun + kill credit if they fall in a pit). Mega needs line of sight — crates block it. Turds bounce off walls and land on crates. Stepping on one: feet fly out, backflip, back on your feet in 1 s (some turds also send you skidding 7 m, leaving a brown skid mark).
- **Pacing:** 2 s respawn, 1.5 s spawn protection (attacking ends it), spawns avoid thick gas. Run speed 8.5 m/s; hold SPACE while running to bunny hop (each chained jump adds top speed, up to +5 m/s; it bleeds off when you stay grounded). Arenas are 70 m (45 m for 4 or fewer); pickups keep 10 m apart.
- **Pickups:** first-aid kit (+40 HP), bean (+50% gas), egg (gas damage x1.75 for 12 s), chili (fart power x1.6 for 12 s), red ? box (a special attack). A small icon + label pops above whoever grabs one.
- **Special attacks (E):** thrown where you look; after 3 m they home on the nearest enemy. MATCH ignites gas within 3 m of where it lands and the fire spreads through any touching gas (burns everyone in it, you included, and uses the gas up). POOP STORM: the target poops 3 turds a second for 5 s (they're your turds). ROCKET BUTT: the target farts uncontrollably at triple thrust for 5 s. One special held at a time; lost on death.
- **Launches:** megas and body-checks send people flying, and the more hurt the victim, the farther (x2 at 0 HP): gas them first, then MEGA them over the fence. A kill gives back half a bar. Launched spheres scream (one recording each for "weee" / "AAAA", pitched per player). Rocket butt can't brake or back up, only steer.
- **Free-play coach:** four prompts (bunny hop, air fart-boost, mega, turd), each ticked off by doing it. Clear `faa.coach` in localStorage to see it again.
- **Rematch:** on the results screen everyone can vote; the host, or more than half of the humans, starts it.
- **Feedback:** hit markers + tick, kill ding and +1, recorded announcer (FIRST WHIFF, DOUBLE DUTCH, TRIPLE TOOT, GASSING SPREE, GASSED OUT, PAYBACK, countdown, rounds, winner…; lines in packages/client/assets/vo), a highlight reel of the match's best kills (mega kills, push-offs, multi-kills, yours) playing behind the results scoreboard (slow motion at the kill, orbiting camera, letterboxed; clips include the gas, turds, thrown specials and fire), your camera follows your killer while you wait to respawn, an icon floats over any enemy holding a special, mega shockwave, FOV kick + speed lines, stereo-panned sound.
- **Host / solo toggles:** special attacks on/off, hazards on/off, low gravity.
- **Options:** sensitivity, invert Y, FOV, volumes, announcer + voice, speed effects, graphics quality (dynamic resolution backs off automatically when frames run long).

## Deploy (Fly.io)

One machine in `dfw`, always on. Rooms live in memory, so don't scale past 1 machine and don't enable auto-stop.

First time (from your machine):

```bash
fly auth login
fly launch --copy-config --no-deploy   # keeps fly.toml; pick a new app name if "fart-attack-arena" is taken
fly deploy --ha=false                  # build on Fly's remote builder, start 1 machine
fly scale count 1                      # make sure it's exactly one
fly tokens create deploy -x 999999h    # copy the token
```

Then in GitHub → repo Settings → Secrets and variables → Actions, add `FLY_API_TOKEN` with that token.
After that, every push to `main` runs typecheck + tests and deploys (`.github/workflows/deploy.yml`). Logs: `fly logs`.

## Controls

WASD move · mouse look · SPACE jump · hold LEFT CLICK fart · RIGHT CLICK mega (full bar) · Q turd (20 s cooldown) · E special · fart mid-air to boost · V camera · TAB scores · ENTER chat · ESC menu

## Layout

```
packages/shared/src   tuning, physics, sim, gas field, match rules, mapgen, bots, face, protocol   (runs on client AND server)
  sim.ts              the tick (stepOnePlayer, collisions, simStep); re-exports sim/*
  sim/                types, setup (slots, pickups), combat (damage, death, spawns), gas (puffs, turds), attacks (mega, specials)
packages/server/src   Node http + ws: rooms, codes, quick play, 30 Hz authoritative sim
packages/client/src   three.js render, input, audio, creator, settings, solo + net game sources
  main.ts             frame loop + bootstrap
  app/                dom (elements), state (shared mutable state), stage (renderer + singletons), session (current match + meshes),
                      menus, setup (match config, start solo/online), lobby (+ results), chat, hud, events (sim events -> sound/fx/HUD)
packages/client/index.html   page template (menus, lobby, results, HUD); build inlines the bundle
smoke.ts / nettest.ts headless tests (npm test)
```

All gameplay numbers live in `packages/shared/src/tuning.ts`.

## Netcode

- Server simulates at 30 Hz and sends a binary snapshot every tick: 16 bytes per player (position to the centimeter, facing, flags, score), your own sphere's exact state as floats, 16 bytes per new gas puff, and the gas field as raw bytes every 4 ticks. Rare things (events, match clock, pickups, turds) ride along as a small JSON tail only when they change. ~11 KB/s per player in a full room.
- Your sphere, jumps, farts and mega are predicted locally the same frame you press; server snapshots are reconciled by replaying unacknowledged inputs, small errors fade out.
- Your own gas and turds are emitted locally (zero latency); stepping on a turd is predicted too. Damage, hits and pickups are server-only. The settled-gas field eases toward the server's copy.
- Hardening: page served brotli/gzip with ETag from memory; sockets only from our own origin (`ALLOWED_ORIGINS` env adds more); 8 sockets per address; 120 messages/s per socket; heartbeat drops dead sockets; room creation 5 per minute per address; SIGTERM warns players before a deploy restarts the server.
- Other players render 100 ms in the past (three snapshots: rides out a late or lost one), interpolated between snapshots; their gas appears in sync with their delayed sphere.
