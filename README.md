# Fart Attack

3D multiplayer arena brawler. You are a sphere. Gas your enemies, then MEGA FART them over the fence.

Play: **https://fartattack.lol**

By Jared Robertson.

## How it plays

- Hold fart to leave toxic gas behind you (and boost yourself forward). Gas hurts whoever stands in it.
- Full bar = MEGA FART: launches everyone nearby, and you. The more hurt they are, the farther they fly.
- Kill by gas, or knock them out of the arena through the fence gaps, over the fence, or into a pit.
- Bunny hop (hold jump while running) and fart in mid-air to move fast.
- Turds make people slip. Red **?** boxes give a special: match (ignites gas), poop storm, rocket butt.
- Pickups: first-aid kit, bean (gas), egg (damage), chili (thrust).

Modes: Free Play, Free-for-all, Teams, Last Sphere Standing. Solo against bots or online with friends
(Quick Play, or a private room with a 5-letter code / invite link). Up to 10 players.

Every arena is random: concrete, grass and sand floors, crates, ramps, pits, jump pads, fans, slick floor.

## Controls

| Key | Action |
|---|---|
| W A S D / mouse | move / look |
| Left click (hold) | fart |
| Right click | mega fart (full bar) |
| Space | jump, hold to bunny hop |
| Q | drop a turd |
| E | throw special |
| V | first / third person |
| Tab | scoreboard |
| Enter | chat (online) |
| Esc | menu |

## Run it

```bash
npm install
npm run build      # client -> dist/index.html (+ audio), server -> dist/server.cjs
npm start          # http://localhost:8080
npm test           # sim tests + network tests
```

Port and page path: `PORT` / `CLIENT_HTML` env vars. LAN play: friends open `http://<your-ip>:8080`.

## Deploy

Fly.io, one always-on machine in `dfw` (rooms live in memory: keep it at exactly one machine).
Every push to `main` runs typecheck + tests and deploys (`.github/workflows/deploy.yml`, needs the
`FLY_API_TOKEN` repo secret). Logs: `fly logs`.

## How it's built

TypeScript, three.js, one Node server. No art assets: meshes, faces, gas, maps and sound effects are
generated in code. The only files are the font (Bungee), the title music and the announcer / scream recordings.

```
packages/shared/src   game rules, runs on client AND server
  tuning.ts           every gameplay number
  sim.ts, sim/        the 30 Hz simulation (players, gas, damage, launches, pickups, specials)
  match.ts            modes, rounds, scoring
  physics, world, mapgen, gasfield, bots, face, snapshot, protocol
packages/server/src   authoritative server: rooms, lobby, snapshots, static files
packages/client/src   rendering, input, audio, menus
  main.ts             frame loop
  app/                HUD, menus, lobby, events, tutorial, shared state
  gasFog.ts           gas rendering + the CRT filter
  assets/             music, voice lines
smoke.ts, nettest.ts  tests
```

Netcode: server-authoritative, 30 Hz binary snapshots, client-side prediction for your own sphere,
other players shown 0.1 s in the past. Reconnect within 30 s keeps your sphere and score.

## Credits

Game by Jared Robertson. Font: Bungee (SIL Open Font License).
