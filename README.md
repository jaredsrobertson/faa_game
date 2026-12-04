# Fart Attack

3D multiplayer arena brawler. You are a sphere. Gas your enemies, then MEGA FART them over the fence.

Play: **https://fartattack.lol**

By Jared Robertson.

## How it plays

- Hold fart to leave toxic gas behind you (and boost yourself forward). Gas hurts whoever stands in it.
- Full bar = MEGA FART: launches everyone nearby, and you. The more hurt they are, the farther they fly.
- Kill by gas, or knock them out of the arena through the fence gaps, over the fence, or into a pit.
- Bunny hop (hold jump while running) and fart in mid-air to move fast.
- Turds make people slip. Red **?** boxes give a special: match (ignites gas), poop storm, rocket butt,
  plunger, cork, whoopee cushion.
- Pickups: first-aid kit, egg (damage), chili (thrust), prune juice (speed), air freshener (gas-proof).

Modes: Free Play, Free-for-all, Teams, Last Sphere Standing. Solo against bots or online with friends
(Quick Play, or a private room with a 5-letter code / invite link). Up to 10 players.

Four arena layouts (Flat, Split Level, Corkscrew, Pipes), each built at random from a seed: concrete, grass
and sand floors, crates, ramps, pits, jump pads, fans, slick floor.

## Controls

| Keyboard and mouse | Controller | Action |
|---|---|---|
| W A S D / mouse | left stick / right stick | move / look |
| Left click (hold) | RT (hold) | fart |
| Right click | LT | mega fart (full bar) |
| Space | A | jump, hold to bunny hop |
| Q | X | drop a turd |
| E | RB | throw special |
| V | Y | first / third person |
| Tab | View | scoreboard |
| 1 2 3 4 | d-pad | quick chat |
| Enter | | chat (online) |
| Esc | Start | menu |
| F3 | | performance readout (fps, frame time, resolution, ping, download rate) |

Movement, jump, turd, special and camera keys can be rebound in Options. Controllers use the browser's
standard layout (Xbox, PlayStation, Switch Pro, Steam Deck); in menus the d-pad or left stick moves the
highlight, A chooses, B goes back. Options also has screen shake, calm flashes, colorblind team colors
and HUD size.

## Run it

```bash
npm install
npm run build      # client -> dist/index.html (+ audio), server -> dist/server.cjs
npm start          # http://localhost:8080
npm test           # sim tests + network tests
npm run test:e2e   # browser smoke test of the built game (needs: npx playwright install chromium)
```

Port and page path: `PORT` / `CLIENT_HTML` env vars. LAN play: friends open `http://<your-ip>:8080`.

The page is served with a strict content policy (only its own script runs, sockets only to its own host).
If a proxy in front of the server ever breaks that, `FAA_CSP=report` switches the policy to report-only.
`window.__faa` (game state for tests and the console) exists on localhost, or anywhere with `?debug`.

## Deploy

Fly.io, one always-on machine in `dfw` (rooms live in memory: keep it at exactly one machine).
Every push to `main` runs typecheck + tests and deploys (`.github/workflows/deploy.yml`, needs the
`FLY_API_TOKEN` repo secret). Logs: `fly logs`.
Every pull request runs typecheck, build, tests and the browser smoke test (`.github/workflows/pr.yml`);
it never deploys.

## How it's built

TypeScript, three.js, one Node server. No art assets: meshes, faces, gas, maps and sound effects are
generated in code. The only files are the font (Bungee), the title music and the announcer / scream recordings.

```
packages/shared/src   game rules, runs on client AND server
  tuning.ts           every gameplay number
  sim.ts, sim/        the 30 Hz simulation (players, gas, damage, launches, pickups, specials)
  match.ts            modes, rounds, scoring
  physics, world, mapgen, gasfield, bots, face, snapshot, protocol
packages/server/src   authoritative server
  server.ts           http, static files, sockets, joining and leaving
  room.ts             one room: seats, match loop, snapshots, late-input catch-up
  headers.ts          security headers
packages/client/src   rendering, input, audio, menus
  main.ts             frame loop
  app/                HUD, menus, lobby, events, tutorial, shared state
  input.ts, gamepad.ts  keyboard / mouse / controller, key bindings
  gasFog.ts           gas rendering + the CRT filter
  assets/             music, voice lines
smoke.ts, nettest.ts  sim and network tests
e2e.mjs               browser smoke test
```

Netcode: server-authoritative, 30 Hz binary snapshots, client-side prediction for your own sphere,
other players shown 0.1 s in the past. Gas is sent as changes with a periodic full copy. Inputs that
arrive late are held and made up within limits, so a jittery link does not lose jumps. Reconnect within
30 s keeps your sphere and score.

## Credits

Game by Jared Robertson. Font: Bungee (SIL Open Font License).
