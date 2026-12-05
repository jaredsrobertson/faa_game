// Multiplayer integration test: real server + real sockets with simulated latency.
import { fieldCenter } from './packages/shared/src/gasfield';
import WebSocket from 'ws';
import { startServer, type GameServer } from './packages/server/src/server';
import { pageHeaders } from './packages/server/src/headers';
import { NetGame, type SocketLike } from './packages/client/src/net';
import { packInput, type JoinMsg } from './packages/shared/src/protocol';
import { DEFAULT_FACE } from './packages/shared/src/face';
import type { PlayerInput } from './packages/shared/src/physics';
import type { SimEvent } from './packages/shared/src/sim';
import { C, cellCenter, type World } from './packages/shared/src/world';
import { createPlayer } from './packages/shared/src/physics';
import { TUNING } from './packages/shared/src/tuning';

const ONE_WAY_MS = 60;
const JITTER_MS = 12;

function expect(name: string, ok: boolean, detail: string): void {
  if (!ok) { console.error(`FAIL ${name}: ${detail}`); process.exit(1); }
  console.log(`pass ${name} (${detail})`);
}

let rxBytes = 0; // everything the server sent to test clients

// a socket with one-way delay + jitter, order preserved (like TCP)
// deliver in the order sent, like TCP (separate timers can fire out of order)
function fifo(): (at: number, f: () => void) => void {
  const q: { at: number; f: () => void }[] = [];
  let on = false;
  const pump = (): void => { while (q.length && q[0].at <= Date.now()) q.shift()!.f(); if (q.length) setTimeout(pump, Math.max(1, q[0].at - Date.now())); else on = false; };
  return (at, f) => { q.push({ at, f }); if (!on) { on = true; setTimeout(pump, Math.max(1, at - Date.now())); } };
}
function lagSocket(url: string): SocketLike {
  const ws = new WebSocket(url);
  let outAt = 0, inAt = 0;
  const up = fifo(), down = fifo();
  const delay = (prev: number) => Math.max(prev, Date.now() + ONE_WAY_MS + Math.random() * JITTER_MS);
  const s: SocketLike = {
    get readyState() { return ws.readyState; },
    onopen: null, onmessage: null, onclose: null, onerror: null,
    send(d: string) {
      outAt = delay(outAt);
      up(outAt, () => { if (ws.readyState === 1) ws.send(d); });
    },
    close() { up(outAt, () => ws.close()); }, // in order, like a real socket
  };
  ws.on('open', () => s.onopen?.(undefined as never));
  ws.on('message', (data, isBinary) => {
    inAt = delay(inAt);
    const buf = data as Buffer;
    rxBytes += buf.length;
    // binary frames arrive as ArrayBuffer, like in a browser
    const payload: unknown = isBinary ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) : buf.toString();
    down(inAt, () => s.onmessage?.({ data: payload }));
  });
  ws.on('close', () => down(Math.max(inAt, Date.now()), () => s.onclose?.(undefined as never))); // after the last message, never before it
  ws.on('error', () => s.onerror?.(undefined as never));
  return s;
}

// an open, hazard-free floor cell (no fans, pads, slick) with clear cells around it and two more toward +z
function openCell(world: World, ahead = 2): number {
  const g = world.grid!;
  for (let z = 2; z < g.n - ahead - 1; z++) for (let x = 2; x < g.n - 2; x++) {
    const i = z * g.n + x;
    const lane = Array.from({ length: ahead + 2 }, (_, k) => i + (k - 1) * g.n);
    if (lane.every((c) => [c - 1, c, c + 1].every((k) => g.type[k] === C.Floor && g.haz[k] === 0))) return i;
  }
  if (ahead > 2) return openCell(world, ahead - 1); // cluttered map: take the longest clear lane there is
  throw new Error('no open cell');
}

interface Bot { g: NetGame; inp: PlayerInput; events: SimEvent[]; }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(clients: Bot[], seconds: number, each?: (t: number) => void): Promise<void> {
  const start = Date.now();
  let last = start;
  while (Date.now() - start < seconds * 1000) {
    await sleep(16);
    const now = Date.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    each?.((now - start) / 1000);
    for (const c of clients) {
      const sample = () => { const i = { ...c.inp }; c.inp.mega = false; return i; };
      c.g.update(dt, true, sample, c.events);
    }
  }
}

type Req = { t: 'quick' } | { t: 'create'; bots: number } | { t: 'join'; code: string };
async function connect(url: string, req: Req & { name: string }): Promise<Bot> {
  const msg = { ...req, face: DEFAULT_FACE } as JoinMsg;
  const b: Bot = { g: new NetGame(() => lagSocket(url), msg, () => Date.now()), inp: { forward: 0, strafe: 0, yaw: 0, jump: false }, events: [] };
  const t0 = Date.now();
  while (b.g.status === 'connecting' && Date.now() - t0 < 3000) await sleep(10);
  return b;
}
async function until(clients: Bot[], cond: () => boolean, maxS: number): Promise<boolean> {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < maxS * 1000) await run(clients, 0.05);
  return cond();
}

const HEAVY_BUDGET = 40; // KB/s, worst case (it was 186 before gas went out as changes only)
async function main(): Promise<void> {
  const server: GameServer = await startServer({ port: 0 });
  const url = `ws://127.0.0.1:${server.port}/ws`;

  // ---------- create + join ----------
  const A = await connect(url, { t: 'create', name: 'Alice', bots: 0 });
  expect('create', A.g.status === 'live' && A.g.code.length === 5 && A.g.me === 0, `code=${A.g.code}`);
  const B = await connect(url, { t: 'join', name: 'Bob', code: A.g.code });
  expect('join', B.g.status === 'live' && B.g.code === A.g.code && B.g.me === 1, `me=${B.g.me}`);
  const room = server.rooms.get(A.g.code)!;
  await run([A, B], 0.5);
  expect('roster', A.g.players[1]?.name === 'Bob' && B.g.players[0]?.name === 'Alice', 'both see each other');

  // ---------- instant local movement (before any server ack can arrive) ----------
  // start on clear floor with an open lane toward +z (no pits, gaps or hazards to fall into)
  const sa = room.sim.players[0];
  { const c = cellCenter(room.world.grid!, openCell(room.world, 7)); sa.phys = createPlayer(c.x, 0.5, c.z); sa.phys.yaw = Math.PI; }
  await run([A, B], 0.5);
  const a0 = { ...A.g.players[0].phys };
  const s0 = { x: sa.phys.x, z: sa.phys.z };
  A.inp = { forward: 1, strafe: 0, yaw: a0.yaw, jump: false };
  await run([A, B], 0.1); // < 1 RTT (~130 ms)
  const localMoved = Math.hypot(A.g.players[0].phys.x - a0.x, A.g.players[0].phys.z - a0.z);
  const serverMoved = Math.hypot(sa.phys.x - s0.x, sa.phys.z - s0.z);
  expect('prediction-instant', localMoved > 0.3 && serverMoved < localMoved, `local=${localMoved.toFixed(2)}m server=${serverMoved.toFixed(2)}m after 100ms`);

  // ---------- move, stop, check convergence ----------
  await run([A, B], 1.0);
  A.inp = { forward: 0, strafe: 0, yaw: a0.yaw, jump: false };
  let maxErr = 0;
  await run([A, B], 1.5, () => { maxErr = Math.max(maxErr, A.g.lastError); });
  const ap = A.g.players[0].phys;
  const predErr = Math.hypot(ap.x - sa.phys.x, ap.z - sa.phys.z);
  if (predErr >= 0.05) console.log('  reconcile detail', JSON.stringify({ c: [ap.x, ap.z, ap.vx, ap.vz, ap.grounded], s: [sa.phys.x, sa.phys.z, sa.phys.vx, sa.phys.vz, sa.phys.grounded], b: [B.g.players[1].phys.x, B.g.players[1].phys.z], sb: [server.rooms.get(A.g.code)!.sim.players[1].phys.x, server.rooms.get(A.g.code)!.sim.players[1].phys.z] }));
  // fans can keep a sphere drifting; the client legitimately runs ~RTT/2 ahead of the server
  const drift = Math.hypot(sa.phys.vx, sa.phys.vz) * A.g.rtt;
  expect('reconcile', predErr < 0.05 + drift, `predicted vs server ${predErr.toFixed(3)}m, worst correction while moving ${maxErr.toFixed(3)}m, measured rtt ${(A.g.rtt * 1000).toFixed(0)}ms on ${ONE_WAY_MS * 2}ms link`);
  const out = { x: 0, y: 0, z: 0, yaw: 0 };
  B.g.pos(0, out);
  const remoteErr = Math.hypot(out.x - sa.phys.x, out.z - sa.phys.z);
  expect('remote-interp', remoteErr < 0.1 + drift * 3 && serverMoved < Math.hypot(sa.phys.x - s0.x, sa.phys.z - s0.z), `B sees A within ${remoteErr.toFixed(3)}m, A moved ${Math.hypot(sa.phys.x - s0.x, sa.phys.z - s0.z).toFixed(1)}m`);

  // ---------- combat: place B 1.7 m behind A (A faces -Z) ----------
  const g = room.world.grid!;
  // A's own thrust shoves it toward -Z: start at the far (+Z) end of a clear lane so it has room to slide
  let cell = openCell(room.world, 5);
  const clear = (c: number) => [c - 1, c, c + 1].every((k) => g.type[k] === C.Floor && g.haz[k] === 0);
  for (let k = 0; k < 4 && clear(cell + g.n) && clear(cell + 2 * g.n); k++) cell += g.n;
  const ca = cellCenter(g, cell), cb = { x: ca.x, z: ca.z + 1.7 }; // B right behind A's butt
  const sb = room.sim.players[1];
  sa.phys = createPlayer(ca.x, 0.5, ca.z); sb.phys = createPlayer(cb.x, 0.5, cb.z);
  for (const p of [sa, sb]) { p.alive = true; p.hp = 100; p.protT = 0; p.respawnT = 0; p.slipKind = 0; p.stunT = 0; } // whatever earlier steps did to them
  sa.bar = 100;
  A.inp = { forward: 0, strafe: 0, yaw: 0, jump: false };
  B.inp = { forward: 0, strafe: 0, yaw: Math.PI, jump: false };
  await run([A, B], 0.6); // reconcile snaps to new spots
  const before = A.g.puffs.filter((p) => p.owner === 0).length;
  A.inp = { ...A.inp, fart: true };
  await run([A, B], 0.05);
  const ownPuffs = A.g.puffs.filter((p) => p.owner === 0).length - before;
  expect('own-gas-instant', ownPuffs >= 1, `${ownPuffs} own puff(s) rendered within 50 ms of click`);
  await run([A, B], 1.2);
  A.inp = { ...A.inp, fart: false };
  await run([A, B], 0.4);
  const bHp = B.g.players[1].hp;
  const bSawPuffs = B.g.puffs.filter((p) => p.owner === 0).length;
  expect('gas-damage-net', bHp < 100 && Math.abs(bHp - sb.hp) < 3, `B client hp=${bHp.toFixed(1)} server=${sb.hp.toFixed(1)}, B sees ${bSawPuffs} of A's puffs`);
  await run([A, B], 0.8);
  const fieldB = Array.from(B.g.field?.d ?? []).reduce((x, y) => x + y, 0), fieldS = Array.from(room.sim.field!.d).reduce((x, y) => x + y, 0);
  expect('gas-field-sync', fieldS > 0.5 && Math.abs(fieldB - fieldS) / fieldS < 0.35, `client field ${fieldB.toFixed(2)} vs server ${fieldS.toFixed(2)}`);
  expect('no-self-dmg-net', A.g.players[0].hp === 100, `A hp=${A.g.players[0].hp}`);

  // ---------- mega knockback reaches the victim's prediction ----------
  // fart thrust carried A forward; put them back 2.5 m apart
  sa.phys = createPlayer(ca.x, 0.5, ca.z); sb.phys = createPlayer(cb.x, 0.5, cb.z);
  sa.bar = 100; sb.hp = 100;
  await run([A, B], 0.3);
  const bBefore = { x: sb.phys.x, z: sb.phys.z };
  A.inp = { ...A.inp, mega: true };
  await run([A, B], 2.0);
  const pushed = Math.hypot(sb.phys.x - bBefore.x, sb.phys.z - bBefore.z);
  const bp = B.g.players[1].phys;
  const bErr = Math.hypot(bp.x - sb.phys.x, bp.z - sb.phys.z);
  const megaHeard = B.events.some((e) => e.type === 'mega' && e.id === 0);
  expect('mega-net', pushed > 1.5 && bErr < 0.1 && megaHeard, `B knocked ${pushed.toFixed(1)}m, B prediction off by ${bErr.toFixed(3)}m, B got mega event`);

  // ---------- turd: own turd appears instantly, server copy replaces it ----------
  sa.turdCd = 0;
  A.inp = { ...A.inp, turd: true };
  await run([A, B], 0.04);
  const instant = A.g.turds.filter((t) => t.owner === 0).length;
  A.inp = { ...A.inp, turd: false };
  await run([A, B], 1.2);
  const mineNow = A.g.turds.filter((t) => t.owner === 0).length;
  const bSees = B.g.turds.filter((t) => t.owner === 0).length;
  expect('turd-net', instant === 1 && mineNow === 1 && bSees === 1 && room.sim.turds.length === 1, `instant=${instant}, after 1.2s A sees ${mineNow}, B sees ${bSees}, server ${room.sim.turds.length}`);

  // ---------- leave ----------
  B.g.leave();
  await until([A], () => room.sim.players[1].gone && A.g.players[1].gone, 2);
  expect('leave', room.sim.players[1].gone && A.g.players[1].gone, 'slot freed, A notified');

  // ---------- quick play matchmaking ----------
  const Q1 = await connect(url, { t: 'quick', name: 'Q1' });
  const Q2 = await connect(url, { t: 'quick', name: 'Q2' });
  const qroom = server.rooms.get(Q1.g.code)!;
  expect('quick-play', Q1.g.code === Q2.g.code && qroom.isPublic && qroom.humans() === 2, `both in public room ${Q1.g.code}, ${qroom.sim.players.filter((p) => !p.gone).length} players incl. bots`);

  // ---------- bots yield in a full room ----------
  const H = await connect(url, { t: 'create', name: 'Host', bots: 9 });
  const full = server.rooms.get(H.g.code)!;
  const lobbySeats = full.sim.players.filter((p) => !p.gone).length;
  H.g.send({ t: 'start' });
  await until([H], () => H.g.match.phase === 'countdown', 2);
  expect('bots-wait-for-start', lobbySeats === 1 && full.sim.players.filter((p) => !p.gone).length === 10, `${lobbySeats} seated in the lobby, ${full.sim.players.filter((p) => !p.gone).length} once started`);
  // every bot seat has round wins and gas on the floor: the human who takes one must inherit neither
  for (const p of full.sim.players) if (p.isBot && !p.gone) {
    full.match.roundWins[p.id] = 2;
    const f = full.sim.field!; let i = f.solid.findIndex((s, k) => !s && f.d[k] === 0); f.d[i] = 1; f.owner[i] = p.id;
  }
  const J = await connect(url, { t: 'join', name: 'Late', code: H.g.code });
  expect('seat-reuse-clean', full.sim.players[J.g.me].isBot === false && full.match.roundWins[J.g.me] === 0 && !full.sim.field!.owner.includes(J.g.me),
    `seat ${J.g.me} taken from a bot: round wins ${full.match.roundWins[J.g.me]}, no gas owned`);
  const live = full.sim.players.filter((p) => !p.gone);
  expect('bots-yield', J.g.status === 'live' && live.length === 10 && full.humans() === 2, `10 seats, 2 humans, ${live.filter((p) => p.isBot).length} bots`);

  // ---------- errors ----------
  const X = await connect(url, { t: 'join', name: 'X', code: 'ZZZZZ' });
  expect('bad-code', X.g.status === 'error' && /no room/.test(X.g.statusText), X.g.statusText);

  for (const c of [A, Q1, Q2, H, J]) c.g.dispose();

  // ================= Phase 5: lobby, match flow, chat, reconnect, host =================
  const L1 = await connect(url, { t: 'create', name: 'Host', bots: 2 });
  const L2 = await connect(url, { t: 'join', name: 'Guest', code: L1.g.code });
  const lroom = server.rooms.get(L1.g.code)!;
  const LS = [L1, L2];
  await run(LS, 0.4);
  expect('lobby-warmup', L1.g.match.phase === 'warmup' && L1.g.room.host === L1.g.me && L2.g.room.host === L1.g.me && !L1.g.room.isPublic, `host=${L1.g.room.host}`);

  { // lobby fart: for show. The room sees it; the farter doesn't move, makes no gas and spends no bar
    const hostP = lroom.sim.players[L1.g.me];
    const x0 = hostP.phys.x, z0 = hostP.phys.z, bar0 = hostP.bar, puffs0 = lroom.sim.puffs.length;
    L1.inp = { forward: 0, strafe: 0, yaw: hostP.phys.yaw, jump: false, lobby: true };
    const seen = await until(LS, () => L2.g.players[L1.g.me].farting, 2);
    await run(LS, 0.5);
    const moved = Math.hypot(hostP.phys.x - x0, hostP.phys.z - z0);
    L1.inp = { forward: 0, strafe: 0, yaw: hostP.phys.yaw, jump: false };
    const stopped = await until(LS, () => !L2.g.players[L1.g.me].farting, 2);
    expect('lobby-fart', seen && stopped && moved < 0.05 && hostP.bar >= bar0 && lroom.sim.puffs.length === puffs0, `seen=${seen} stopped=${stopped} moved=${moved.toFixed(2)} m, puffs +${lroom.sim.puffs.length - puffs0}`);
  }
  L2.g.send({ t: 'config', config: { mode: 'lss' } });
  L1.g.send({ t: 'config', config: { mode: 'tdm', killLimit: 3, bots: 4 } });
  await until(LS, () => L2.g.room.config.mode === 'tdm', 2);
  L2.g.send({ t: 'ready', v: true }); // after the host's change (config changes clear ready)
  await until(LS, () => L2.g.room.ready.includes(L2.g.me), 2);
  const liveL = lroom.sim.players.filter((p) => !p.gone);
  expect('lobby-config', L2.g.room.config.mode === 'tdm' && L2.g.room.config.killLimit === 3 && L2.g.room.ready.includes(L2.g.me) && liveL.length === 2,
    `guest sees ${L2.g.room.config.mode}/${L2.g.room.config.killLimit}, guest ready=${L2.g.room.ready.includes(L2.g.me)}, ${liveL.length} seated (non-host config ignored)`);

  L1.g.send({ t: 'start' });
  await until(LS, () => L2.g.match.phase === 'countdown', 2);
  const teams = lroom.sim.players.filter((p) => !p.gone).map((p) => p.team);
  expect('start-countdown', L2.g.match.phase === 'countdown' && teams.filter((t) => t === 0).length === 3 && teams.filter((t) => t === 1).length === 3 && L1.g.players[L2.g.me].team >= 0,
    `phase ${L2.g.match.phase}, teams ${teams.join('')}, client sees teams`);
  const ok = await until(LS, () => L2.g.match.phase === 'playing', 5);
  expect('countdown-playing', ok, L2.g.match.phase);

  // force a team win on the server
  lroom.match.teamScore[0] = 3;
  await until(LS, () => L1.g.results !== null && L2.g.results !== null && L2.g.match.phase === 'results', 3); // (results and the phase arrive in separate packets)
  expect('results-sent', L2.g.match.phase === 'results' && L2.g.results?.winner.kind === 'team' && L2.g.results.headline === 'RED TEAM WINS', L2.g.results?.headline ?? '-');

  const oldSeed = L2.g.seed;
  L2.g.send({ t: 'rematch' }); // not host: ignored
  await run(LS, 0.3);
  const ignored = L2.g.match.phase === 'results';
  L1.g.send({ t: 'rematch' });
  await until(LS, () => L2.g.match.phase === 'countdown', 3);
  expect('rematch', ignored && L2.g.seed !== oldSeed && L2.g.results === null, `non-host ignored, new arena ${oldSeed} -> ${L2.g.seed}`);

  await until(LS, () => lroom.match.phase === 'playing', 5); // match start resets scores
  lroom.match.teamScore[1] = 3;
  await until(LS, () => L1.g.match.phase === 'results', 6);
  L1.g.send({ t: 'lobby' });
  await until(LS, () => L2.g.match.phase === 'warmup' && L2.g.players.every((p) => p.team === -1), 3);
  expect('back-to-lobby', L2.g.match.phase === 'warmup' && L2.g.players.every((p) => p.team === -1),
    `phase ${L2.g.match.phase}, teams ${L2.g.players.map((p) => p.team).join(',')}, server ${lroom.match.phase} ${lroom.sim.players.map((p) => p.team).join(',')}`);

  // chat + rate limit
  for (let i = 0; i < 4; i++) L2.g.send({ t: 'chat', text: `pull my finger ${i}` });
  await run(LS, 0.5);
  const got = L1.g.chat.filter((c) => c.id === L2.g.me).length;
  const warned = L2.g.chat.some((c) => c.id === -1 && /slow down/.test(c.text));
  expect('chat-rate-limit', got === 3 && warned && L1.g.chat[0].name === 'Guest', `${got}/4 delivered, sender warned`);

  // reconnect keeps the slot and score
  const slotB = L2.g.me;
  lroom.sim.players[slotB].kills = 7;
  L2.g.dropConnection();
  await run(LS, 0.4);
  const sawDc = L1.g.dc[slotB] === true || L2.g.status === 'live';
  const back = await until(LS, () => L2.g.status === 'live' && L2.g.ready, 5);
  await run(LS, 0.3);
  expect('reconnect', sawDc && back && L2.g.me === slotB && L2.g.players[slotB].kills === 7 && !lroom.sim.players[slotB].gone,
    `same slot ${L2.g.me}, kills kept ${L2.g.players[slotB].kills}`);

  // host leaves -> guest promoted
  L1.g.leave();
  await run([L2], 0.4);
  expect('host-promotion', L2.g.room.host === L2.g.me, `new host slot ${L2.g.room.host}`);
  L2.g.dispose();
  await server.close();

  // ---------- AFK kick + reconnect grace expiry (short timers) ----------
  const s2 = await startServer({ port: 0, afkKick: 1.5, reconnectGrace: 1 });
  const url2 = `ws://127.0.0.1:${s2.port}/ws`;
  const P = await connect(url2, { t: 'quick', name: 'Napper' });
  const D = await connect(url2, { t: 'join', name: 'Dropper', code: P.g.code });
  const r2 = s2.rooms.get(P.g.code)!;
  const dSlot = D.g.me;
  (D.g as unknown as { left: boolean }).left = true; // no auto-reconnect: a hard drop
  D.g.dropConnection();
  await run([P], 0.3);
  const heldDuringGrace = !r2.sim.players[dSlot].gone;
  await until([P], () => r2.sim.players[dSlot].gone, 4);
  expect('grace-expiry', heldDuringGrace && r2.sim.players[dSlot].gone, 'sphere held during grace, then removed');
  await until([P], () => r2.match.phase === 'playing', 6);
  await until([P], () => P.g.status === 'closed', 5);
  expect('afk-kick', P.g.status === 'closed' && /AFK/.test(P.g.statusText), P.g.statusText);
  await s2.close();

  // ---------- tab hidden (no input packets): the server stops you instead of repeating held keys ----------
  const s3 = await startServer({ port: 0 });
  const url3 = `ws://127.0.0.1:${s3.port}/ws`;
  const Hd = await connect(url3, { t: 'create', name: 'Hider', bots: 0 });
  const r3 = s3.rooms.get(Hd.g.code)!;
  await run([Hd], 0.4);
  // start on open floor with 5 m of clear run ahead (+z), so walls, pits and slick can't interfere
  r3.world.grid!.haz.fill(0); // no fans, pads or slick: only the missing input may move (or stop) the sphere
  { const c = cellCenter(r3.world.grid!, openCell(r3.world)); r3.sim.players[0].phys = createPlayer(c.x, 0.5, c.z); }
  await run([Hd], 0.4);
  Hd.inp = { forward: 1, strafe: 0, yaw: Math.PI, jump: false };
  await run([Hd], 0.6);
  const hp = r3.sim.players[0].phys;
  const movingSpeed = Math.hypot(hp.vx, hp.vz);
  await sleep(900); // no update() calls: like a background tab
  const stoppedSpeed = Math.hypot(hp.vx, hp.vz);
  expect('idle-when-hidden', movingSpeed > 2 && stoppedSpeed < 1, `${movingSpeed.toFixed(1)} m/s while held, ${stoppedSpeed.toFixed(2)} m/s after packets stopped`);

  // ---------- low gravity: host toggles it, server + client agree ----------
  Hd.g.send({ t: 'config', config: { lowGravity: true } });
  await run([Hd], 0.4);
  expect('low-gravity-config', r3.sim.gscale === 0.4 && Hd.g.gscale === 0.4 && Hd.g.room.config.lowGravity, `server ${r3.sim.gscale}, client ${Hd.g.gscale}`);
  Hd.g.dispose();

  // ---------- room creation is rate limited per address ----------
  const made: Bot[] = [];
  for (let i = 0; i < 6; i++) made.push(await connect(url3, { t: 'create', name: `Spam${i}`, bots: 0 }));
  const refused = made[made.length - 1];
  expect('room-create-limit', refused.g.status === 'error' && /too many rooms/.test(refused.g.statusText), `${made.filter((m) => m.g.status === 'live').length} created, then: ${refused.g.statusText}`);
  for (const m of made) m.g.dispose();
  await s3.close();

  // ---------- hardening: gzip page, foreign origins refused, floods dropped, ping ----------
  {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const html = path.join(os.tmpdir(), `faa-test-${process.pid}.html`);
    fs.writeFileSync(html, '<!doctype html>' + 'fart '.repeat(20000) + '<script>var game = 1;</script>');
    const s5 = await startServer({ port: 0, htmlPath: html });
    const base = `http://127.0.0.1:${s5.port}`;
    const res = await fetch(base + '/', { headers: { 'accept-encoding': 'gzip' } });
    const body = await res.text();
    const etag = res.headers.get('etag') ?? '';
    const again = await fetch(base + '/', { headers: { 'if-none-match': etag } });
    expect('page-compressed', res.headers.get('content-encoding') === 'gzip' && body.length > 100000 && again.status === 304, `gzip + etag, revisit = ${again.status}`);
    {
      const crypto = await import('node:crypto');
      const want = `'sha256-${crypto.createHash('sha256').update('var game = 1;').digest('base64')}'`;
      const csp = res.headers.get('content-security-policy') ?? '';
      const health = await fetch(base + '/health');
      const odd = pageHeaders([], 'evil.example; script-src *')['content-security-policy'];
      expect('page-policy', csp.includes(`script-src ${want};`) && !/script-src[^;]*unsafe/.test(csp) && csp.includes(`ws://127.0.0.1:${s5.port}`) && csp.includes("frame-ancestors 'self'")
        && res.headers.get('x-content-type-options') === 'nosniff' && health.headers.get('x-content-type-options') === 'nosniff' && again.headers.get('content-security-policy') === csp && !odd.includes('evil') && odd.includes("script-src 'none'"),
        `only the page's own script may run (${want.slice(1, 18)}...), socket only to this host, nosniff everywhere, a forged Host adds nothing`);
    }
    const tryOpen = (headers: Record<string, string>) => new Promise<boolean>((done) => {
      const w = new WebSocket(`ws://127.0.0.1:${s5.port}/ws`, { headers });
      w.on('open', () => { w.close(); done(true); });
      w.on('error', () => done(false));
    });
    const foreign = await tryOpen({ origin: 'https://evil.example' });
    const own = await tryOpen({ origin: `http://127.0.0.1:${s5.port}` });
    expect('origin-check', !foreign && own, `foreign site ${foreign ? 'accepted' : 'refused'}, own page ${own ? 'accepted' : 'refused'}`);
    const flood = new WebSocket(`ws://127.0.0.1:${s5.port}/ws`);
    const dropped = await new Promise<boolean>((done) => {
      flood.on('open', () => { for (let i = 0; i < 400; i++) flood.send('{"t":"ping","n":1}'); });
      flood.on('close', () => done(true));
      flood.on('error', () => {});
      setTimeout(() => done(false), 2000);
    });
    expect('flood-dropped', dropped, 'socket closed after 400 messages in a burst');
    const P = await connect(`ws://127.0.0.1:${s5.port}/ws`, { t: 'create', name: 'Pinger', bots: 0 });
    await run([P], 2.5);
    expect('ping', P.g.rtt > 0.1 && P.g.rtt < 0.2, `${(P.g.rtt * 1000).toFixed(0)} ms on a ${ONE_WAY_MS * 2} ms link`);
    P.g.dispose();
    await s5.close();
    fs.unlinkSync(html);
  }

  // ---------- hostile clients: malformed messages, a crashing room, a full server, code guessing ----------
  {
    const s6 = await startServer({ port: 0 });
    const url6 = `ws://127.0.0.1:${s6.port}/ws`;
    const raw = () => new Promise<WebSocket>((done, fail) => { const w = new WebSocket(url6); w.on('open', () => done(w)); w.on('error', fail); });
    const reply = (w: WebSocket, msg: string, ms = 400) => new Promise<Record<string, unknown> | null>((done) => {
      const on = (d: WebSocket.RawData, bin: boolean) => { if (bin) return; w.off('message', on); done(JSON.parse(String(d))); };
      w.on('message', on); w.send(msg); setTimeout(() => { w.off('message', on); done(null); }, ms);
    });
    // values that throw when coerced with String() / Number(): each of these used to end the server process
    const T = '{"toString":1,"valueOf":1}';
    const lobbyless = [`{"t":"ping","n":${T}}`, `{"t":"join","name":"x","code":${T}}`, `{"t":"join","name":${T},"code":"ABCDE"}`, `{"t":"create","name":${T},"bots":${T}}`,
      `{"t":"quick","name":${T},"face":${T}}`, `{"t":"rejoin","code":${T},"token":${T}}`, `{"t":${T}}`, '[1,2]', 'null', '"in"', '{', `{"t":"create","name":"x","face":{"color":${T},"eyes":${T}},"bots":0}`];
    const inRoom = [`{"t":"in","s":${T},"f":${T},"st":${T},"y":${T},"b":${T},"p":${T},"tg":${T}}`, `{"t":"in","s":1,"f":0,"st":0,"y":0,"b":${T},"p":${T},"tg":${T}}`, `{"t":"chat","text":${T}}`,
      `{"t":"config","config":{"mode":${T},"killLimit":${T},"timeLimit":${T},"rounds":${T},"bots":${T},"difficulty":${T},"maxPlayers":${T},"arena":${T}}}`, `{"t":"config","config":${T}}`, `{"t":"ready","v":${T}}`];
    let sent = 0;
    for (const m of lobbyless) { const w = await raw(); w.send(m); sent++; await sleep(30); w.terminate(); }
    const host = await raw();
    const welcome = await reply(host, '{"t":"create","name":"Host","bots":2}');
    for (const m of inRoom) { host.send(m); sent++; await sleep(30); }
    const pong = await reply(host, '{"t":"ping","n":77}');
    const probe = await connect(url6, { t: 'join', name: 'Probe', code: String(welcome?.code) });
    expect('malformed-messages', welcome?.t === 'welcome' && pong?.t === 'pong' && pong.n === 77 && probe.g.status === 'live',
      `${sent} hostile messages sent; server still answers, the room still takes players`);
    probe.g.dispose(); host.terminate();
    await s6.close();
  }
  {
    const s6 = await startServer({ port: 0 }); // (fresh server: room creation is rate-limited per address)
    const url6 = `ws://127.0.0.1:${s6.port}/ws`;
    const raw = () => new Promise<WebSocket>((done, fail) => { const w = new WebSocket(url6); w.on('open', () => done(w)); w.on('error', fail); });
    const reply = (w: WebSocket, msg: string, ms = 400) => new Promise<Record<string, unknown> | null>((done) => {
      const on = (d: WebSocket.RawData, bin: boolean) => { if (bin) return; w.off('message', on); done(JSON.parse(String(d))); };
      w.on('message', on); w.send(msg); setTimeout(() => { w.off('message', on); done(null); }, ms);
    });

    // one room throws mid-step: that room closes with a message, every other room plays on
    const X = await connect(url6, { t: 'create', name: 'Unlucky', bots: 0 });
    const Y = await connect(url6, { t: 'create', name: 'Lucky', bots: 0 });
    await run([X, Y], 0.3);
    const ry = s6.rooms.get(Y.g.code)!, tickY = ry.tick;
    const quiet = console.error; console.error = () => {}; // (the server logs the crash: expected here)
    s6.rooms.get(X.g.code)!.step = () => { throw new Error('test: sim bug'); };
    await until([X, Y], () => X.g.status === 'closed', 3);
    await run([Y], 0.4);
    console.error = quiet;
    expect('room-crash-isolated', X.g.status === 'closed' && /server error/.test(X.g.statusText) && !s6.rooms.has(X.g.code) && Y.g.status === 'live' && ry.tick > tickY + 5,
      `crashed room closed ("${X.g.statusText.slice(0, 34)}…"), the other room ran ${ry.tick - tickY} more ticks`);

    // server full: no new rooms past the cap (existing rooms can still be joined)
    const net = TUNING.net as { maxRooms: number };
    const cap = net.maxRooms;
    net.maxRooms = s6.rooms.size;
    const Z = await connect(url6, { t: 'create', name: 'Late', bots: 0 });
    const Q = await connect(url6, { t: 'quick', name: 'Late2' });
    const J = await connect(url6, { t: 'join', name: 'Friend', code: Y.g.code });
    net.maxRooms = cap;
    expect('room-cap', Z.g.status === 'error' && /full/.test(Z.g.statusText) && Q.g.status === 'error' && J.g.status === 'live', `create: "${Z.g.statusText}"; joining an existing room still works`);
    for (const c of [Y, Z, Q, J]) c.g.dispose();

    // guessing room codes: a few wrong codes are typos, more than that locks joining for a minute
    const G = await connect(url6, { t: 'create', name: 'Target', bots: 0 });
    const g = await raw();
    const answers: string[] = [];
    for (let i = 0; i < TUNING.net.joinMissBurst + 2; i++) answers.push(String((await reply(g, '{"t":"join","name":"g","code":"QQQQQ"}'))?.msg));
    const right = await reply(g, JSON.stringify({ t: 'join', name: 'g', code: G.g.code }));
    expect('code-guessing-throttled', answers[0] === 'no room with that code' && /too many wrong/.test(answers[answers.length - 1]) && right?.t === 'err' && /too many wrong/.test(String(right.msg)),
      `${answers.filter((a) => a === 'no room with that code').length} misses answered, then: "${answers[answers.length - 1]}" (even for the right code)`);
    g.terminate(); G.g.dispose();
    await s6.close();
  }

  // ---------- late inputs: a stalled connection's inputs are made up, not guessed at and thrown away ----------
  {
    const s7 = await startServer({ port: 0 });
    const w = new WebSocket(`ws://127.0.0.1:${s7.port}/ws`);
    await new Promise((done) => w.on('open', done));
    const code = await new Promise<string>((done) => { w.on('message', (d, bin) => { if (!bin) { const m = JSON.parse(String(d)); if (m.t === 'welcome') done(m.code); } }); w.send('{"t":"create","name":"Raw","bots":0}'); });
    const room = s7.rooms.get(code)!, p = room.sim.players[0], slot = room.slots[0];
    await sleep(300); // spawned
    const c = cellCenter(room.world.grid!, openCell(room.world, 8));
    p.phys.x = c.x; p.phys.z = c.z; p.phys.vx = p.phys.vz = 0;
    let seq = 0;
    const input = () => w.send(JSON.stringify(packInput(++seq, { forward: 1, strafe: 0, yaw: Math.PI, jump: false })));
    // one input per tick by the clock (timers alone run slow)
    const steady = async (n: number) => { const t0 = Date.now(); for (let k = 0; k < n; ) { while (k < n && Date.now() - t0 >= k * 1000 / TUNING.tickRate) { input(); k++; } await sleep(4); } };
    await steady(22);
    const z0 = p.phys.z, seq0 = slot.ack, st = room.inputStats;
    Object.assign(st, { held: 0, madeUp: 0, guessed: 0, dropped: 0 });
    const tStall = Date.now();
    await sleep(230);                         // the link stalls for about 7 ticks...
    const zStall = p.phys.z;
    for (let k = Math.round((Date.now() - tStall) * TUNING.tickRate / 1000); k > 0; k--) input(); // ...and everything it held up lands at once
    await steady(10);
    for (let k = 0; k < 20 && slot.ack !== seq; k++) await sleep(20);
    const ran = slot.ack - seq0, moved = Math.abs(p.phys.z - z0), perTick = moved / ran;
    expect('late-inputs-made-up', st.held >= 5 && st.madeUp >= st.held - 2 && st.guessed === 0 && st.dropped <= 1 && slot.ack === seq && Math.abs(zStall - z0) < 1.8 && Math.abs(perTick - Math.hypot(p.phys.vx, p.phys.vz) / TUNING.tickRate) < 0.05,
      `held ${st.held} ticks, made up ${st.madeUp}, guessed ${st.guessed}, dropped ${st.dropped}; every input ran once (${ran} inputs, ${perTick.toFixed(3)} m each)`);
    // time can't be banked: a stall whose inputs never come gives nothing to spend later
    Object.assign(st, { held: 0, madeUp: 0, guessed: 0, dropped: 0 });
    await sleep(240);
    await steady(TUNING.net.catchUpWindow + 10);
    const before = st.madeUp;
    for (let k = 0; k < 8; k++) input();
    await steady(6);
    expect('no-time-banking', st.held >= 5 && st.madeUp - before === 0 && st.dropped >= 4, `held ${st.held} ticks, ${TUNING.net.catchUpWindow + 10} ticks later a burst of 8 extra inputs: ${st.madeUp - before} made up, ${st.dropped} dropped`);
    // past the cap the server guesses on (the sphere doesn't hang in the air for ever)
    Object.assign(st, { held: 0, madeUp: 0, guessed: 0, dropped: 0 });
    await sleep(700);
    expect('long-stall-guessed', st.held === TUNING.net.catchUp && st.guessed >= 5, `held ${st.held} ticks (the cap), then guessed ${st.guessed}`);
    w.terminate();
    await s7.close();
  }

  // ---------- bandwidth: full public room (1 human + 9 bots) ----------
  const s4 = await startServer({ port: 0 });
  const W = await connect(`ws://127.0.0.1:${s4.port}/ws`, { t: 'quick', name: 'Watcher' });
  await until([W], () => s4.rooms.get(W.g.code)!.match.phase === 'playing', 8);
  await run([W], 2);
  // (per second of real time: on a slow machine "run 4 s" takes longer than 4 s, and the server keeps sending)
  rxBytes = 0;
  let t0 = Date.now();
  await run([W], 4);
  const kbps = rxBytes / ((Date.now() - t0) / 1000) / 1024;
  expect('bandwidth', kbps < 15, `${kbps.toFixed(1)} KB/s downstream in a 10-sphere fight`);
  // worst case: gas over a third of the floor (topped up as it decays) and 40 turds lying about
  {
    const room = s4.rooms.get(W.g.code)!, f = room.sim.field!;
    for (let k = 0; k < 40; k++) {
      const c = fieldCenter(f, f.solid.findIndex((sd, i) => !sd && i > k * 37));
      room.sim.turds.push({ id: room.sim.nextTurdId++, owner: 1 + (k % 9), x: c.x, y: 0.2, z: c.z, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1, life: 80 - k * 0.37 });
    }
    const gasUp = () => { for (let i = 0; i < f.n * f.n; i += 3) if (!f.solid[i]) { f.d[i] = Math.max(f.d[i], 1.2); if (f.owner[i] < 0) f.owner[i] = i % 10; } };
    gasUp();
    await run([W], 1);
    rxBytes = 0;
    t0 = Date.now();
    // ...and turds flying the whole time: two dropped every half second (each one appears, bounces, lands)
    const drop = (k: number) => { const c = fieldCenter(f, f.solid.findIndex((sd, i) => !sd && i > 500 + k * 53)); room.sim.turds.push({ id: room.sim.nextTurdId++, owner: 1 + (k % 9), x: c.x, y: 2.5, z: c.z, vx: 1, vy: 3, vz: 1, landed: false, bounced: false, kind: 1, life: 80 }); };
    for (let k = 0; k < 8; k++) { gasUp(); drop(2 * k); drop(2 * k + 1); await run([W], 0.5); }
    const heavy = rxBytes / ((Date.now() - t0) / 1000) / 1024;
    const gi = f.d.findIndex((v) => v > 0.5), shown = W.g.field!.d[gi];
    expect('bandwidth-worst-case', heavy < HEAVY_BUDGET && room.sim.turds.length >= 30 && W.g.turds.length >= 30 && Math.abs(shown - f.d[gi]) < 0.35,
      `${heavy.toFixed(1)} KB/s with gas on a third of the floor and ${room.sim.turds.length} turds, 16 more dropped meanwhile (client shows ${W.g.turds.length} turds, gas ${shown.toFixed(2)} vs server ${f.d[gi].toFixed(2)})`);
    // the turd list goes out as changes: after all that coming and going the client holds exactly the server's list
    // (bots keep dropping turds, and a snapshot takes a moment to cross the link, so the two can differ by the one
    // in flight at any instant: a list that had really drifted would never match, however often we look)
    const wire = (W.g as unknown as { turdWire: Map<number, number[]> }).turdWire;
    const inStep = () => {
      const mine = [...wire.keys()].sort((a, b) => a - b).join(','), theirs = room.sim.turds.map((t) => t.id).sort((a, b) => a - b).join(',');
      return mine === theirs && room.sim.turds.every((t) => ((wire.get(t.id)?.[8] ?? -1) & 1) === (t.landed ? 1 : 0));
    };
    await run([W], 1.5);
    let looks = 1, hits = inStep() ? 1 : 0;
    for (; looks < 40; looks++) { await run([W], 0.1); if (inStep()) hits++; }
    expect('turd-list-in-step', hits >= looks / 2 && wire.size >= 30, `client and server turd lists matched on ${hits} of ${looks} looks over 4 s (${wire.size} turds; a miss is one still crossing the link)`);
  }
  // a hidden tab: snapshots keep coming, no frames run. What waits for the next frame stays bounded.
  {
    const g = W.g as unknown as { puffQueue: unknown[]; netEvents: unknown[] };
    const room = s4.rooms.get(W.g.code)!;
    for (let k = 0; k < 40; k++) { for (const p of room.sim.players) if (p.alive) for (let j = 0; j < 4; j++) room.sim.puffs.push({ ...room.sim.puffs[0] ?? { x: p.phys.x, y: 0.5, z: p.phys.z, vx: 0, vy: 0, vz: 0, age: 0, life: 2, r0: 0.5, r1: 1, amount: 0.1, contactDmg: 0, mul: 1 }, id: room.sim.nextPuffId++, owner: p.id === W.g.me ? (p.id + 1) % 10 : p.id } as never); await sleep(50); }
    expect('hidden-tab-bounded', g.puffQueue.length <= 600 && g.netEvents.length <= 600 && g.puffQueue.length > 300, `2 s without a frame, ~1500 puffs sent: ${g.puffQueue.length} puffs and ${g.netEvents.length} events waiting`);
  }
  W.g.dispose();
  await s4.close();

  console.log('ALL NET PASS');
}

main().catch((e) => { console.error(e); process.exit(1); });
