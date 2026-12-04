// Headless tests: physics, combat, mapgen, pickups, pits, bots.
import { sandboxWorld, C, H, CELL, SAND_H, DECK_H, ARENAS, sandHeight, cellCenter, isWalkable, navNode, nodeCenter, type World } from './packages/shared/src/world';
import { deposit, stepField, sampleField, clearField, fieldCenter, fieldIndex, packField, packFieldSync, createFieldSent, unpackField, unpackFieldDelta } from './packages/shared/src/gasfield';
import { createPlayer, stepPlayer, type PlayerInput } from './packages/shared/src/physics';
import { createSim, addPlayer, clearOwned, initPickups, simStep, type SimEvent, type SimPlayer, type Sim } from './packages/shared/src/sim';
import { applyDamage } from './packages/shared/src/sim/combat';
import { applyPickup } from './packages/shared/src/sim/setup';
import { generateWorld, validateGrid } from './packages/shared/src/mapgen';
import { createBrain, botInput, findPath } from './packages/shared/src/bots';
import { MatchController, defaultConfig, type MatchConfig } from './packages/shared/src/match';
import { cleanName, cleanChat, cleanCode, unpackInput, unpackPlayer, wireNum, wireStr } from './packages/shared/src/protocol';
import { sanitizeConfig } from './packages/shared/src/match';
import { sanitizeFace, DEFAULT_FACE } from './packages/shared/src/face';
import { SPECIAL_MATCH } from './packages/shared/src/sim';
import { ignite } from './packages/shared/src/sim/attacks';
import { mulberry32, shuffle } from './packages/shared/src/rng';
import * as fs from 'node:fs';
import * as THREE from 'three';
import { PadReader, PAD, pickNext, stick } from './packages/client/src/gamepad';
import { cleanBinds, rebind, keyName } from './packages/client/src/settings';
import { DEFAULT_BINDS } from './packages/client/src/input';
import { disposeGroup } from './packages/client/src/worldMesh';
import { createRes, stepRes } from './packages/client/src/resscale';
import { allNames, randomName } from './packages/client/src/names';
import { TUNING } from './packages/shared/src/tuning';
import { encodeShared, encodeHead, decodeSnapshot } from './packages/shared/src/snapshot';

const DT = TUNING.tickDt;
const sandbox = sandboxWorld();
const idle: PlayerInput = { forward: 0, strafe: 0, yaw: 0, jump: false };

function run(p: ReturnType<typeof createPlayer>, inp: PlayerInput, seconds: number, world: World = sandbox): void {
  for (let i = 0; i < Math.round(seconds / DT); i++) stepPlayer(p, inp, world, DT);
}
function expect(name: string, ok: boolean, detail: string): void {
  if (!ok) { console.error(`FAIL ${name}: ${detail}`); process.exit(1); }
  console.log(`pass ${name} (${detail})`);
}
function place(p: SimPlayer, x: number, y: number, z: number, yaw = 0): void {
  p.phys = createPlayer(x, y, z);
  p.phys.yaw = yaw;
}

// ---------- movement ----------
let p = createPlayer(0, 3, 0);
run(p, idle, 2);
expect('land', Math.abs(p.y - 0.5) < 0.01 && p.grounded, `y=${p.y.toFixed(3)}`);

p = createPlayer(0, 1, 10);
run(p, { ...idle, forward: 1 }, 2);
expect('run-speed', Math.abs(Math.hypot(p.vx, p.vz) - TUNING.player.runSpeed) < 0.1 && p.z < 0, `v=${Math.hypot(p.vx, p.vz).toFixed(2)}`);

p = createPlayer(0, 1, 0);
run(p, { ...idle, forward: -1 }, 2);
const backV = TUNING.player.runSpeed * TUNING.player.backpedalFactor;
expect('backpedal', Math.abs(Math.hypot(p.vx, p.vz) - backV) < 0.1, `v=${Math.hypot(p.vx, p.vz).toFixed(2)}`);

p = createPlayer(-10, 1, -14);
run(p, { ...idle, forward: 1 }, 4);
expect('wall', Math.abs(p.z - -29.5) < 0.6, `z=${p.z.toFixed(2)}`);

p = createPlayer(5, 1, 5);
run(p, idle, 1);
let apex = 0;
for (let i = 0; i < 60; i++) { stepPlayer(p, { ...idle, jump: i === 0 }, sandbox, DT); apex = Math.max(apex, p.y); }
expect('jump', Math.abs(apex - 0.5 - 1.4) < 0.12, `apex=${(apex - 0.5).toFixed(2)}m`);

p = createPlayer(16.5, 1, 7);
run(p, { ...idle, forward: 1, yaw: Math.PI }, 1.6);
expect('ramp', p.y > 1.9 && p.grounded, `y=${p.y.toFixed(2)}`);

const thrust = TUNING.fart.thrustBoost;
p = createPlayer(0, 1, 10);
run(p, { ...idle, forward: 1, fartThrust: thrust }, 2);
expect('thrust', Math.abs(Math.hypot(p.vx, p.vz) - (TUNING.player.runSpeed + thrust)) < 0.1, `v=${Math.hypot(p.vx, p.vz).toFixed(2)}`);

// air boost: jump+fart travels farther than plain jump
const jumpDist = (fartThrust: number) => {
  const q = createPlayer(0, 1, 10);
  run(q, { ...idle, forward: 1 }, 1);
  const z0 = q.z;
  stepPlayer(q, { ...idle, forward: 1, jump: true, fartThrust }, sandbox, DT);
  let n = 0;
  while (!q.grounded && n++ < 200) stepPlayer(q, { ...idle, forward: 1, fartThrust }, sandbox, DT);
  return z0 - q.z;
};
const plain = jumpDist(0), boosted = jumpDist(thrust);
expect('air-boost', boosted > plain * 1.5, `plain=${plain.toFixed(1)}m boosted=${boosted.toFixed(1)}m`);

// ---------- combat (generated arena: gas needs the field) ----------
const ev: SimEvent[] = [];
const ticks = (sim: Sim, world: World, ins: (PlayerInput | null)[], seconds: number) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) simStep(sim, ins, world, DT, ev);
};
const still = (yaw = 0): PlayerInput => ({ ...idle, yaw });

// find an open, hazard-free floor lane of `len` cells running +z
function lane(w: World, len: number): { x: number; z: number }[] {
  const g = w.grid!;
  for (let z = 1; z < g.n - len - 1; z++) {
    for (let x = 2; x < g.n - 2; x++) {
      let ok = true;
      for (let k = 0; k < len && ok; k++) {
        for (const dx of [-1, 0, 1]) {
          const i = (z + k) * g.n + x + dx;
          if (g.type[i] !== C.Floor || g.haz[i] !== H.None) { ok = false; break; }
        }
      }
      if (ok) return Array.from({ length: len }, (_, k) => cellCenter(g, (z + k) * g.n + x));
    }
  }
  throw new Error('no lane');
}
const arenaW = generateWorld(4242, true, true, 'flat');
const L = lane(arenaW, 6);

let sim = createSim(arenaW, 1);
let a = addPlayer(sim, arenaW, 'A', 0, false);
place(a, L[0].x, 1, L[0].z);
a.bar = 0;
ticks(sim, arenaW, [still()], TUNING.fart.chargeTime + 0.1);
expect('bar-charge', a.bar >= 99.9, `bar=${a.bar.toFixed(1)}`);
ev.length = 0;
ticks(sim, arenaW, [{ ...still(), fart: true }], 1);
const puffs1s = ev.filter((e) => e.type === 'puff').length;
ticks(sim, arenaW, [{ ...still(), fart: true }], 2.1);
expect('bar-drain', a.bar <= 1, `bar=${a.bar.toFixed(1)}`);
expect('puff-rate', puffs1s >= 10 && puffs1s <= 11, `puffs=${puffs1s}/s`);
const pooled = Array.from(sim.field!.d).reduce((x, y) => x + y, 0);
expect('gas-settles', pooled > 1, `field holds ${pooled.toFixed(1)} density after 3 s of farting`);

// gas damage: contact hits at point blank (the farter rockets away), then the trail they leave behind
sim = createSim(arenaW, 1);
a = addPlayer(sim, arenaW, 'A', 0, false);
let t = addPlayer(sim, arenaW, 'T', 0, false);
place(a, L[1].x, 1, L[1].z); place(t, L[2].x, 1, L[2].z); // T 2.5 m behind A (A faces -z)
a.bar = 100; a.protT = 0; t.protT = 0;
ticks(sim, arenaW, [{ ...still(), fart: true }, still()], 1.5);
const during = 100 - t.hp;
expect('gas-damage', during >= 8 && during < 60, `took ${during.toFixed(1)} while farted on`);
expect('no-self-damage', a.hp === 100, `hp=${a.hp}`);
{
  const f = sim.field!;
  let best = 0;
  for (let i = 1; i < f.d.length; i++) if (f.d[i] > f.d[best]) best = i;
  const c = fieldCenter(f, best);
  place(t, c.x, 1, c.z); t.hp = 100;
  ticks(sim, arenaW, [still(), still()], 2);
  expect('gas-lingers', 100 - t.hp > 5, `took ${(100 - t.hp).toFixed(1)} standing 2 s in the trail (peak density ${f.d[best].toFixed(2)})`);
}

// mega: damage, knockback, launch, push distance
sim = createSim(arenaW, 1);
a = addPlayer(sim, arenaW, 'A', 0, false);
const v = addPlayer(sim, arenaW, 'V', 0, false);
place(a, L[1].x, 1, L[1].z); place(v, L[1].x, 1, L[1].z + 3);
a.bar = 100;
simStep(sim, [{ ...still(), mega: true }, still()], arenaW, DT, ev);
expect('mega-dmg', v.hp < 85 && v.hp > 55, `hp=${v.hp.toFixed(1)}`);
expect('mega-knockback', v.phys.vz > 3, `vz=${v.phys.vz.toFixed(1)}`);
expect('mega-launch', a.phys.vy > 4 && a.phys.vz < -6 && a.bar === 0, `vy=${a.phys.vy.toFixed(1)}`);
const vStart = { x: v.phys.x, z: v.phys.z };
ticks(sim, arenaW, [still(), still()], 1.0);
const pushDist = Math.hypot(v.phys.x - vStart.x, v.phys.z - vStart.z);
expect('mega-push-distance', pushDist > 2.5, `victim slid ${pushDist.toFixed(1)}m`);

// kill credit + respawn + spawn protection
sim = createSim(arenaW, 1);
a = addPlayer(sim, arenaW, 'A', 0, false);
const d = addPlayer(sim, arenaW, 'D', 0, false);
place(a, L[1].x, 1, L[1].z); place(d, L[2].x, 1, L[2].z);
d.hp = 5; a.bar = 100; a.protT = 0; d.protT = 0;
ev.length = 0;
ticks(sim, arenaW, [{ ...still(), fart: true }, still()], 1.5);
const death = ev.find((e) => e.type === 'death' && e.id === d.id);
expect('death+credit', !!death && death.type === 'death' && death.by === a.id && a.kills === 1, `by=${death && death.type === 'death' ? death.by : '-'}`);
for (let i = 0; i < Math.round((TUNING.hp.respawnTime + 0.5) / DT) && !d.alive; i++) simStep(sim, [still(), still()], arenaW, DT, ev); // until the respawn
expect('respawn-2s', d.alive && ev.some((e) => e.type === 'respawn' && e.id === d.id), `alive after ${TUNING.hp.respawnTime}s`);
// park the attacker right on the respawned player and gas them: protected
place(a, d.phys.x, 1, d.phys.z - 2.5); a.bar = 100; a.protT = 0;
const hp0 = d.hp;
ticks(sim, arenaW, [{ ...still(), fart: true }, still()], 1.0);
const protectedLoss = hp0 - d.hp;
ticks(sim, arenaW, [{ ...still(), fart: true }, still()], 1.2);
expect('spawn-protection', protectedLoss === 0 && d.hp < hp0, `0 damage for ${TUNING.hp.spawnProtect}s, then ${(hp0 - d.hp).toFixed(1)} (lost ${protectedLoss.toFixed(2)} protected, hp0 ${hp0}, protT ${d.protT.toFixed(2)}, alive ${d.alive})`);
d.protT = 1.5;
ticks(sim, arenaW, [still(), { ...still(), fart: true }], DT);
expect('protection-ends-on-attack', d.protT === 0, 'farting drops your own protection');

// ---------- gas field: sinks, pools, walls ----------
{
  const gw = generateWorld(4242, true, true, 'flat'), g = gw.grid!;
  const gsim = createSim(gw, 2), f = gsim.field!;
  // pools in pits
  let pit = -1;
  for (let i = 0; i < g.n * g.n && pit < 0; i++) if (g.type[i] === C.Pit && g.type[i + 1] === C.Floor) pit = i;
  const pc = cellCenter(g, pit);
  const ex = pc.x + CELL * 0.5 + 0.4; // on the floor at the pit's lip
  deposit(f, ex, 0.5, pc.z, 3, 0);
  for (let i = 0; i < Math.round(1.5 / DT); i++) stepField(f, DT);
  const sIn = sampleField(f, pc.x + CELL * 0.25, 0, pc.z, { d: 0, top: 0, surf: 0, owner: -1 });
  const sOut = sampleField(f, ex, 0, pc.z, { d: 0, top: 0, surf: 0, owner: -1 });
  expect('gas-pools-in-pits', sIn.d > sOut.d, `pit ${sIn.d.toFixed(2)} vs floor ${sOut.d.toFixed(2)}`);
  // pours off platforms
  let plat = -1;
  for (let i = 0; i < g.n * g.n && plat < 0; i++) if (g.type[i] === C.Platform) plat = i;
  if (plat >= 0) {
    clearField(f);
    const p = cellCenter(g, plat);
    deposit(f, p.x, g.h[plat] + 0.5, p.z, 3, 0);
    const start = sampleField(f, p.x, g.h[plat], p.z, { d: 0, top: 0, surf: 0, owner: -1 }).d;
    for (let i = 0; i < Math.round(1 / DT); i++) stepField(f, DT);
    const left = sampleField(f, p.x, g.h[plat], p.z, { d: 0, top: 0, surf: 0, owner: -1 }).d;
    expect('gas-pours-off-platforms', left < start * 0.25, `platform ${start.toFixed(2)} -> ${left.toFixed(2)} in 1 s`);
  }
  // walls block
  let ch = -1;
  for (let z = 1; z < g.n - 1 && ch < 0; z++) for (let x = 1; x < g.n - 1; x++) {
    const i = z * g.n + x;
    if (g.type[i] === C.Chunk && g.type[i - 1] === C.Floor && g.type[i + 1] === C.Floor && g.type[i - g.n] !== C.Floor && g.type[i + g.n] !== C.Floor) { ch = i; break; }
  }
  if (ch >= 0) {
    clearField(f);
    const cc = cellCenter(g, ch);
    for (let i = 0; i < Math.round(1.5 / DT); i++) { deposit(f, cc.x - CELL, 0.5, cc.z, 0.15, 0); stepField(f, DT); }
    const near = sampleField(f, cc.x - CELL, 0, cc.z, { d: 0, top: 0, surf: 0, owner: -1 }).d;
    const far = sampleField(f, cc.x + CELL, 0, cc.z, { d: 0, top: 0, surf: 0, owner: -1 }).d;
    expect('gas-blocked-by-walls', near > 0.3 && far < near * 0.35, `this side ${near.toFixed(2)}, other side ${far.toFixed(2)}`);
  }
}

// sandbox crate at (10,6): x 8.75..11.25, z 4.75..7.25, 1.5 tall. yaw PI faces +z, butt toward -z.
const inCrate = (x: number, y: number, z: number) => x > 8.75 && x < 11.25 && z > 4.75 && z < 7.25 && y < 1.5;

// mega needs line of sight: a crate blocks the blast
{
  const csim = createSim(sandbox, 3);
  const atk = addPlayer(csim, sandbox, 'A', 0, false), hid = addPlayer(csim, sandbox, 'H', 0, false), open = addPlayer(csim, sandbox, 'O', 0, false);
  place(atk, 8.1, 0.5, 6); place(hid, 11.9, 0.5, 6); place(open, 8.1, 0.5, 9.5);
  for (const p of csim.players) p.protT = 0;
  atk.bar = 100;
  simStep(csim, [{ ...still(), mega: true }, still(), still()], sandbox, DT, []);
  expect('mega-blocked-by-cover', hid.hp === 100 && open.hp < 100, `behind crate ${hid.hp}, in the open ${open.hp.toFixed(1)}`);
}

// gas puffs stop at walls: fart with your back against a crate
{
  const ps = createSim(sandbox, 4);
  const f1 = addPlayer(ps, sandbox, 'F', 0, false);
  place(f1, 10, 0.5, 7.25 + 0.55, Math.PI);
  f1.bar = 100;
  let inside = false;
  for (let i = 0; i < 40; i++) {
    simStep(ps, [{ ...still(Math.PI), fart: true }], sandbox, DT, []);
    if (ps.puffs.some((pf) => inCrate(pf.x, pf.y, pf.z))) inside = true;
  }
  expect('puffs-stop-at-walls', !inside && ps.puffs.length > 0, 'no gas inside the crate');
}

// ---------- players: body-check, heads ----------
{
  const bs = createSim(arenaW, 5);
  const atk = addPlayer(bs, arenaW, 'A', 0, false), vic = addPlayer(bs, arenaW, 'V', 0, false);
  place(atk, L[0].x, 0.5, L[5].z, 0); place(vic, L[0].x, 0.5, L[1].z);
  atk.protT = 0; vic.protT = 0;
  atk.bar = 100;
  const evs: SimEvent[] = [];
  for (let i = 0; i < 60 && !evs.some((e) => e.type === 'check'); i++) {
    simStep(bs, [{ ...still(0), forward: 1, fart: true }, still()], arenaW, DT, evs);
  }
  const chk = evs.find((e) => e.type === 'check');
  expect('body-check', !!chk && chk.type === 'check' && chk.by === atk.id && vic.lastDamager === atk.id && vic.phys.vz < -4,
    `shoved at ${chk && chk.type === 'check' ? chk.strength.toFixed(1) : 0} m/s closing, victim vz=${vic.phys.vz.toFixed(1)}`);
  // walking into someone slowly doesn't check them
  place(atk, L[0].x, 0.5, L[3].z, 0); place(vic, L[0].x, 0.5, L[1].z);
  const ev2: SimEvent[] = [];
  for (let i = 0; i < 45; i++) simStep(bs, [{ ...still(0), forward: 1 }, still()], arenaW, DT, ev2);
  expect('soft-bump', !ev2.some((e) => e.type === 'check') && Math.abs(atk.phys.z - vic.phys.z) > 0.9, 'walking into someone just pushes');

  // lock-on: a thrown special hunts the player picked, not the nearest one
  const ls = createSim(arenaW, 6);
  const th = addPlayer(ls, arenaW, 'T', 0, false), near = addPlayer(ls, arenaW, 'N', 0, false), far = addPlayer(ls, arenaW, 'F', 0, false);
  for (const p of [th, near, far]) p.protT = 0;
  place(th, L[0].x, 0.5, L[3].z, 0); place(near, L[0].x, 0.5, L[2].z); place(far, L[0].x, 0.5, L[5].z); // behind the thrower, twice as far as the one in front
  th.special = 2; // poop storm: a curse, no fire
  const lev: SimEvent[] = [];
  simStep(ls, [{ ...still(0), special: true, target: far.id }, still(), still()], arenaW, DT, lev);
  for (let i = 0; i < 150 && !lev.some((e) => e.type === 'curse'); i++) simStep(ls, [still(0), still(), still()], arenaW, DT, lev);
  const cur = lev.find((e) => e.type === 'curse');
  expect('special-lock-on', !!cur && cur.type === 'curse' && cur.id === far.id, `cursed ${cur && cur.type === 'curse' ? (cur.id === far.id ? 'the locked target' : 'the nearest one') : 'nobody'}`);

  // items: plunger pulls, cork plugs, whoopee cushion traps, prune speeds, freshener protects
  const itemSim = () => {
    const is = createSim(arenaW, 6);
    const a = addPlayer(is, arenaW, 'A', 0, false), b = addPlayer(is, arenaW, 'B', 0, false);
    a.protT = b.protT = 0;
    place(a, L[0].x, 0.5, L[1].z, 0); place(b, L[0].x, 0.5, L[5].z);
    return { is, a, b };
  };
  const throwAt = (x: ReturnType<typeof itemSim>, kind: number) => {
    x.a.special = kind;
    const ev: SimEvent[] = [];
    simStep(x.is, [{ ...still(0), special: true, target: x.b.id }, still()], arenaW, DT, ev);
    for (let i = 0; i < 150 && !ev.some((e) => e.type === 'curse' || e.type === 'cushion'); i++) simStep(x.is, [still(0), still()], arenaW, DT, ev);
    return ev;
  };
  { const x = itemSim(); const d0 = Math.abs(x.a.phys.z - x.b.phys.z); throwAt(x, 4);
    for (let i = 0; i < 15; i++) simStep(x.is, [still(0), still()], arenaW, DT, []);
    const d1 = Math.abs(x.a.phys.z - x.b.phys.z);
    expect('plunger', d1 < d0 - 3, `gap ${d0.toFixed(1)}m -> ${d1.toFixed(1)}m`); }
  { const x = itemSim(); throwAt(x, 5); x.b.bar = 100;
    simStep(x.is, [still(0), { ...still(), fart: true, mega: true }], arenaW, DT, []);
    expect('cork', x.b.corkT > 0 && !x.b.farting && x.b.bar >= 99, `corked ${x.b.corkT.toFixed(1)}s, farting=${x.b.farting}`); }
  { const x = itemSim(); const ev = throwAt(x, 6);
    expect('cushion-hit', ev.some((e) => e.type === 'cushion' && e.id === x.b.id) && x.b.phys.vy > 10, `vy ${x.b.phys.vy.toFixed(1)}`); }
  { const x = itemSim(); x.a.special = 6; // lobbed at the floor ahead: becomes a trap, then the enemy rolls over it
    const toMid = Math.atan2(x.a.phys.x, x.a.phys.z); x.a.phys.yaw = toMid; // lob it toward the middle of the arena
    simStep(x.is, [{ ...still(toMid), special: true, pitch: 0 }, still()], arenaW, DT, []);
    for (let i = 0; i < 90 && x.is.shots.length; i++) simStep(x.is, [still(0), still()], arenaW, DT, []);
    const trap = x.is.turds.find((t) => t.kind === 3);
    const ev: SimEvent[] = [];
    if (trap) { place(x.b, trap.x, 0.5, trap.z + 1.2); for (let i = 0; i < 40 && !ev.some((e) => e.type === 'cushion'); i++) simStep(x.is, [still(0), { ...still(0), forward: 1 }], arenaW, DT, ev); }
    expect('cushion-trap', !!trap && ev.some((e) => e.type === 'cushion' && e.id === x.b.id && e.by === x.a.id), trap ? `trap at ${trap.x.toFixed(1)},${trap.y.toFixed(1)},${trap.z.toFixed(1)}; b at ${x.b.phys.x.toFixed(1)},${x.b.phys.y.toFixed(1)},${x.b.phys.z.toFixed(1)} ev ${ev.map((e) => e.type).join(',')}` : 'no trap landed'); }
  { const top = (prune: boolean) => { // run up the lane alone for a second
      const x = itemSim(); place(x.a, L[0].x, 0.5, L[0].z, Math.PI); place(x.b, L[0].x + 30, 0.5, L[0].z); x.a.pruneT = prune ? 6 : 0;
      let v = 0;
      for (let i = 0; i < 30; i++) { simStep(x.is, [{ ...still(Math.PI), forward: 1 }, still()], arenaW, DT, []); v = Math.max(v, Math.hypot(x.a.phys.vx, x.a.phys.vz)); }
      return v;
    };
    const va = top(true), vb = top(false);
    expect('prune-juice', va > vb * 1.25, `${va.toFixed(1)} vs ${vb.toFixed(1)} m/s`); }
  { const x = itemSim(); x.b.freshT = 4; const hp = x.b.hp; const ev: SimEvent[] = [];
    applyDamage(x.is, x.b, x.a.id, 20, 'gas', ev); applyDamage(x.is, x.b, x.a.id, 20, 'fire', ev);
    const gasProof = x.b.hp === hp; applyDamage(x.is, x.b, x.a.id, 20, 'mega', ev);
    expect('air-freshener', gasProof && x.b.hp < hp, `hp ${hp} -> ${x.b.hp}`); }

  // AIR MAIL: a mega on someone already flying from a launch
  const cs = createSim(arenaW, 7);
  const m1 = addPlayer(cs, arenaW, 'M', 0, false), fl = addPlayer(cs, arenaW, 'F', 0, false);
  m1.protT = fl.protT = 0;
  place(m1, L[0].x, 0.5, L[3].z, 0); place(fl, L[0].x, 2.2, L[2].z);
  fl.phys.grounded = false; fl.stunT = 0.5; fl.phys.vy = 4; m1.bar = 100;
  const cev: SimEvent[] = [];
  simStep(cs, [{ ...still(0), mega: true }, still()], arenaW, DT, cev);
  const cb = cev.find((e) => e.type === 'combo');
  expect('combo-airmail', !!cb && cb.type === 'combo' && cb.kind === 'airmail' && cb.id === m1.id, cb && cb.type === 'combo' ? cb.kind : 'none');
  // landing on a head
  place(vic, L[2].x, 0.5, L[2].z); place(atk, L[2].x + 0.05, 3, L[2].z);
  for (let i = 0; i < 40; i++) simStep(bs, [still(), still()], arenaW, DT, []);
  expect('stand-on-heads', atk.phys.y > vic.phys.y + 0.85, `top sphere at ${(atk.phys.y - vic.phys.y).toFixed(2)}m above`);
}

// ---------- hazards + low gravity ----------
{
  let hw: World | null = null, slick = 0;
  for (let s = 1; s < 400 && !hw; s++) {
    const w = generateWorld(s * 104729, true, true, 'flat'), g = w.grid!;
    let pads = 0, wind = 0, other = 0;
    for (let i = 0; i < g.n * g.n; i++) { if (g.haz[i] === H.Pad) pads++; else if (g.haz[i] === H.Wind) wind++; else if (g.haz[i] !== H.None) other++; }
    slick += other;
    if (pads && wind && w.fans.length) hw = w;
  }
  expect('hazard-maps', !!hw && slick === 0, `found a map with pads and a fan; ${slick} oil cells in the maps looked at (oil slicks are gone)`);
  const g = hw!.grid!;
  const find = (h: number) => { for (let i = 0; i < g.n * g.n; i++) if (g.haz[i] === h) return i; return -1; };
  const hs = createSim(hw!, 6);
  const p = addPlayer(hs, hw!, 'P', 0, false);
  // jump pad
  const pad = cellCenter(g, find(H.Pad));
  place(p, pad.x, 0.6, pad.z);
  const pev: SimEvent[] = [];
  let apex = 0;
  for (let i = 0; i < 60; i++) { simStep(hs, [still()], hw!, DT, pev); apex = Math.max(apex, p.phys.y); }
  expect('jump-pad', pev.some((e) => e.type === 'pad') && apex > 4, `launched to ${apex.toFixed(1)}m`);
  // pads launch you the way you were going
  for (const [vx, vz] of [[6, 0], [0, -6], [-4, 4]]) {
    place(p, pad.x, 0.5, pad.z);
    p.phys.vx = vx; p.phys.vz = vz; p.phys.grounded = true;
    const sim1: SimEvent[] = [];
    let n = 0;
    while (!sim1.some((e) => e.type === 'pad') && n++ < 10) simStep(hs, [still()], hw!, DT, sim1);
    const sp = Math.hypot(p.phys.vx, p.phys.vz), dot = (p.phys.vx * vx + p.phys.vz * vz) / (sp * Math.hypot(vx, vz) || 1);
    expect(`pad-direction ${vx},${vz}`, n <= 10 && p.phys.vy > 10 && dot > 0.97 && sp > 8, `launched at ${sp.toFixed(1)} m/s, ${(Math.acos(Math.min(1, dot)) * 57.3).toFixed(0)}° off the way in`);
  }
  // fan wind pushes an idle player
  const wi = find(H.Wind), wc = cellCenter(g, wi);
  place(p, wc.x, 0.5, wc.z);
  for (let i = 0; i < 20; i++) simStep(hs, [still()], hw!, DT, []);
  const moved = (p.phys.x - wc.x) * g.hdx[wi] + (p.phys.z - wc.z) * g.hdz[wi];
  expect('fan-wind', moved > 3, `carried ${moved.toFixed(2)}m downwind in 0.67 s`);
  // ...and running straight into it doesn't get you upwind
  place(p, wc.x, 0.5, wc.z);
  const upYaw = Math.atan2(g.hdx[wi], g.hdz[wi]); // forward = -(sin, cos) = against the wind
  for (let i = 0; i < 12; i++) simStep(hs, [{ ...still(upYaw), forward: 1 }], hw!, DT, []);
  const held = (p.phys.x - wc.x) * g.hdx[wi] + (p.phys.z - wc.z) * g.hdz[wi];
  expect('fan-upwind', held > 0, `running into the fan for 0.4 s: ${held.toFixed(2)}m (still pushed back)`);
  // fan housing is solid
  const fan = hw!.fans[0];
  expect('fan-solid', hw!.boxes.some((b) => b.kind === 'fan' && Math.abs((b.min.x + b.max.x) / 2 - fan.x) < 0.1), 'fan has a box');
}
{
  const ls = createSim(sandbox, 7);
  ls.gscale = TUNING.mutators.lowGravity;
  const p = addPlayer(ls, sandbox, 'P', 0, false);
  place(p, 5, 0.5, 5);
  for (let i = 0; i < 10; i++) simStep(ls, [still()], sandbox, DT, []);
  let apex = 0;
  for (let i = 0; i < 120; i++) { simStep(ls, [{ ...still(), jump: i === 0 }], sandbox, DT, []); apex = Math.max(apex, p.phys.y - 0.5); }
  expect('low-gravity', apex > 3.0 && apex < 4.0, `jump apex ${apex.toFixed(2)}m (normal 1.4)`);
}

// ---------- mapgen ----------
let pitMaps = 0, minSpawns = 99;
for (let s = 1; s <= 120; s++) {
  const players = s % 3 === 0 ? 3 : 10;
  const w = generateWorld(s * 7919, players > 4, true, 'flat');
  const g = w.grid!;
  if (!validateGrid(g)) expect('mapgen-valid', false, `seed ${s}`);
  // mirror symmetry along x
  for (let z = 0; z < g.n; z++) for (let x = 0; x < g.n; x++) {
    if (g.type[z * g.n + x] !== g.type[z * g.n + (g.n - 1 - x)]) expect('mapgen-symmetric', false, `seed ${s}`);
  }
  if (w.pits.length > 0) pitMaps++;
  minSpawns = Math.min(minSpawns, w.spawns.length);
  // determinism
  const w2 = generateWorld(s * 7919, players > 4, true, 'flat');
  if (w2.boxes.length !== w.boxes.length || w2.spawns[3].x !== w.spawns[3].x) expect('mapgen-deterministic', false, `seed ${s}`);
}
expect('mapgen', pitMaps > 100 && minSpawns >= 10, `120 maps valid+symmetric+deterministic, ${pitMaps} with pits, minSpawns=${minSpawns}`);

// ---------- pit death on a generated map ----------
const arena = generateWorld(4242, true, true, 'flat');
const ag = arena.grid!;
let pitCell = -1;
for (let i = 0; i < ag.n * ag.n; i++) if (ag.type[i] === C.Pit) { pitCell = i; break; }
sim = createSim(arena, 9);
a = addPlayer(sim, arena, 'A', 0, false);
const pc = cellCenter(ag, pitCell);
place(a, pc.x, 1, pc.z);
ev.length = 0;
ticks(sim, arena, [still()], 1.5);
const pitDeath = ev.find((e) => e.type === 'death' && e.cause === 'pit');
expect('pit-death', !!pitDeath && !a.alive, `y=${a.phys.y.toFixed(1)}`);

// ---------- pickups ----------
sim = createSim(arena, 3);
for (let i = 0; i < 10; i++) addPlayer(sim, arena, `P${i}`, 0, false);
initPickups(sim, arena);
const counts: Record<string, number> = {};
for (const pk of sim.pickups) counts[pk.kind] = (counts[pk.kind] ?? 0) + 1;
expect('pickup-counts', counts.pill === 2 && counts.egg === 2 && counts.chili === 2 && counts.prune === 2 && counts.fresh === 2, JSON.stringify(counts));
{
  // spread: the arena is cut into zones and each new pickup goes to one of the emptiest, so no zone runs far
  // ahead of another (which half of the map the middle zones' pickups land in is chance)
  const g = arena.grid!, Z = TUNING.pickups.zones, span = g.n * CELL;
  const zone = (v: number) => Math.min(Z - 1, Math.max(0, Math.floor(((v - g.origin) / span) * Z)));
  const load = new Array<number>(Z * Z).fill(0);
  for (const pk of sim.pickups) load[zone(pk.x) + Z * zone(pk.z)]++;
  expect('pickup-zones', Math.max(...load) - Math.min(...load) <= 2, `${sim.pickups.length} pickups over ${Z * Z} zones: ${load.join(' ')}`);
}
const onWalkable = sim.pickups.every((pk) => {
  const c = Math.floor((pk.x - ag.origin) / 2.5) + Math.floor((pk.z - ag.origin) / 2.5) * ag.n;
  return isWalkable(ag.type[c]) && ag.type[c] !== C.Ramp;
});
expect('pickup-placement', onWalkable, 'all on floor/platform cells');

const pill = sim.pickups.find((pk) => pk.kind === 'pill')!;
const eater = sim.players[0];
eater.hp = 30;
place(eater, pill.x, pill.y, pill.z);
ev.length = 0;
simStep(sim, sim.players.map(() => null), arena, DT, ev);
expect('pickup-heal', eater.hp >= 69 && !pill.active, `hp=${eater.hp.toFixed(0)}`);
ticks(sim, arena, sim.players.map(() => null), TUNING.pickups.respawnDelay + 0.2);
expect('pickup-respawn', pill.active, `at ${pill.x.toFixed(1)},${pill.z.toFixed(1)}`);

// ---------- pathfinding ----------
const floorCells: number[] = [];
for (let i = 0; i < ag.n * ag.n; i++) if (ag.type[i] === C.Floor) floorCells.push(i);
let pathOk = 0;
for (let k = 0; k < 40; k++) {
  const from = floorCells[(k * 37) % floorCells.length], to = floorCells[(k * 91 + 13) % floorCells.length];
  const path = findPath(ag, from, to);
  if (from === to || (path.length > 0 && path[path.length - 1] === to)) pathOk++;
}
expect('pathfinding', pathOk === 40, `${pathOk}/40 floor-to-floor paths`);

// ---------- bots: 6 bots fight for 60 s ----------
sim = createSim(arena, 11);
for (let i = 0; i < 6; i++) addPlayer(sim, arena, `Bot${i}`, 0, true);
initPickups(sim, arena);
const brains = sim.players.map((pl) => createBrain(pl.phys.yaw));
ev.length = 0;
for (let i = 0; i < Math.round(60 / DT); i++) {
  const ins = sim.players.map((pl, k) => botInput(sim, arena, pl, brains[k], DT));
  simStep(sim, ins, arena, DT, ev);
}
const kills = sim.players.reduce((s, pl) => s + pl.kills, 0);
const deaths = sim.players.reduce((s, pl) => s + pl.deaths, 0);
const grabs = ev.filter((e) => e.type === 'pickup').length;
const megas = ev.filter((e) => e.type === 'mega').length;
const finite = sim.players.every((pl) => Number.isFinite(pl.phys.x) && Number.isFinite(pl.phys.y));
expect('bots-fight', kills >= 3 && finite, `kills=${kills} deaths=${deaths} pickups=${grabs} megas=${megas}`);

// ---------- match rules ----------
function matchWith(n: number, cfg: Partial<MatchConfig>, bots = false) {
  const w = generateWorld(777, true, true, 'flat');
  const s = createSim(w, 5);
  for (let i = 0; i < n; i++) addPlayer(s, w, `P${i}`, 0, bots);
  initPickups(s, w);
  const m = new MatchController(s, w, { ...defaultConfig(cfg.mode ?? 'ffa'), ...cfg });
  return { w, s, m };
}
const mev: SimEvent[] = [];
const tickMatch = (x: ReturnType<typeof matchWith>, seconds: number, brains?: ReturnType<typeof createBrain>[]) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    mev.length = 0;
    if (x.m.live()) {
      const ins = x.s.players.map((p, k) => (brains ? botInput(x.s, x.w, p, brains[k], DT) : null));
      simStep(x.s, ins, x.w, DT, mev);
    }
    x.m.update(DT, mev);
  }
};

// FFA kill limit
let mx = matchWith(3, { mode: 'ffa', killLimit: 3 });
mx.m.start(mev);
tickMatch(mx, TUNING.match.countdown + 0.1);
expect('countdown->playing', mx.m.phase === 'playing', mx.m.phase);
mx.s.players[2].kills = 3;
tickMatch(mx, DT);
expect('ffa-kill-limit', mx.m.phase === 'results' && mx.m.results?.winner.id === 2, mx.m.results?.headline ?? '-');

// FFA timer tie -> sudden death -> first kill wins / draw
mx = matchWith(3, { mode: 'ffa', timeLimit: 30 });
mx.m.start(mev);
tickMatch(mx, TUNING.match.countdown + 0.1);
mx.s.players[0].kills = 2; mx.s.players[1].kills = 2;
tickMatch(mx, 30.1);
expect('timer-tie-sudden', mx.m.phase === 'sudden', mx.m.phase);
// a kill by someone who was behind doesn't hand them the match: it goes on until one player leads
mx.s.players[2].kills++;
mx.m.update(DT, [{ type: 'death', id: 0, by: 2, cause: 'gas' }]);
expect('sudden-trailing-kill', mx.m.phase === 'sudden', `kills ${mx.s.players.map((p) => p.kills).join('/')}: still ${mx.m.phase}`);
mx.s.players[1].kills++;
mx.m.update(DT, [{ type: 'death', id: 0, by: 1, cause: 'gas' }]);
expect('sudden-first-kill', mx.m.phase === 'results' && mx.m.results?.winner.id === 1, mx.m.results?.headline ?? '-');
mx = matchWith(2, { mode: 'ffa', timeLimit: 30 });
mx.m.start(mev);
tickMatch(mx, TUNING.match.countdown + 30.1);
tickMatch(mx, TUNING.match.sudden + 0.2);
expect('sudden-draw', mx.m.results?.winner.kind === 'draw', mx.m.results?.headline ?? '-');
// team sudden death: the next kill still wins it
mx = matchWith(4, { mode: 'tdm', timeLimit: 30 });
mx.m.start(mev);
tickMatch(mx, TUNING.match.countdown + 30.1);
{
  const k = mx.s.players[0], vic = mx.s.players.find((p) => p.team !== k.team)!;
  const was = mx.m.phase;
  mx.m.update(DT, [{ type: 'death', id: vic.id, by: k.id, cause: 'gas' }]);
  expect('sudden-team-kill', was === 'sudden' && mx.m.results?.winner.kind === 'team' && mx.m.results.winner.id === k.team, mx.m.results?.headline ?? '-');
}
// a seat that changes hands starts from nothing
mx = matchWith(3, { mode: 'lss' });
mx.m.roundWins[1] = 2;
mx.m.seatReset(1);
expect('seat-reset', mx.m.roundWins[1] === 0, `round wins ${mx.m.roundWins.join('/')}`);

// seeded shuffle: a fixed order for a seed, and no comparator-random sorts left in shared code
{
  const a = shuffle([0, 1, 2, 3, 4, 5, 6, 7], mulberry32(7)), b = shuffle([0, 1, 2, 3, 4, 5, 6, 7], mulberry32(7));
  const bad: string[] = [];
  const scan = (dir: string): void => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) scan(`${dir}/${e.name}`);
    else if (/\.ts$/.test(e.name) && /\.sort\(\s*\(\s*\)\s*=>/.test(fs.readFileSync(`${dir}/${e.name}`, 'utf8'))) bad.push(e.name);
  } };
  scan('packages/shared/src');
  expect('shuffle-seeded', a.join('') === '46123570' && a.join('') === b.join('') && [...a].sort((x, y) => x - y).join('') === '01234567' && bad.length === 0,
    `seed 7 -> ${a.join('')}; random-comparator sorts in shared: ${bad.length ? bad.join(', ') : 'none'}`);
  const sum = (seed: number, arena: string): number => { const g = generateWorld(seed, true, true, arena as never).grid!; let h = 0; for (const arr of [g.floor, g.deck]) for (let i = 0; i < arr.length; i++) h = (Math.imul(h, 31) + Math.round(arr[i] * 100)) | 0; return h; };
  const got = [sum(5, 'pipes'), sum(31, 'split'), sum(8779, 'corkscrew')].join(',');
  expect('mapgen-golden', got === '-1659538432,1458829504,-514065408', `floor + deck checksums ${got} (the same on every engine)`);
}

// TDM: balanced teams, own side, no friendly fire, team score
mx = matchWith(6, { mode: 'tdm', killLimit: 2 });
mx.m.start(mev);
const reds = mx.s.players.filter((p) => p.team === 0), blues = mx.s.players.filter((p) => p.team === 1);
expect('tdm-teams', reds.length === 3 && blues.length === 3, `${reds.length} red / ${blues.length} blue`);
expect('tdm-spawn-sides', reds.every((p) => p.phys.x < 0) && blues.every((p) => p.phys.x > 0), 'red left, blue right');
tickMatch(mx, TUNING.match.countdown + 0.1);
const [r1, r2] = reds, b1 = blues[0];
{
  const TL = lane(mx.w, 4);
  place(r1, TL[1].x, 1, TL[1].z); place(r2, TL[2].x - 0.6, 1, TL[2].z); place(b1, TL[2].x + 0.6, 1, TL[2].z);
}
r1.bar = 100; b1.hp = 100; r2.hp = 100;
for (const p of mx.s.players) p.protT = 0;
for (let i = 0; i < 30; i++) { mev.length = 0; simStep(mx.s, mx.s.players.map((p) => (p === r1 ? { ...still(), fart: true } : null)), mx.w, DT, mev); }
expect('tdm-no-friendly-fire', r2.hp === 100 && b1.hp < 100, `teammate hp=${r2.hp} enemy hp=${b1.hp.toFixed(1)}`);
mx.m.update(DT, [{ type: 'death', id: b1.id, by: r1.id, cause: 'gas' }, { type: 'death', id: blues[1].id, by: r2.id, cause: 'gas' }]);
expect('tdm-team-limit', mx.m.phase === 'results' && mx.m.results?.winner.kind === 'team' && mx.m.results.winner.id === 0, mx.m.results?.headline ?? '-');

// LSS: no respawn, rounds, first to 3 of 5
mx = matchWith(3, { mode: 'lss' });
mx.m.start(mev);
for (let round = 1; round <= 3; round++) {
  tickMatch(mx, TUNING.match.countdown + TUNING.match.roundIntro + 0.1);
  if (round === 1) {
    mx.s.players[1].hp = 0.01;
    mx.s.players[1].phys.y = -10; // into the void
    tickMatch(mx, 0.2);
    tickMatch(mx, TUNING.hp.respawnTime + 0.5);
    expect('lss-no-respawn', !mx.s.players[1].alive && mx.m.phase === 'playing', `alive=${mx.s.players[1].alive}`);
  }
  for (const k of [1, 2]) { mx.s.players[k].alive = false; }
  tickMatch(mx, DT);
  tickMatch(mx, TUNING.match.roundEnd + 0.1);
}
expect('lss-rounds', mx.m.phase === 'results' && mx.m.results?.winner.id === 0 && mx.m.roundWins[0] === 3, `${mx.m.results?.headline} wins=${mx.m.roundWins.join(',')}`);

// LSS stench ring kills campers
mx = matchWith(2, { mode: 'lss', timeLimit: 200 });
mx.m.start(mev);
tickMatch(mx, TUNING.match.countdown + 0.1);
place(mx.s.players[0], -20, 1, -20);
place(mx.s.players[1], 0, 1, 0);
let ringDeath = false;
for (let i = 0; i < Math.round(140 / DT) && !ringDeath; i++) {
  mev.length = 0;
  simStep(mx.s, [still(), still()], mx.w, DT, mev);
  mx.m.update(DT, mev);
  ringDeath = mev.some((e) => e.type === 'death' && e.cause === 'ring');
}
expect('ring-kills', ringDeath && !mx.s.players[0].alive && mx.s.players[1].alive, `ring r=${mx.s.ring.toFixed(1)}`);

// stats: pit kill credit + streak
mx = matchWith(3, { mode: 'ffa' });
mx.m.start(mev);
tickMatch(mx, TUNING.match.countdown + 0.1);
for (const vid of [1, 2]) {
  const vic = mx.s.players[vid];
  vic.lastDamager = 0; vic.lastDamageT = mx.s.time;
  vic.phys.y = -10;
  tickMatch(mx, 0.1);
}
const k0 = mx.s.players[0];
expect('stats', k0.kills === 2 && k0.pitKills === 2 && k0.bestStreak === 2, `kills=${k0.kills} pit=${k0.pitKills} streak=${k0.bestStreak}`);

// full bot matches reach results
for (const mode of ['ffa', 'tdm', 'lss'] as const) {
  mx = matchWith(6, { mode, killLimit: mode === 'tdm' ? 12 : 6, rounds: 3, timeLimit: 120 }, true);
  const br = mx.s.players.map((p) => createBrain(p.phys.yaw, 1));
  mx.m.start(mev);
  let simT = 0;
  while (mx.m.phase !== 'results' && simT < 900) { tickMatch(mx, 1, br); simT += 1; }
  expect(`bots-${mode}-match`, mx.m.phase === 'results', `${mx.m.results?.headline} after ${simT}s sim, mvp=${mx.m.results?.mvp}, fun=${mx.m.results?.fun.map((f) => f.label).join('/')}`);
}

// difficulty matters: 3 hard vs 3 easy in FFA, 3 minutes x 6 arenas; count kills across the groups
let hardK = 0, easyK = 0;
for (const seed of [777, 2, 3, 4, 5, 6]) {
  const w = generateWorld(seed, true, true, 'flat'), s = createSim(w, seed);
  for (let i = 0; i < 6; i++) addPlayer(s, w, `P${i}`, 0, true);
  initPickups(s, w);
  const m = new MatchController(s, w, { ...defaultConfig('ffa'), killLimit: 999, timeLimit: 999 });
  const br = s.players.map((p, i) => createBrain(p.phys.yaw, i < 3 ? 2 : 0));
  m.start(mev);
  for (let i = 0; i < 180 * 30; i++) {
    mev.length = 0;
    if (m.live()) simStep(s, s.players.map((p, k) => botInput(s, w, p, br[k], DT)), w, DT, mev);
    m.update(DT, mev);
    for (const e of mev) if (e.type === 'death' && e.by >= 0 && (e.by < 3) !== (e.id < 3)) { if (e.by < 3) hardK++; else easyK++; }
  }
}
expect('bot-difficulty', hardK > easyK * 1.05, `hard killed easy ${hardK}x, easy killed hard ${easyK}x`);

// mega fires even while holding fart (the drain used to eat the full bar first)
{
  const ms = createSim(sandbox, 31);
  const a1 = addPlayer(ms, sandbox, 'A', 0, false);
  place(a1, 5, 0.5, 5); a1.bar = 100; a1.protT = 0;
  const evm: SimEvent[] = [];
  simStep(ms, [{ ...still(), fart: true, mega: true }], sandbox, DT, evm);
  expect('mega-while-farting', evm.some((e) => e.type === 'mega') && a1.bar === 0, `mega fired, bar=${a1.bar}`);
}

// turd slip: control back in 1 s, with a hop for the backflip
{
  const ts = createSim(sandbox, 32);
  const v1 = addPlayer(ts, sandbox, 'V', 0, false), o1 = addPlayer(ts, sandbox, 'O', 0, false);
  place(v1, 5, 0.5, 5); place(o1, -20, 0.5, -20); v1.protT = 0;
  ts.turds.push({ id: 1, owner: o1.id, x: 5, y: 0.2, z: 5, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 2, life: 30 });
  let t = 0, maxY = 0;
  simStep(ts, [still(), null], sandbox, DT, []);
  while (v1.slipKind !== 0 && t < 3) { simStep(ts, [still(), null], sandbox, DT, []); t += DT; maxY = Math.max(maxY, v1.phys.y); }
  expect('slip-one-second', Math.abs(t - TUNING.turd.fallTime) < 0.07 && maxY > 0.9, `control back after ${t.toFixed(2)} s, hopped to ${maxY.toFixed(2)} m`);
}

// ---------- floors: 2-3 materials, lumpy sand you ride over ----------
{
  let sandy: World | null = null, mixes = 0;
  for (let k = 1; k <= 30; k++) {
    const w = generateWorld(k * 3331, true, true, 'flat'), g = w.grid!;
    const kinds = new Set(Array.from(g.floor));
    if (kinds.size >= 2 && kinds.size <= 3) mixes++;
    if (!sandy && g.sandW.some((v) => v === 1)) sandy = w;
  }
  expect('floor-mix', mixes === 30 && !!sandy, `${mixes}/30 arenas mix 2-3 floor types`);
  const g = sandy!.grid!, m = g.n + 1;
  let ci = -1;
  for (let i = 0; i < g.sandW.length - m - 1 && ci < 0; i++) if (g.sandW[i] && g.sandW[i + 1] && g.sandW[i + m] && g.sandW[i + m + 1]) ci = i;
  const x0 = g.origin + (ci % m) * CELL, z0 = g.origin + Math.floor(ci / m) * CELL;
  let lo = 9, hi = -9;
  for (let a = 0; a <= 10; a++) for (let b = 0; b <= 10; b++) { const h = sandHeight(sandy!, x0 + a * 0.25, z0 + b * 0.25); lo = Math.min(lo, h); hi = Math.max(hi, h); }
  expect('sand-lumps', lo >= 0 && hi <= SAND_H + 1e-9 && hi - lo > 0.08, `heights ${lo.toFixed(2)}..${hi.toFixed(2)} m`);
  // roll across it: stays grounded, follows the lumps, never sinks or launches
  const p = createPlayer(x0 + 0.2, 0.5 + SAND_H, z0 + 1.25);
  let air = 0, worst = 0;
  for (let i = 0; i < 8; i++) {
    stepPlayer(p, { ...idle, yaw: -Math.PI / 2, forward: 1 }, sandy!, DT);
    if (i > 1 && !p.grounded) air++;
    worst = Math.max(worst, Math.abs(p.y - 0.5 - sandHeight(sandy!, p.x, p.z)));
  }
  expect('sand-ride', air === 0 && worst < 0.02 && p.x > x0 + 1, `grounded all the way, max gap ${worst.toFixed(3)} m`);
  // borders are flat: no step between sand and its neighbours
  let edge = 0;
  for (let i = 0; i < g.n * g.n; i++) {
    if (g.floor[i] === 2) continue;
    const c = cellCenter(g, i);
    edge = Math.max(edge, sandHeight(sandy!, c.x, c.z));
  }
  expect('sand-edges-flat', edge === 0, 'non-sand cells are flat');
}

// ---------- special attacks ----------
{
  const mk = () => {
    const ss = createSim(arenaW, 41);
    const a = addPlayer(ss, arenaW, 'A', 0, false), v = addPlayer(ss, arenaW, 'V', 0, false);
    place(a, L[0].x, 0.5, L[0].z, Math.PI); place(v, L[5].x, 0.5, L[5].z); // A faces +z toward V, 12.5 m away
    a.protT = 0; v.protT = 0;
    return { ss, a, v };
  };
  const throwIt = (ss: Sim, yaw: number) => { const e: SimEvent[] = []; for (let i = 0; i < 90; i++) simStep(ss, [{ ...still(yaw), special: i === 0, pitch: 0.1 }, still()], arenaW, DT, e); return e; };

  // match: homes in, ignites the gas around the target, fire chains through touching gas, burnt gas is gone
  let { ss, a, v } = mk();
  a.special = 1;
  const f = ss.field!;
  const near = fieldIndex(f, v.phys.x, v.phys.z);
  for (let k = -3; k <= 12; k++) { const i = near + k * f.n; if (!f.solid[i]) { f.d[i] = 1; f.owner[i] = 0; } } // a 19 m strip of gas through V
  const farCell = near + 12 * f.n;
  let ev5 = throwIt(ss, Math.PI + 0.9); // thrown well off to the side: it has to home
  const ig = ev5.find((e) => e.type === 'ignite');
  expect('match-homes-ignites', !!ig && ig.type === 'ignite' && ig.cells.includes(near) && v.hp < 70 && a.special === 0, `ignited ${ig && ig.type === 'ignite' ? ig.cells.length : 0} cells, victim hp ${v.hp.toFixed(0)}`);
  expect('fire-chains', !!ig && ig.type === 'ignite' && ig.cells.includes(farCell) && f.d[farCell] === 0, 'fire ran 15 m down the strip and burnt it off');
  // the thrower burns too if standing in the gas
  ({ ss, a, v } = mk());
  a.special = 1;
  { const ff = ss.field!; const i0 = fieldIndex(ff, a.phys.x, a.phys.z), i1 = fieldIndex(ff, v.phys.x, v.phys.z);
    for (let i = Math.min(i0, i1); i <= Math.max(i0, i1); i += ff.n) if (!ff.solid[i]) { ff.d[i] = 1; ff.owner[i] = 1; } }
  a.hp = 100;
  throwIt(ss, Math.PI);
  expect('match-self-burn', a.hp < 80, `thrower hp ${a.hp.toFixed(0)}`);

  // poop storm: ~15 turds in 5 s, they belong to the thrower
  ({ ss, a, v } = mk());
  a.special = 2;
  ev5 = throwIt(ss, Math.PI);
  for (let i = 0; i < 120; i++) simStep(ss, [still(Math.PI), still()], arenaW, DT, ev5);
  const plops = ev5.filter((e) => e.type === 'turd' && e.id === v.id).length;
  expect('poop-storm', ev5.some((e) => e.type === 'curse' && e.id === v.id) && plops >= 14 && plops <= 16 && ss.turds.every((t) => t.owner === a.id) && v.poopT === 0, `${plops} turds, owned by the thrower`);

  // rocket butt: can't stop farting, triple thrust, bar untouched
  ({ ss, a, v } = mk());
  a.special = 3; v.bar = 40;
  ev5 = throwIt(ss, Math.PI);
  const cursed = ev5.some((e) => e.type === 'curse' && e.kind === 3);
  let top = 0;
  { const s2 = mk(); s2.v.rocketT = 5; s2.v.curseBy = 0; s2.v.bar = 40;
    for (let i = 0; i < 30; i++) { simStep(s2.ss, [still(Math.PI), still(Math.PI)], arenaW, DT, []); top = Math.max(top, Math.hypot(s2.v.phys.vx, s2.v.phys.vz)); }
    expect('rocket-butt', cursed && s2.v.farting && top > TUNING.fart.thrustBoost * 2.5 && s2.v.bar >= 40 && s2.v.lastDamager === 0, `forced fart at ${top.toFixed(1)} m/s, bar ${s2.v.bar.toFixed(0)}`); }

  // box pickup hands out a special; can't hold two
  ({ ss, a, v } = mk());
  ss.pickups.push({ id: 0, kind: 'box', x: a.phys.x, y: 0.55, z: a.phys.z, active: true, t: 0 });
  const pe: SimEvent[] = [];
  simStep(ss, [still(), still()], arenaW, DT, pe);
  const got = pe.find((e) => e.type === 'pickup');
  ss.pickups[0].active = true; ss.pickups[0].x = a.phys.x; ss.pickups[0].z = a.phys.z;
  const pe2: SimEvent[] = [];
  simStep(ss, [still(), still()], arenaW, DT, pe2);
  expect('box-pickup', a.special >= 1 && a.special <= 3 && !!got && got.type === 'pickup' && got.special === a.special && !pe2.some((e) => e.type === 'pickup'), `special ${a.special}, second box left alone`);
}

// ---------- arena fence: gaps, jump height, edge kills ----------
{
  let withGaps = 0;
  for (let k = 1; k <= 40; k++) if (generateWorld(k * 7919, true, true, 'flat').boxes.filter((b) => b.kind === 'fence').length > 4) withGaps++;
  expect('fence-gaps', withGaps >= 36, `${withGaps}/40 arenas have gaps in the fence`);
  const fw = generateWorld(4242, true, true, 'flat'), g = fw.grid!, S = -g.origin;
  const runs = fw.boxes.filter((b) => b.kind === 'fence');
  const side0 = runs.filter((b) => b.max.z <= -S + 1e-6).map((b) => [b.min.x, b.max.x]);
  const mirrored = side0.every(([a, b]) => side0.some(([c, d]) => Math.abs(c + b) < 1e-6 && Math.abs(d + a) < 1e-6));
  expect('fence-mirrored', runs.length > 4 && mirrored, `${runs.length} fence runs, gaps mirrored`);
  // find a fenced edge cell and a gap edge cell on side 0 (z = -S)
  const fenced = (x: number) => runs.some((b) => b.max.z <= -S + 1e-6 && x > b.min.x && x < b.max.x);
  let fx = 0, gx = 0;
  for (let k = 1; k < g.n - 1; k++) {
    const c = cellCenter(g, k);
    if (g.type[k] !== C.Floor) continue;
    if (fenced(c.x) && !fx) fx = c.x;
    if (!fenced(c.x) && !gx) gx = c.x;
  }
  const es = createSim(fw, 21);
  const p = addPlayer(es, fw, 'P', 0, false), q = addPlayer(es, fw, 'Q', 0, false);
  // plain jumping into the fence: stays in (fart-boosting over it is allowed — your own fault)
  place(p, fx, 0.5, -S + 1.2, 0); p.protT = 0;
  const ev1: SimEvent[] = [];
  for (let i = 0; i < 60; i++) simStep(es, [{ ...still(0), forward: 1, jump: true }, null], fw, DT, ev1);
  expect('fence-blocks-jump', p.alive && p.phys.z > -S, `still inside at z=${p.phys.z.toFixed(2)}`);
  // low gravity: hop the fence, fall off, edge death
  es.gscale = TUNING.mutators.lowGravity;
  place(p, fx, 0.5, -S + 1.2, 0); p.protT = 0;
  const ev2: SimEvent[] = [];
  for (let i = 0; i < 150 && p.alive; i++) simStep(es, [{ ...still(0), forward: 1, jump: true }, null], fw, DT, ev2);
  const lowDeath = ev2.find((e) => e.type === 'death');
  expect('low-grav-over-fence', !!lowDeath && lowDeath.type === 'death' && lowDeath.cause === 'edge', `cause=${lowDeath && lowDeath.type === 'death' ? lowDeath.cause : 'none'}`);
  es.gscale = 1;
  // body-checked through a gap: edge kill credited to the checker
  if (gx) {
    for (const pl of [p, q]) { pl.alive = true; pl.hp = 100; pl.protT = 0; pl.lastDamager = -1; }
    place(p, gx, 0.5, -S + 1.0); place(q, gx, 0.5, -S + 5, 0);
    const ev3: SimEvent[] = [];
    for (let i = 0; i < 120 && p.alive; i++) simStep(es, [still(), { ...still(0), forward: 1, fart: true }], fw, DT, ev3);
    const d = ev3.find((e) => e.type === 'death' && e.id === p.id);
    expect('edge-kill-credit', !!d && d.type === 'death' && d.cause === 'edge' && d.by === q.id, `cause=${d && d.type === 'death' ? d.cause : 'none'}, by=${d && d.type === 'death' ? d.by : '-'}`);
  }
  // fast mover hitting a thin box doesn't pop onto its top
  const ps = createPlayer(fx, 0.5, -S + 0.6);
  ps.vz = -24;
  for (let i = 0; i < 6; i++) stepPlayer(ps, { ...idle, yaw: 0, stunned: true }, fw, DT);
  expect('no-pop-on-top', ps.y < 1 && ps.z > -S, `y=${ps.y.toFixed(2)} z=${ps.z.toFixed(2)}`);
}

// ---------- bunny hop, hit-event throttle, leaver cleanup, pickup spread ----------
{
  const hs = createSim(sandbox, 11);
  const p = addPlayer(hs, sandbox, 'P', 0, false);
  const runTop = (jump: boolean) => {
    place(p, -20, 0.5, 20, -Math.PI / 4); p.phys.hop = 0; p.phys.groundT = 1; p.protT = 0;
    let top = 0;
    for (let i = 0; i < 100; i++) {
      simStep(hs, [{ ...still(-Math.PI / 4), forward: 1, jump }], sandbox, DT, []);
      top = Math.max(top, Math.hypot(p.phys.vx, p.phys.vz));
    }
    return top;
  };
  const walk = runTop(false), hop = runTop(true);
  expect('bunny-hop', Math.abs(walk - TUNING.player.runSpeed) < 0.1 && hop > walk + 3 && hop <= walk + TUNING.player.hopMax + 0.1,
    `run ${walk.toFixed(1)} m/s, chained jumps ${hop.toFixed(1)} m/s`);
  for (let i = 0; i < 30; i++) simStep(hs, [{ ...still(-Math.PI / 4), forward: 1 }], sandbox, DT, []);
  expect('hop-decays', p.phys.hop === 0, 'bonus gone after staying grounded');
}
{
  const gs = createSim(arenaW, 12);
  const o = addPlayer(gs, arenaW, 'O', 0, false), v = addPlayer(gs, arenaW, 'V', 0, false);
  place(o, L[0].x, 0.5, L[0].z); place(v, L[4].x, 0.5, L[4].z); v.protT = 0;
  const f = gs.field!;
  const hits: SimEvent[] = [];
  for (let i = 0; i < 60; i++) {
    for (let k = 0; k < f.d.length; k++) if (!f.solid[k]) { f.d[k] = 0.5; f.owner[k] = o.id; }
    simStep(gs, [still(), still()], arenaW, DT, hits);
  }
  const n = hits.filter((e) => e.type === 'hit').length;
  expect('hit-event-throttle', n >= 5 && n <= 8 && v.hp < 100, `${n} hit events in 2 s of standing in gas (was 60)`);
  // owner leaves: their gas, turds and puffs go too
  gs.turds.push({ id: 1, owner: o.id, x: 0, y: 0.2, z: 0, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1, life: 30 });
  clearOwned(gs, o.id);
  const left = Array.from(f.d).reduce((x, y) => x + y, 0);
  expect('leaver-cleanup', left === 0 && gs.turds.length === 0 && v.lastDamager === -1, 'gas, turds and kill credit removed');
}
{
  const ps = createSim(arenaW, 13);
  initPickups(ps, arenaW, 10);
  let minD = 1e9;
  for (const a of ps.pickups) for (const b of ps.pickups) if (a !== b && a.active && b.active) minD = Math.min(minD, Math.hypot(a.x - b.x, a.z - b.z));
  expect('pickups-spread', minD >= TUNING.pickups.minApart - 0.01, `closest pair ${minD.toFixed(1)} m apart (${ps.pickups.length} pickups)`);
}

// ---------- turd special ----------
{
  const TT = TUNING.turd;
  const w = sandbox;
  const mk = (seed: number) => {
    const s2 = createSim(w, seed);
    const a = addPlayer(s2, w, 'A', 0, false), b = addPlayer(s2, w, 'B', 0, false);
    place(a, -10, 1, -10); place(b, 10, 1, 10);
    for (let i = 0; i < 20; i++) simStep(s2, [still(), still()], w, DT, []);
    return { s2, a, b };
  };
  // spawn + land behind + cooldown
  let { s2, a, b } = mk(1);
  const ev2: SimEvent[] = [];
  simStep(s2, [{ ...still(), turd: true }, still()], w, DT, ev2);
  const t0 = s2.turds[0];
  for (let i = 0; i < 40; i++) simStep(s2, [still(), still()], w, DT, ev2);
  expect('turd-drop', s2.turds.length === 1 && t0.landed && t0.z > a.phys.z + 0.5 && Math.abs(t0.y - TT.radius * 0.6) < 0.05 && ev2.some((e) => e.type === 'turd'),
    `landed ${(t0.z - a.phys.z).toFixed(2)}m behind, y=${t0.y.toFixed(2)}`);
  simStep(s2, [{ ...still(), turd: true }, still()], w, DT, ev2);
  const blocked = s2.turds.length === 1;
  for (let i = 0; i < Math.round(TT.cooldown / DT); i++) simStep(s2, [still(), still()], w, DT, ev2);
  simStep(s2, [{ ...still(), turd: true }, still()], w, DT, ev2);
  expect('turd-cooldown', blocked && s2.turds.length === 2, `blocked during cooldown, ready after ${TT.cooldown}s`);
  // owner immune
  place(a, t0.x, 1, t0.z - 1.5);
  for (let i = 0; i < 40; i++) simStep(s2, [{ ...still(), forward: -1 }, still()], w, DT, ev2);
  expect('turd-owner-immune', a.slipKind === 0 && s2.turds.includes(t0), 'own turd harmless');

  // enemy steps on it: 50/50, slide distance, fall duration
  let slides = 0, falls = 0, slideDist = 0, fallMoved = 0;
  for (let trial = 0; trial < 40; trial++) {
    ({ s2, a, b } = mk(100 + trial));
    s2.turds.push({ id: 1, owner: a.id, x: 0, y: TT.radius * 0.6, z: 0, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1 + (trial % 2), life: 30 });
    place(b, 0, 0.5, 2, 0); // yaw 0 = facing -z, walking onto the turd
    const evs: SimEvent[] = [];
    let start = { x: 0, z: 0 }, end = { x: 0, z: 0 }, kind = 0, k = 0;
    while (k++ < 200) {
      simStep(s2, [still(), { ...still(), forward: 1 }], w, DT, evs);
      if (!kind && b.slipKind) { kind = b.slipKind; start = { x: b.phys.x, z: b.phys.z }; }
      if (kind && b.slipKind) end = { x: b.phys.x, z: b.phys.z };
      if (kind && !b.slipKind) break;
    }
    const moved = Math.hypot(end.x - start.x, end.z - start.z);
    if (kind === 1) { slides++; slideDist += moved; } else if (kind === 2) { falls++; fallMoved = Math.max(fallMoved, moved); }
    if (trial === 0) expect('turd-credit', b.lastDamager === a.id && evs.some((e) => e.type === 'slip' && e.by === a.id), 'slip credited to owner');
  }
  expect('turd-odds', slides >= 12 && falls >= 12 && slides + falls === 40, `${slides} slides / ${falls} falls of 40`);
  expect('turd-slide', Math.abs(slideDist / slides - TT.slideDist) < 1, `avg slide ${(slideDist / slides).toFixed(2)}m (target ${TT.slideDist})`);
  expect('turd-fall', fallMoved < 0.05, `moved ${fallMoved.toFixed(3)}m in ${TT.fallTime}s while holding forward`);

  // teammates immune
  ({ s2, a, b } = mk(7));
  a.team = 0; b.team = 0;
  s2.turds.push({ id: 1, owner: a.id, x: 0, y: TT.radius * 0.6, z: 0, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1, life: 30 });
  place(b, 0, 0.5, 2, 0);
  for (let i = 0; i < 40; i++) simStep(s2, [still(), { ...still(), forward: 1 }], w, DT, []);
  expect('turd-team-immune', b.slipKind === 0 && s2.turds.length === 1, 'teammate walked through');

  // max per player
  ({ s2, a, b } = mk(8));
  for (let n = 0; n < 5; n++) { a.turdCd = 0; simStep(s2, [{ ...still(), turd: true }, still()], w, DT, []); }
  expect('turd-max', s2.turds.filter((t) => t.owner === a.id).length === TT.maxPerPlayer, `${TT.maxPerPlayer} max, oldest removed`);

  // slide into a pit = turd kill for the owner
  const pw = generateWorld(4242, true, true, 'flat'), pg = pw.grid!;
  let pc = -1;
  for (let i = 0; i < pg.n * pg.n && pc < 0; i++) {
    if (pg.type[i] !== C.Pit) continue;
    const c0 = cellCenter(pg, i);
    // a floor cell 2 cells from the pit along +z with floor between
    const z1 = i + pg.n, z2 = i + 2 * pg.n;
    if (z2 < pg.n * pg.n && pg.type[z1] === C.Floor && pg.type[z2] === C.Floor) pc = i;
    void c0;
  }
  if (pc >= 0) {
    const ps = createSim(pw, 3);
    const killer = addPlayer(ps, pw, 'K', 0, false), vic = addPlayer(ps, pw, 'V', 0, false);
    const pit = cellCenter(pg, pc), from = cellCenter(pg, pc + 2 * pg.n);
    place(killer, from.x + 10, 1, from.z, 0);
    ps.turds.push({ id: 1, owner: killer.id, x: from.x, y: TT.radius * 0.6, z: from.z - 0.2, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1, life: 30 });
    let evs: SimEvent[] = [], death: SimEvent | undefined;
    for (let attempt = 0; attempt < 20 && !death; attempt++) {
      place(vic, from.x, 0.5, from.z + 0.6, 0);
      vic.alive = true; vic.slipKind = 0;
      if (!ps.turds.length) ps.turds.push({ id: 2 + attempt, owner: killer.id, x: from.x, y: TT.radius * 0.6, z: from.z - 0.2, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1, life: 30 });
      evs = [];
      for (let i = 0; i < 90; i++) simStep(ps, [still(), { ...still(), forward: vic.slipKind ? 0 : 1 }], pw, DT, evs);
      death = evs.find((e) => e.type === 'death' && e.cause === 'turd');
    }
    expect('turd-pit-kill', !!death && death.type === 'death' && death.by === killer.id && killer.pitKills >= 1, `pit at ${pit.x.toFixed(1)},${pit.z.toFixed(1)}`);
  }

  // turds never end up inside a crate: drop one with your back against it
  {
    const cs = createSim(sandbox, 9);
    const p = addPlayer(cs, sandbox, 'P', 0, false);
    place(p, 10, 0.5, 7.25 + 0.55, Math.PI);
    p.turdCd = 0;
    let wasInside = false;
    for (let i = 0; i < 45; i++) {
      simStep(cs, [{ ...still(Math.PI), turd: i === 0 }], sandbox, DT, []);
      if (cs.turds.some((t) => inCrate(t.x, t.y, t.z))) wasInside = true;
    }
    const td = cs.turds[0];
    expect('turd-not-in-crate', !!td && td.landed && !wasInside, td ? `turd at ${td.x.toFixed(1)},${td.y.toFixed(2)},${td.z.toFixed(1)}` : 'no turd');
  }

  // bots use turds in a match
  const bm = matchWith(6, { mode: 'ffa', killLimit: 999, timeLimit: 999 }, true);
  const bb = bm.s.players.map((p, i) => createBrain(p.phys.yaw, i % 3)); // easy/normal/hard
  bm.m.start(mev);
  let drops = 0, slips = 0, easyDrops = 0;
  for (let i = 0; i < Math.round(120 / DT); i++) {
    mev.length = 0;
    const ins = bm.s.players.map((p, k) => botInput(bm.s, bm.w, p, bb[k], DT));
    if (bm.m.live()) simStep(bm.s, ins, bm.w, DT, mev);
    bm.m.update(DT, mev);
    drops += mev.filter((e) => e.type === 'turd').length;
    easyDrops += mev.filter((e) => e.type === 'turd' && e.id % 3 === 0).length;
    slips += mev.filter((e) => e.type === 'slip').length;
  }
  expect('bots-turd', drops >= 6 && easyDrops >= 1, `${drops} turds dropped (${easyDrops} by easy bots), ${slips} slips in 2 min`);
}

// ---------- launches, pacing ----------
{
  const flight = (hp: number) => {
    const sm = createSim(sandbox, 3);
    const a = addPlayer(sm, sandbox, 'A', 0, false), b = addPlayer(sm, sandbox, 'B', 1, false);
    place(a, 0, 0.5, 0); place(b, 0, 0.5, -2.5);
    a.bar = 100; b.hp = hp; a.protT = b.protT = 0;
    const ev: SimEvent[] = [];
    simStep(sm, [{ ...still(), mega: true }, still()], sandbox, DT, ev);
    return { speed: Math.hypot(b.phys.vx, b.phys.vz), vy: b.phys.vy, stun: b.stunT, launch: ev.some((e) => e.type === 'launch' && e.id === 1 && e.by === 0), alive: b.alive };
  };
  const full = flight(100), hurt = flight(60);
  expect('launch-scales', full.launch && hurt.alive && hurt.speed > full.speed * 1.25 && hurt.stun > full.stun && full.speed > 14,
    `mega at 2.5 m: full HP ${full.speed.toFixed(1)} m/s, 60 HP ${hurt.speed.toFixed(1)} m/s (stun ${full.stun.toFixed(2)} / ${hurt.stun.toFixed(2)} s)`);

  // rocket butt: backing up does nothing
  const sr = createSim(sandbox, 4);
  const r = addPlayer(sr, sandbox, 'R', 0, false);
  place(r, 0, 0.5, 10);
  r.rocketT = 3;
  for (let i = 0; i < 30; i++) simStep(sr, [{ ...still(), forward: -1 }], sandbox, DT, []);
  expect('rocket-no-brakes', r.phys.z < 10 - 12, `holding S for 1 s of rocket butt: still went ${(10 - r.phys.z).toFixed(1)} m forward`);

  // a kill gives bar back
  const sk = createSim(sandbox, 5);
  const k = addPlayer(sk, sandbox, 'K', 0, false), v = addPlayer(sk, sandbox, 'V', 1, false);
  k.bar = 10; v.protT = 0;
  applyDamage(sk, v, 0, 999, 'gas', []);
  expect('kill-refund', k.bar === 10 + TUNING.fart.killRefund && !v.alive, `bar 10 -> ${k.bar}`);

  // pickups spread over the arena's zones
  let worst = 0, empty = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const w = generateWorld(seed, true, true, 'flat'), sp = createSim(w, seed);
    for (let i = 0; i < 10; i++) addPlayer(sp, w, 'p' + i, 0, true);
    initPickups(sp, w);
    const Z = TUNING.pickups.zones, g = w.grid!, span = g.n * 2.5, load = new Array(Z * Z).fill(0);
    for (const pk of sp.pickups) if (pk.active) load[Math.min(Z - 1, Math.floor(((pk.x - g.origin) / span) * Z)) + Z * Math.min(Z - 1, Math.floor(((pk.z - g.origin) / span) * Z))]++;
    worst = Math.max(worst, Math.max(...load)); empty += load.filter((n) => n === 0).length;
  }
  expect('pickup-spread', worst <= 3 && empty <= 2, `10 maps: most in one zone ${worst}, empty zones in total ${empty}`);
}

// ---------- host toggles ----------
{
  let haz = 0, base = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const off = generateWorld(seed, true, false), on = generateWorld(seed, true, true);
    haz += off.fans.length + Array.from(off.grid!.haz).filter((h) => h !== H.None).length;
    base += on.fans.length + Array.from(on.grid!.haz).filter((h) => h !== H.None).length;
  }
  expect('hazards-off', haz === 0 && base > 0, `${haz} hazard cells/fans with hazards off, ${base} with them on (12 maps)`);

  const sx = matchWith(2, { mode: 'ffa', killLimit: 99, specials: false });
  sx.m.start(mev);
  tickMatch(sx, 12);
  const boxes = sx.s.pickups.filter((k) => k.kind === 'box');
  expect('specials-off', boxes.length > 0 && boxes.every((k) => !k.active) && sx.s.players.every((q) => q.special === 0), `${boxes.length} ? boxes, none active`);

  const sp = createSim(sandbox, 1);
  addPlayer(sp, sandbox, 'A', 0, false); addPlayer(sp, sandbox, 'B', 0, false);
  sp.players[1].special = 3; sp.players[1].team = 1;
  const sh = encodeShared(sp.players, [], '', null), hd = encodeHead(sh.flags, 7, 0, sp.players[0]);
  const buf = new Uint8Array(hd.length + sh.bytes.length); buf.set(hd); buf.set(sh.bytes, hd.length);
  const snap = decodeSnapshot(buf.buffer, 0)!;
  expect('snapshot-special', snap.p[1][29] === 3 && snap.p[1][19] === 1 && snap.p[0][29] === 0, `remote special ${snap.p[1][29]}, team ${snap.p[1][19]}`);
  // my own sphere comes through exactly: every field the client replays its inputs against
  {
    const me = sp.players[0], ph = me.phys;
    const vals: Record<string, number> = {};
    let n = 1;
    const set = (o: object, k: string) => { const val = 0.5 + 0.125 * n++; (o as Record<string, number>)[k] = val; vals[k] = val; };
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'hop']) set(ph, k);
    for (const k of ['hp', 'bar', 'respawnT', 'eggT', 'chiliT', 'stunT', 'megaReqT', 'fartAcc', 'turdCd', 'slipT', 'protT', 'rocketT', 'poopT', 'pruneT', 'freshT', 'corkT']) set(me, k);
    ph.groundT = 0.375; me.lastDamager = 1; me.special = 2;
    const sh2 = encodeShared(sp.players, [], '', null), hd2 = encodeHead(sh2.flags, 8, 5, me);
    const b2 = new Uint8Array(hd2.length + sh2.bytes.length); b2.set(hd2); b2.set(sh2.bytes, hd2.length);
    const got = decodeSnapshot(b2.buffer, 0)!;
    const back = addPlayer(createSim(sandbox, 1), sandbox, 'X', 0, false);
    unpackPlayer(got.p[0], back);
    const bad = Object.keys(vals).filter((k) => ((k in back.phys ? back.phys : back) as unknown as Record<string, number>)[k] !== vals[k]);
    expect('snapshot-self-exact', got.ack === 5 && bad.length === 0 && back.phys.groundT === 0.375 && back.lastDamager === 1 && back.special === 2, `${Object.keys(vals).length + 3} fields round-trip${bad.length ? `, wrong: ${bad.join(' ')}` : ''}`);
  }
}

expect('name-filter', cleanName('xXfuckXx') === 'Player' && cleanName('Grapes') === 'Grapes' && cleanName('  Jared  ') === 'Jared', 'blocklist on, false positives off');
{
  const names = allNames();
  const bad = names.filter((n) => cleanName(n) !== n);
  const sample = Array.from({ length: 2000 }, () => randomName());
  expect('generated-names', bad.length === 0 && sample.every((n) => n.length <= 20 && cleanName(n) === n), `${names.length} combinations, ${bad.length} rejected by the name filter (${bad.slice(0, 3).join(', ')}), e.g. ${sample.slice(0, 4).join(' / ')}`);
}

// ---------- arena types ----------
{
  const bad: string[] = [];
  for (const kind of ARENAS) for (const online of [false, true]) for (let k = 1; k <= 12; k++) {
    const w = generateWorld(k * 6007, online, true, kind), g = w.grid!;
    const decks = Array.from(g.deck).filter((h) => h > 0).length;
    const top = Array.from(g.h).some((h, i) => g.type[i] === C.Platform && h === 6);
    const shaped = kind === 'flat' ? decks === 0 : kind === 'corkscrew' ? top : decks > 0;
    if (w.arena !== kind || !validateGrid(g) || !shaped || g.n !== (online ? 34 : 22)) bad.push(`${kind}/${online ? 'online' : 'solo'}#${k}`);
  }
  expect('arena-types', bad.length === 0, bad.length ? `bad: ${bad.slice(0, 5).join(' ')}` : 'flat, split level, corkscrew, pipes: all built, all reachable');
  const r1 = generateWorld(99, true), r2 = generateWorld(99, true);
  expect('arena-random-agrees', r1.arena === r2.arena && r1.boxes.length === r2.boxes.length, `seed 99 -> ${r1.arena} on both machines`);

  // gas on the upper level stays up there, and pours off its open edges onto the floor below
  const sw = generateWorld(31, true, true, 'split'), sg = sw.grid!;
  const ssim = createSim(sw, 1), f = ssim.field!;
  const N = sg.n * sg.n;
  let inner = -1, edge = -1, ex = 0, ez = 0;
  for (let i = 0; i < N; i++) {
    if (!(sg.deck[i] > 0)) continue;
    const x = i % sg.n, z = (i / sg.n) | 0;
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => { const xx = x + dx, zz = z + dz; return xx >= 0 && zz >= 0 && xx < sg.n && zz < sg.n && sg.deck[zz * sg.n + xx] > 0; });
    if (nb.length === 4 && inner < 0) inner = i;
    if (nb.length === 3 && edge < 0) { edge = i; const [mx, mz] = [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([dx, dz]) => !nb.some(([a, b]) => a === dx && b === dz))!; ex = mx; ez = mz; }
  }
  const ic = cellCenter(sg, inner);
  deposit(f, ic.x, DECK_H + 0.5, ic.z, 3, 0);
  for (let i = 0; i < Math.round(1 / DT); i++) stepField(f, DT);
  const gsm = { d: 0, top: 0, surf: 0, owner: -1 };
  const up = sampleField(f, ic.x, DECK_H, ic.z, gsm).d, below = sampleField(f, ic.x, 0, ic.z, gsm).d;
  expect('deck-gas-stays-up', up > 0.15 && below === 0, `deck ${up.toFixed(2)}, floor under it ${below.toFixed(2)}`);
  clearField(f);
  const ec = cellCenter(sg, edge);
  for (let i = 0; i < Math.round(2 / DT); i++) { if (i < 30) deposit(f, ec.x, DECK_H + 0.5, ec.z, 0.3, 0); stepField(f, DT); }
  const spilled = sampleField(f, ec.x + ex * CELL, 0, ec.z + ez * CELL, gsm).d;
  expect('deck-gas-pours-off', spilled > 0.05, `${spilled.toFixed(2)} on the floor past the deck's edge`);

  // fire stays on its level: lighting deck gas doesn't burn the floor (or anyone) under the deck, and the other way round
  {
    const lay = () => {
      clearField(f);
      ssim.players.length = 0;
      const t = addPlayer(ssim, sw, 'T', 0, false), up = addPlayer(ssim, sw, 'Up', 0, false), dn = addPlayer(ssim, sw, 'Dn', 0, false);
      place(t, ic.x + 400, 0.5, ic.z); place(up, ic.x, DECK_H + 0.5, ic.z); place(dn, ic.x, 0.5, ic.z);
      for (const p of [t, up, dn]) p.protT = 0;
      const gi = fieldIndex(f, ic.x, ic.z), di = f.n * f.n + gi;
      f.d[gi] = 1; f.owner[gi] = 0; f.d[di] = 1; f.owner[di] = 0;
      return { up, dn, gi, di };
    };
    let L2 = lay();
    ignite(ssim, 0, ic.x, DECK_H + 0.5, ic.z, []);
    const a1 = L2.up.hp < 100 && L2.dn.hp === 100 && f.d[L2.di] === 0 && f.d[L2.gi] === 1;
    const d1 = `lit on the deck: deck hp ${L2.up.hp.toFixed(0)}, floor hp ${L2.dn.hp.toFixed(0)}`;
    L2 = lay();
    ignite(ssim, 0, ic.x, 0.5, ic.z, []);
    expect('fire-respects-levels', a1 && L2.dn.hp < 100 && L2.up.hp === 100 && f.d[L2.gi] === 0 && f.d[L2.di] === 1, `${d1}; lit on the floor: deck hp ${L2.up.hp.toFixed(0)}, floor hp ${L2.dn.hp.toFixed(0)}`);
    // and it follows gas off a deck's open edge down to the floor
    clearField(f);
    const ei = fieldIndex(f, ec.x, ec.z), oi = fieldIndex(f, ec.x + ex * CELL, ec.z + ez * CELL), NN = f.n * f.n;
    const step = ex + ez * f.n;
    let c = ei; while (f.deckH[c + step] > 0) c += step; // the deck's last cell before the drop
    f.d[NN + ei] = 1; for (let k = ei; k !== c + step; k += step) f.d[NN + k] = 1;
    for (let k = c + step; ; k += step) { f.d[k] = 1; if (k === oi) break; }
    const evI: SimEvent[] = [];
    ignite(ssim, 0, ec.x, DECK_H + 0.5, ec.z, evI);
    expect('fire-pours-off-deck', f.d[oi] === 0 && f.d[NN + c] === 0, 'fire ran along the deck, off its edge and across the floor below');
  }

  // bots find their way up onto decks and towers
  let reach = 0, tries = 0;
  for (const kind of ['split', 'pipes'] as const) for (let k = 1; k <= 4; k++) {
    const w = generateWorld(k * 401, true, true, kind), g = w.grid!, Nn = g.n * g.n;
    const deckNodes: number[] = [];
    for (let i = 0; i < Nn; i++) if (g.deck[i] > 0) deckNodes.push(Nn + i);
    const goal = deckNodes[Math.floor(deckNodes.length / 2)];
    const bs = createSim(w, k), bot = addPlayer(bs, w, 'B', 0, true);
    bot.protT = 0;
    const sp = w.spawns[0];
    place(bot, sp.x, 0.6, sp.z);
    const br = createBrain(0, 1);
    const gc = nodeCenter(g, goal);
    // someone to go and get, up on the deck
    const foe = addPlayer(bs, w, 'F', 0, false);
    place(foe, gc.x, DECK_H + 0.6, gc.z);
    bs.pickups.length = 0;
    tries++;
    for (let i = 0; i < Math.round(25 / DT); i++) {
      const inp = botInput(bs, w, bot, br, DT);
      foe.protT = 9; foe.hp = 100;
      simStep(bs, [inp, null], w, DT, []);
      if (navNode(g, bot.phys.x, bot.phys.y, bot.phys.z) >= Nn) { reach++; break; }
    }
  }
  expect('bots-climb-decks', reach === tries, `${reach}/${tries} bots got up a ramp onto a deck`);

  // pipe walls keep you in
  const pw2 = generateWorld(5, true, true, 'pipes'), pg2 = pw2.grid!;
  const pc = Array.from(pg2.dwall).findIndex((w) => (w & 4) && (w & 8));
  const pcc = cellCenter(pg2, pc);
  const ps = createSim(pw2, 1), pp = addPlayer(ps, pw2, 'P', 0, false);
  place(pp, pcc.x, DECK_H + 0.6, pcc.z);
  pp.phys.vz = 14;
  for (let i = 0; i < 30; i++) simStep(ps, [still()], pw2, DT, []);
  expect('pipe-walls', Math.abs(pp.phys.z - pcc.z) < CELL / 2 && pp.phys.y > DECK_H, `shoved sideways: ${(pp.phys.z - pcc.z).toFixed(2)} m off centre, y ${pp.phys.y.toFixed(1)}`);
}

// ---------- untrusted wire values: objects that throw when coerced must be harmless ----------
{
  // (JSON a client can send: String() / Number() on these throws "Cannot convert object to primitive value")
  const evil: unknown[] = [JSON.parse('{"toString":1}'), JSON.parse('{"toString":1,"valueOf":1}'), JSON.parse('[{"valueOf":null,"toString":null}]'), null, undefined, true, [], {}];
  let threw = '';
  const safe = (label: string, f: () => unknown) => { try { f(); } catch (e) { threw ||= `${label}: ${String(e)}`; } };
  for (const v of evil) {
    safe('wireStr', () => wireStr(v)); safe('wireNum', () => wireNum(v));
    safe('cleanName', () => cleanName(v)); safe('cleanChat', () => cleanChat(v, 120)); safe('cleanCode', () => cleanCode(v));
    safe('unpackInput', () => unpackInput({ t: 'in', s: v, f: v, st: v, y: v, b: v, p: v, tg: v }));
    safe('unpackInput2', () => unpackInput({ t: 'in', s: 1, f: 0, st: 0, y: 0, b: v, p: v, tg: v }));
    safe('sanitizeConfig', () => sanitizeConfig({ mode: v, killLimit: v, timeLimit: v, rounds: v, bots: v, difficulty: v, maxPlayers: v, lowGravity: v, specials: v, hazards: v, arena: v }, defaultConfig()));
    safe('sanitizeConfigRoot', () => sanitizeConfig(v, defaultConfig()));
    safe('sanitizeFace', () => sanitizeFace({ color: v, eyes: v, eyeSpacing: v, eyeHeight: v, eyeSize: v, mouth: v, mouthHeight: v, mouthSize: v, butt: v }));
    safe('sanitizeFaceRoot', () => sanitizeFace(v));
  }
  const cfg = sanitizeConfig({ killLimit: evil[1], bots: '3', timeLimit: 240 }, defaultConfig());
  const face = sanitizeFace({ color: evil[0], eyeSize: '1.2' });
  expect('wire-hostile-values', threw === '' && cleanName(evil[0]) === 'Player' && cleanName(42) === '42' && cleanCode(evil[1]) === ''
    && cfg.killLimit === defaultConfig().killLimit && cfg.bots === 3 && cfg.timeLimit === 240 && face.color === DEFAULT_FACE.color && face.eyeSize === 1.2,
    threw || 'names, chat, codes, inputs, configs and faces all survive objects that throw on coercion; good values still read');
  const okIn = unpackInput({ s: 7, f: 1, st: 0, y: 0.5, b: 3 });
  const bad = [{ s: 1.5 }, { s: 0 }, { s: -3 }, { s: 1e308 }, { s: 'x' }, {}].map((m) => unpackInput({ f: 0, st: 0, y: 0, b: 0, ...m }));
  expect('input-seq-validated', okIn?.seq === 7 && okIn.inp.jump && okIn.inp.fart === true && bad.every((b) => b === null), 'whole positive sequence numbers only');
}

// ---------- lock-on: the server only honours a target the thrower could have locked ----------
{
  const w = generateWorld(3, true, false, 'flat');
  const throwAt = (dist: number): number => {
    const s = createSim(w, 1);
    const a = addPlayer(s, w, 'A', 0, false), b = addPlayer(s, w, 'B', 0, false);
    place(a, -dist / 2, 30, 0); place(b, dist / 2, 30, 0); // (high up: nothing in the way, nobody lands in time)
    a.special = SPECIAL_MATCH;
    simStep(s, [{ ...idle, special: true, target: b.id, pitch: 0 }, { ...idle }], w, DT, []);
    return s.shots[0]?.target ?? -99;
  };
  const near = throwAt(TUNING.special.seekRange - 1), far = throwAt(TUNING.special.seekRange * TUNING.special.lockSlack + 5);
  expect('lock-on-range', near === 1 && far === -1, `inside range: locked on ${near}; ${Math.round(TUNING.special.seekRange * TUNING.special.lockSlack + 5)} m away: ${far === -1 ? 'no lock (homes on the nearest instead)' : 'LOCKED'}`);
}

// gas over the wire as changes only: a receiver that applies every delta shows what the sender has
{
  const w = generateWorld(31, true, true, 'split');
  const f = createSim(w, 1).field!, sent = createFieldSent(f);
  const d = new Float32Array(f.d.length), owner = new Int8Array(f.d.length).fill(-1);
  const rng = mulberry32(3);
  const open = Array.from(f.solid, (s, i) => (s ? -1 : i)).filter((i) => i >= 0);
  const worst = (): number => { let m = 0; for (let i = 0; i < d.length; i++) { const sv = f.d[i] < TUNING.gas.minDensity ? 0 : Math.min(255 / 48, f.d[i]); m = Math.max(m, Math.abs(sv - d[i])); if (sv > 0 && owner[i] !== f.owner[i]) m = 9; } return m; };
  unpackField(packFieldSync(f, sent, true), d, owner);
  let bytes = 0, fullBytes = 0, err = 0;
  for (let t = 0; t < 300; t++) {
    if (t < 200 && t % 5 === 0) { const c = fieldCenter(f, open[Math.floor(rng() * open.length)]); deposit(f, c.x, 0.5, c.z, 2, t % 7); }
    stepField(f, DT);
    if (t % 4) continue;
    const b = packFieldSync(f, sent, false);
    unpackFieldDelta(b, d, owner);
    bytes += b.length; fullBytes += packField(f).length;
    err = Math.max(err, worst());
  }
  const slack = (TUNING.gas.syncStep + 0.5) / 48;
  expect('gas-delta-sync', err <= slack && bytes < fullBytes * 0.6, `receiver never off by more than ${err.toFixed(3)} (allowed ${slack.toFixed(3)}); ${bytes} bytes as changes vs ${fullBytes} as full fields`);
  // capped: no message over the cap, the biggest changes first, and it still catches up
  for (const i of open) { f.d[i] = 0.5 + rng(); f.owner[i] = i % 8; }
  let biggest = 0, rounds = 0;
  for (; rounds < 400; rounds++) {
    const b = packFieldSync(f, sent, false, 200);
    biggest = Math.max(biggest, b.length / 4);
    if (!b.length) break;
    unpackFieldDelta(b, d, owner);
  }
  expect('gas-delta-capped', biggest === 200 && rounds < 400 && worst() <= slack, `${open.length} cells changed at once: at most ${biggest} per message, caught up after ${rounds} messages`);
  // a keyframe puts right a receiver that missed messages
  d.fill(0.7); owner.fill(3);
  unpackField(packFieldSync(f, sent, true), d, owner);
  expect('gas-keyframe-heals', worst() <= 0.5 / 48 + 1e-6, `off by ${worst().toFixed(4)} after a full field`);
}

// dynamic resolution on a vsync'd display: quality comes back when the load goes, and a machine that can't
// hold full resolution settles instead of trying again every few seconds
{
  const sim = (hz: number, cost: (scale: number, t: number) => number, secs: number) => {
    const s = createRes(), period = 1000 / hz;
    let changes = 0, t = 0, slowFrames = 0, frames = 0;
    const scaleAt: number[] = [];
    while (t < secs) {
      const ms = Math.ceil(cost(s.scale, t) / period - 1e-9) * period; // vsync: whole refreshes
      t += ms / 1000;
      if (stepRes(s, ms / 1000)) changes++;
      frames++; if (ms > period * 1.5 && t > secs / 2) slowFrames++;
      scaleAt[Math.floor(t)] = s.scale;
    }
    return { s, changes, scaleAt, slow: slowFrames / frames };
  };
  // 60 Hz, a heavy 20 s (40 ms frames at full resolution), then light again
  const a = sim(60, (sc, t) => (t < 20 ? 40 * sc * sc : 9 * sc * sc), 60);
  // 144 Hz, same thing
  const b = sim(144, (sc, t) => (t < 20 ? 40 * sc * sc : 5 * sc * sc), 60);
  expect('resolution-recovers', a.scaleAt[19] < 0.85 && a.s.scale === 1 && b.scaleAt[19] < 0.85 && b.s.scale === 1,
    `60 Hz: ${a.scaleAt[19].toFixed(1)} under load, back to ${a.s.scale.toFixed(1)}; 144 Hz: ${b.scaleAt[19].toFixed(1)}, back to ${b.s.scale.toFixed(1)}`);
  // a machine that holds 60 fps at 0.8 but not above
  const c = sim(60, (sc) => (sc > 0.85 ? 30 : 12), 600);
  expect('resolution-settles', c.s.scale <= 0.9 && c.changes <= 24 && c.slow < 0.03, `10 min: ${c.changes} scale changes, ${(c.slow * 100).toFixed(1)}% slow frames in the second half, ends at ${c.s.scale.toFixed(1)}`);
  // a hidden tab's one long gap is not a slow frame
  const d = createRes();
  for (let k = 0; k < 600; k++) stepRes(d, k % 100 === 50 ? 30 : 1 / 60);
  // a machine crawling at 3 fps still gets the scale dropped
  const e = createRes();
  for (let k = 0; k < 40; k++) stepRes(e, 0.33);
  expect('resolution-drops-when-crawling', e.scale < 1, `scale ${e.scale.toFixed(1)} after 40 frames at 3 fps`);
  expect('resolution-ignores-gaps', d.scale === 1, `scale ${d.scale} after 10 s with 30 s gaps in it`);
}

// tearing a world down frees an instanced mesh's own GPU buffers (per-instance matrices), not just its geometry
{
  const g = new THREE.Group();
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 4);
  const plain = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  g.add(inst, plain);
  const freed: string[] = [];
  inst.addEventListener('dispose', () => freed.push('instances'));
  inst.geometry.addEventListener('dispose', () => freed.push('geometry'));
  plain.geometry.addEventListener('dispose', () => freed.push('geometry'));
  (plain.material as THREE.Material).addEventListener('dispose', () => freed.push('material'));
  disposeGroup(g);
  expect('world-teardown-frees-instances', freed.includes('instances') && freed.filter((f) => f === 'geometry').length === 2 && freed.includes('material'), `freed: ${freed.join(', ')}`);
}

// gamepad: sticks, triggers, presses, menu steps
{
  const mk = (axes: number[], down: number[] = [], analog: Record<number, number> = {}) => ({ axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), value: analog[i] ?? (down.includes(i) ? 1 : 0) })) });
  const r = new PadReader();
  const rest = r.read(mk([0.1, -0.12, 0.05, 0.02]), 1 / 60);            // a worn stick resting off-centre
  const full = r.read(mk([0, -1, 1, 0]), 1 / 60), half = r.read(mk([0, -0.59, 0.59, 0]), 1 / 60);
  const [dx, dy] = stick(0.7071, 0.7071);
  expect('pad-sticks', !rest.used && rest.moveX === 0 && rest.lookX === 0 && full.moveY === 1 && full.lookX === 1 && Math.abs(half.moveY - 0.5) < 0.01 && Math.abs(half.lookX - 0.25) < 0.01 && Math.abs(Math.hypot(dx, dy) - 1) < 0.01,
    `resting stick ignored; full = ${full.moveY}/${full.lookX}; half stick moves ${half.moveY.toFixed(2)}, looks ${half.lookX.toFixed(2)} (fine aim)`);
  const p1 = r.read(mk([0, 0, 0, 0], [PAD.A, PAD.X], { [PAD.RT]: 0.8, [PAD.LT]: 0.2 }), 1 / 60);
  const p2 = r.read(mk([0, 0, 0, 0], [PAD.A, PAD.X], { [PAD.RT]: 0.8, [PAD.LT]: 0.9 }), 1 / 60);
  const p3 = r.read(mk([0, 0, 0, 0], [PAD.A], { [PAD.LT]: 0.9 }), 1 / 60);
  expect('pad-buttons', p1.jump && p1.turd && p1.fart && !p1.mega && p1.accept && p2.jump && !p2.turd && !p2.accept && p2.mega && p2.fart && !p3.mega && !p3.fart,
    'A held = jump; X, LT fire once per press; RT holds; a trigger counts from a third of its travel');
  // menus: one step per press, repeats when held, and the same press never both pauses and resumes
  const n = new PadReader();
  let steps = 0;
  for (let k = 0; k < 60; k++) steps += n.read(mk([0, 0, 0, 0], [PAD.DOWN]), 1 / 60).navY;
  const tap = n.read(mk([0, 0, 0, 0]), 1 / 60).navY + n.read(mk([0, 0.9, 0, 0]), 1 / 60).navY + n.read(mk([0, 0.9, 0, 0]), 1 / 60).navY;
  expect('pad-menu-steps', steps >= 4 && steps <= 7 && tap === 1, `held a second: ${steps} steps; a stick flick: ${tap}`);
  // the highlight goes to the nearest control in that direction
  const rects = [{ x: 100, y: 0, w: 200, h: 40 }, { x: 100, y: 60, w: 200, h: 40 }, { x: 100, y: 120, w: 90, h: 40 }, { x: 210, y: 120, w: 90, h: 40 }, { x: 500, y: 60, w: 80, h: 40 }];
  expect('pad-menu-focus', pickNext(rects, 0, 0, 1) === 1 && pickNext(rects, 1, 0, 1) === 2 && pickNext(rects, 2, 1, 0) === 3 && pickNext(rects, 3, 0, -1) === 1 && pickNext(rects, 1, 1, 0) === 4 && pickNext(rects, 0, 0, -1) === 0 && pickNext(rects, -1, 0, 1) === 0,
    'down a column, across a row, back up, over to a side button; nothing above the top one');
}

// key bindings: saved ones are checked, a key is only ever on one action, nothing is left unbound
{
  const b = cleanBinds({ forward: 'ArrowUp', back: 'ArrowDown', jump: 'Escape', turd: 'KeyE', special: 42, bogus: 'KeyZ' });
  const all = Object.values(b);
  const ok1 = b.forward === 'ArrowUp' && b.back === 'ArrowDown' && b.jump === 'Space' && b.turd === 'KeyE' && new Set(all).size === all.length && all.every((k) => typeof k === 'string' && k.length > 0) && !('bogus' in b);
  const c = { ...DEFAULT_BINDS };
  const swapped = rebind(c, 'jump', 'KeyQ'), refused = !rebind(c, 'jump', 'Escape');
  expect('key-bindings', ok1 && swapped && refused && c.jump === 'KeyQ' && c.turd === 'Space' && JSON.stringify(cleanBinds(null)) === JSON.stringify(DEFAULT_BINDS) && keyName('KeyW') === 'W' && keyName('ShiftLeft') === 'L Shift' && keyName('ArrowUp') === 'Up',
    `bad saves fall back (special on ${b.special}); binding a key in use swaps the two; Escape can't be bound`);
}

// ---------- fart bar: no endless boost from holding the button ----------
{
  const fs = createSim(arenaW, 1);
  const p = addPlayer(fs, arenaW, 'F', 0, false);
  place(p, L[2].x, 1, L[2].z);
  p.bar = 100;
  const hold = { ...still(), fart: true };
  ticks(fs, arenaW, [hold], TUNING.fart.drainTime + 0.2);
  let fartTicks = 0;
  for (let i = 0; i < 90; i++) { simStep(fs, [hold], arenaW, DT, []); if (p.farting) fartTicks++; }
  expect('fart-hold-runs-dry', p.bar === 0 && fartTicks === 0, `held 3 s past empty: bar ${p.bar.toFixed(1)}, farting on ${fartTicks} of 90 ticks (it was every other tick)`);
  // let go: it refills. A short breath is not enough to start again; a longer one is, and that fart runs to empty
  const need = TUNING.fart.minStart / (100 / TUNING.fart.chargeTime);
  ticks(fs, arenaW, [still()], need * 0.5);
  simStep(fs, [hold], arenaW, DT, []);
  const early = p.farting, barEarly = p.bar;
  ticks(fs, arenaW, [still()], need * 0.6);
  simStep(fs, [hold], arenaW, DT, []);
  const later = p.farting;
  let ran = 0;
  while (p.farting && ran < 200) { simStep(fs, [hold], arenaW, DT, []); ran++; }
  expect('fart-needs-a-breath', !early && later && p.bar === 0 && ran > 5,
    `after ${(need * 0.5).toFixed(2)} s off (bar ${barEarly.toFixed(0)}): no fart; after ${(need * 1.1).toFixed(2)} s: farts, for ${ran} ticks down to empty`);
  // rapid tapping gets no more out of the bar than its charge rate allows, and every burst starts above the line
  p.bar = 0; (p as { farting: boolean }).farting = false;
  let tapTicks = 0, starts = 0, lowStarts = 0;
  for (let i = 0; i < 300; i++) {
    const was = p.farting, before = p.bar;
    simStep(fs, [i % 4 < 2 ? hold : still()], arenaW, DT, []);
    if (p.farting) tapTicks++;
    if (p.farting && !was) { starts++; if (before < TUNING.fart.minStart) lowStarts++; }
  }
  const cap = 300 * TUNING.fart.drainTime / (TUNING.fart.drainTime + TUNING.fart.chargeTime);
  expect('fart-tapping', starts > 0 && lowStarts === 0 && tapTicks <= cap,
    `tapping 7 times a second from empty for 10 s: ${starts} bursts, ${lowStarts} started below ${TUNING.fart.minStart}, farting on ${tapTicks} of 300 ticks (charge rate allows ${cap.toFixed(0)})`);
}

// ---------- pickups: what each one does ----------
{
  const ps = createSim(arenaW, 1);
  const p = addPlayer(ps, arenaW, 'P', 0, false);
  const q = addPlayer(ps, arenaW, 'Q', 0, false);
  p.hp = 30;
  applyPickup(ps, p, 'pill');
  const healed = p.hp;
  applyPickup(ps, p, 'prune'); applyPickup(ps, p, 'fresh'); applyPickup(ps, p, 'egg');
  expect('pickup-values', healed === 80 && p.pruneT === 10 && p.freshT === 8 && p.eggT === 12 && TUNING.pickups.eggMul === 1.5,
    `first-aid 30 -> ${healed} HP, prune juice ${p.pruneT} s, air freshener ${p.freshT} s, egg x${TUNING.pickups.eggMul} for ${p.eggT} s`);
  // chili: megas throw people farther
  const blast = (chili: boolean): number => {
    place(p, L[1].x, 1, L[1].z); place(q, L[1].x, 1, L[1].z + 3);
    q.hp = 100; q.phys.vx = q.phys.vy = q.phys.vz = 0; p.phys.vx = p.phys.vy = p.phys.vz = 0;
    p.bar = 100; p.eggT = 0; p.chiliT = chili ? 5 : 0; q.protT = 0; q.stunT = 0;
    simStep(ps, [{ ...still(), mega: true }, still()], arenaW, DT, []);
    return Math.hypot(q.phys.vx, q.phys.vz);
  };
  const plain = blast(false), hot = blast(true);
  expect('chili-mega', Math.abs(hot / plain - TUNING.pickups.chiliMegaMul) < 0.05, `victim leaves at ${plain.toFixed(1)} m/s, with chili ${hot.toFixed(1)} m/s (x${(hot / plain).toFixed(2)})`);
}

console.log('ALL PASS');
