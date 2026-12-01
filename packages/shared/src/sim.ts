// Authoritative match simulation: players, gas, damage, mega, pickups, pits, ring, turds, hazards.
// Runs in-browser for solo, on the server for online, and per-player on the
// client for prediction (stepOnePlayer with predict=true).
// Match rules (scoring, phases, rounds) live in match.ts on top of this.
import { TUNING } from './tuning';
import { stepPlayer, createPlayer, groundHeightAt, resolveWorld, STEP_PAD, type PlayerState, type PlayerInput } from './physics';
import { C, H, CELL, cellCenter, pointInBox, segmentBlocked, type World, type V3 } from './world';
import { mulberry32 } from './rng';
import {
  createField, clearField, deposit, depositDisc, stepField, sampleField, type GasField, type GasSample,
} from './gasfield';

const F = TUNING.fart;
const M = TUNING.mega;
const HP = TUNING.hp;
const PK = TUNING.pickups;
const GAS = TUNING.gas;
const PL = TUNING.player;
const R = PL.radius;
const T = TUNING.turd;
const SP = TUNING.special;

export interface Puff {
  id: number;
  owner: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number;
  life: number;
  r0: number; r1: number;
  contactDmg: number; // 0 for mega-cloud puffs (blast already hit)
  mul: number;        // damage multiplier at emission (egg buff)
  amount: number;     // gas density it leaves in the field when it settles
  hitMask: number;    // players already contact-hit by this puff
}

export const puffRadius = (p: Puff): number => p.r0 + (p.r1 - p.r0) * Math.min(1, p.age / p.life);
export const puffStrength = (p: Puff): number => Math.max(0, 1 - p.age / p.life);

export interface Turd {
  id: number;
  owner: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  landed: boolean;
  bounced: boolean;
  kind: number;       // what it does to the next enemy who steps on it (SLIP_SLIDE / SLIP_FALL)
  life: number;
  free?: boolean;     // from a poop curse: doesn't count toward the owner's turd limit (server only)
}

export type PickupKind = 'pill' | 'egg' | 'chili' | 'bean' | 'box';
export const PICKUP_KINDS: PickupKind[] = ['pill', 'egg', 'chili', 'bean', 'box'];

// special attacks (from the ? box)
export const SPECIAL_NONE = 0, SPECIAL_MATCH = 1, SPECIAL_POOP = 2, SPECIAL_ROCKET = 3;
export const SPECIAL_NAMES = ['', 'MATCH', 'POOP STORM', 'ROCKET BUTT'];

// a thrown special: flies straight, then homes on the nearest enemy
export interface Shot {
  id: number;
  owner: number;
  kind: number;       // SPECIAL_*
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  travelled: number;
  life: number;
}

export interface Pickup {
  id: number;
  kind: PickupKind;
  x: number; y: number; z: number;
  active: boolean;
  t: number; // respawn countdown while inactive
}

export type DamageCause = 'gas' | 'mega' | 'fire';
export type DeathCause = DamageCause | 'pit' | 'edge' | 'ring' | 'turd';

export const SLIP_NONE = 0, SLIP_SLIDE = 1, SLIP_FALL = 2;

export interface SimPlayer {
  id: number;
  name: string;
  color: number;
  isBot: boolean;
  gone: boolean;      // empty slot (player left)
  team: number;       // -1 none, 0 red, 1 blue
  phys: PlayerState;
  hp: number;
  bar: number;        // 0..100
  alive: boolean;
  respawnT: number;
  protT: number;      // spawn protection left
  farting: boolean;   // emitting this tick
  fartAcc: number;
  megaReqT: number;   // s since mega requested; -1 = none
  stunT: number;      // no move control while > 0
  contactTokens: number;
  eggT: number;       // buff time left
  chiliT: number;
  lastDamager: number;
  lastDamageT: number;
  lastCause: DamageCause;
  kills: number;
  deaths: number;
  dmgDealt: number;
  streak: number;
  bestStreak: number;
  pitKills: number;
  turdCd: number;     // s until the next turd
  slipT: number;      // s left slipping
  slipKind: number;   // SLIP_NONE / SLIP_SLIDE / SLIP_FALL
  lastSlipT: number;  // sim time of the last slip (pit kill attribution)
  hitEvT: number;     // sim time of the last 'hit' event from standing in gas (throttle)
  special: number;    // held special attack (SPECIAL_*)
  rocketT: number;    // s left of uncontrollable triple-thrust farting
  poopT: number;      // s left of uncontrollable pooping
  poopAcc: number;
  curseBy: number;    // who threw the curse (kill credit, turd ownership)
}

export type SimEvent =
  | { type: 'puff'; id: number }
  | { type: 'mega'; id: number; x: number; y: number; z: number }
  | { type: 'hit'; id: number; by: number; cause: DamageCause }
  | { type: 'death'; id: number; by: number; cause: DeathCause }
  | { type: 'respawn'; id: number }
  | { type: 'jump'; id: number }
  | { type: 'land'; id: number; impact: number }
  | { type: 'bump'; id: number; axis: 'x' | 'z'; strength: number }
  | { type: 'check'; id: number; by: number; strength: number }
  | { type: 'pad'; id: number }
  | { type: 'pickup'; id: number; kind: PickupKind; special?: number }
  | { type: 'special'; id: number; kind: number }                                   // thrown
  | { type: 'curse'; id: number; by: number; kind: number }                         // poop / rocket landed on id
  | { type: 'ignite'; id: number; x: number; y: number; z: number; cells: number[] } // id = who lit it
  | { type: 'turd'; id: number }
  | { type: 'slip'; id: number; kind: number; by: number }
  | { type: 'announce'; id: -1; text: string; big: boolean; who?: number[] };

export interface Sim {
  players: SimPlayer[];
  puffs: Puff[];
  pickups: Pickup[];
  turds: Turd[];
  shots: Shot[];
  nextShotId: number;
  nextTurdId: number;
  nextPuffId: number;
  time: number;
  rng: () => number;
  pickupCells: number[]; // grid cells eligible for pickups
  respawn: boolean;      // false in Last Sphere Standing rounds
  ring: number;          // stench ring safe radius; <= 0 = no ring
  gscale: number;        // gravity multiplier (low gravity mutator)
  specials?: boolean;    // false: ? boxes stay away (host toggle)
  field: GasField | null;
  // client prediction only: turds to collide with (server's), and ones we already stepped on
  hazardTurds?: Turd[];
  consumedTurds?: Set<number>;
}

export const sameTeam = (a: SimPlayer, b: SimPlayer): boolean => a.team >= 0 && a.team === b.team;

function pickupCellsOf(world: World): number[] {
  const out: number[] = [];
  const g = world.grid;
  if (g) {
    for (let i = 0; i < g.n * g.n; i++) {
      if ((g.type[i] === C.Floor || g.type[i] === C.Platform) && g.haz[i] === H.None) out.push(i);
    }
  }
  return out;
}

export function createSim(world: World, seed: number): Sim {
  return {
    players: [], puffs: [], pickups: [], turds: [], shots: [], nextShotId: 1,
    nextTurdId: 1, nextPuffId: 1, time: 0,
    rng: mulberry32(seed ^ 0x5eed),
    pickupCells: pickupCellsOf(world),
    respawn: true,
    ring: 0,
    gscale: 1,
    field: createField(world),
  };
}

export function blankPlayer(id: number, name: string, color: number, isBot: boolean): SimPlayer {
  return {
    id, name, color, isBot, gone: false, team: -1,
    phys: createPlayer(0, 1, 0),
    hp: HP.max, bar: HP.respawnBar,
    alive: true, respawnT: 0, protT: 0,
    farting: false, fartAcc: F.puffInterval,
    megaReqT: -1, stunT: 0,
    contactTokens: F.contactBurst,
    eggT: 0, chiliT: 0,
    lastDamager: -1, lastDamageT: -1e9, lastCause: 'gas',
    kills: 0, deaths: 0, dmgDealt: 0, streak: 0, bestStreak: 0, pitKills: 0,
    turdCd: 0, slipT: 0, slipKind: SLIP_NONE, lastSlipT: -1e9, hitEvT: -1e9,
    special: SPECIAL_NONE, rocketT: 0, poopT: 0, poopAcc: 0, curseBy: -1,
  };
}

export function addPlayer(sim: Sim, world: World, name: string, color: number, isBot: boolean): SimPlayer {
  const id = sim.players.length;
  const p = blankPlayer(id, name, color, isBot);
  const sp = world.spawns[id % world.spawns.length];
  p.phys = createPlayer(sp.x, sp.y, sp.z);
  p.phys.yaw = Math.atan2(sp.x, sp.z); // face arena center
  sim.players.push(p);
  return p;
}

export function resetStats(p: SimPlayer): void {
  p.kills = 0; p.deaths = 0; p.dmgDealt = 0; p.streak = 0; p.bestStreak = 0; p.pitKills = 0;
}

// Reuse a slot for a new occupant. They appear at a safe spawn on the next tick (if respawns are on).
export function resetSlot(p: SimPlayer, name: string, color: number, isBot: boolean): void {
  p.name = name; p.color = color; p.isBot = isBot;
  p.gone = false;
  p.team = -1;
  p.alive = false;
  p.respawnT = 0.05;
  p.hp = HP.max;
  p.farting = false;
  p.eggT = 0; p.chiliT = 0;
  p.lastDamager = -1; p.lastDamageT = -1e9;
  p.turdCd = 0; p.slipT = 0; p.slipKind = SLIP_NONE;
  p.special = SPECIAL_NONE; p.rocketT = 0; p.poopT = 0;
  resetStats(p);
}

export function removeFromPlay(p: SimPlayer): void {
  p.gone = true;
  p.alive = false;
  p.farting = false;
}

// A player left: their puffs, turds and settled gas go with them (the slot may be reused).
export function clearOwned(sim: Sim, id: number): void {
  for (let k = sim.puffs.length - 1; k >= 0; k--) if (sim.puffs[k].owner === id) sim.puffs.splice(k, 1);
  for (let k = sim.turds.length - 1; k >= 0; k--) if (sim.turds[k].owner === id) sim.turds.splice(k, 1);
  for (let k = sim.shots.length - 1; k >= 0; k--) if (sim.shots[k].owner === id) sim.shots.splice(k, 1);
  const f = sim.field;
  if (f) for (let i = 0; i < f.owner.length; i++) if (f.owner[i] === id) { f.owner[i] = -1; f.d[i] = 0; }
  for (const p of sim.players) if (p.lastDamager === id) p.lastDamager = -1;
}

// Counts scale with playerCount, rounded up to even so pickups can alternate map halves (fair for teams).
export function initPickups(sim: Sim, world: World, playerCount = sim.players.length): void {
  if (!world.grid || sim.pickupCells.length === 0) return;
  const scale = Math.min(1, playerCount / 10);
  let id = 0;
  for (const kind of PICKUP_KINDS) {
    let count = Math.max(1, Math.round(PK.counts[kind] * scale));
    if (count % 2) count++;
    for (let k = 0; k < count; k++) {
      const pk: Pickup = { id: id++, kind, x: 0, y: 0, z: 0, active: false, t: 0 };
      placePickup(sim, world, pk);
      sim.pickups.push(pk);
    }
  }
}

// After a map change: same pickup list, new spots, fresh gas field.
export function resetWorld(sim: Sim, world: World): void {
  sim.pickupCells = pickupCellsOf(world);
  sim.field = createField(world);
  sim.puffs.length = 0;
  sim.turds.length = 0;
  sim.shots.length = 0;
  for (const pk of sim.pickups) pk.active = false;
  for (const pk of sim.pickups) placePickup(sim, world, pk);
}

function placePickup(sim: Sim, world: World, pk: Pickup): boolean {
  const g = world.grid;
  const cells = sim.pickupCells;
  if (!g || cells.length === 0) { pk.active = false; pk.t = 1; return false; }
  const side = pk.id % 2 === 0 ? -1 : 1; // even ids left half, odd ids right half
  for (let tries = 0; tries < 60; tries++) {
    const c = cells[Math.floor(sim.rng() * cells.length)];
    const p = cellCenter(g, c);
    if (tries < 45 && Math.sign(p.x) !== side) continue;
    let ok = true;
    for (const pl of sim.players) {
      if (pl.alive && Math.hypot(pl.phys.x - p.x, pl.phys.z - p.z) < PK.minPlayerDist) { ok = false; break; }
    }
    if (ok) {
      // spread out: keep clear of other pickups (relaxed if the map is too tight)
      const apart = tries < 30 ? PK.minApart : CELL;
      for (const o of sim.pickups) {
        if (o !== pk && o.active && Math.hypot(o.x - p.x, o.z - p.z) < apart) { ok = false; break; }
      }
    }
    if (!ok) continue;
    pk.x = p.x; pk.z = p.z;
    pk.y = (g.type[c] === C.Platform ? g.h[c] : 0) + 0.55;
    pk.active = true;
    return true;
  }
  pk.active = false;
  pk.t = 0.5; // try again soon
  return false;
}

function insideSolid(world: World, x: number, y: number, z: number, pad = 0): boolean {
  for (const b of world.boxes) {
    if (b.kind === 'floor') continue;
    if (pointInBox(b, x, y, z, pad)) return true;
  }
  return false;
}

function spawnPuff(
  sim: Sim, owner: SimPlayer,
  x: number, y: number, z: number,
  vx: number, vy: number, vz: number,
  contactDmg: number, amount: number,
): void {
  const mul = owner.eggT > 0 ? PK.eggMul : 1;
  sim.puffs.push({
    id: sim.nextPuffId++, owner: owner.id,
    x, y, z, vx, vy, vz,
    age: 0, life: F.puffLife, r0: F.puffR0, r1: F.puffR1, contactDmg,
    mul, amount: amount * mul,
    hitMask: 0,
  });
  if (sim.puffs.length > F.maxPuffs) sim.puffs.shift();
}

// Fly, stop at walls, settle. Deterministic, shared with clients (they render, the server deposits).
export function stepPuffs(puffs: Puff[], dt: number, world: World | null, onSettle?: (pf: Puff) => void): void {
  const damp = Math.exp(-F.puffDamp * dt);
  for (let k = puffs.length - 1; k >= 0; k--) {
    const pf = puffs[k];
    pf.age += dt;
    const speed = Math.hypot(pf.vx, pf.vy, pf.vz);
    if (pf.age >= pf.life || (pf.age > 0.4 && speed < F.puffSettleSpeed)) {
      onSettle?.(pf);
      puffs.splice(k, 1);
      continue;
    }
    pf.vx *= damp; pf.vy *= damp; pf.vz *= damp;
    pf.vy += 0.25 * dt;
    const px = pf.x, pz = pf.z;
    pf.x += pf.vx * dt; pf.y += pf.vy * dt; pf.z += pf.vz * dt;
    if (world && insideSolid(world, pf.x, pf.y, pf.z)) {
      // gas can't pass through walls: stop sideways, let it settle here
      pf.x = px; pf.z = pz;
      pf.vx = 0; pf.vz = 0;
    }
    if (pf.y < 0.2 && pf.y > -0.5) { pf.y = 0.2; if (pf.vy < 0) pf.vy = 0; }
  }
}

// Fly, bounce off walls, land on whatever is below. Deterministic.
export function stepTurds(turds: Turd[], world: World, dt: number, gscale = 1): void {
  for (let k = turds.length - 1; k >= 0; k--) {
    const t = turds[k];
    t.life -= dt;
    if (t.life <= 0) { turds.splice(k, 1); continue; }
    if (t.landed) continue;
    t.vy -= T.gravity * gscale * dt;
    const px = t.x, py = t.y, pz = t.z;
    t.x += t.vx * dt; t.y += t.vy * dt; t.z += t.vz * dt;
    for (const b of world.boxes) {
      if (b.kind === 'floor' || !pointInBox(b, t.x, t.y, t.z, T.radius * 0.5)) continue;
      if (py - T.radius >= b.max.y - 0.05) {
        t.y = b.max.y + T.radius * 0.6; // came from above: land on top
        t.vx = t.vy = t.vz = 0;
        t.landed = true;
      } else {
        t.x = px; t.z = pz; // hit a side: bounce back
        t.vx *= -0.35; t.vz *= -0.35;
      }
      break;
    }
    if (t.landed) continue;
    const g = groundHeightAt(world, t.x, t.z, t.y + 0.4);
    if (Number.isFinite(g) && g > -0.5 && t.y - T.radius <= g) {
      t.y = g + T.radius * 0.6;
      if (!t.bounced && t.vy < -4) {
        t.vy = -t.vy * 0.28; // one little bounce
        t.vx *= 0.5; t.vz *= 0.5;
        t.bounced = true;
      } else {
        t.vx = t.vy = t.vz = 0;
        t.landed = true;
      }
    }
    if (t.y < -6) turds.splice(k, 1); // fell in a pit
  }
}

function kill(sim: Sim, t: SimPlayer, cause: DeathCause, events: SimEvent[]): void {
  if (cause === 'pit' && sim.time - t.lastSlipT < T.pitCredit) cause = 'turd';
  t.hp = 0;
  t.slipT = 0; t.slipKind = SLIP_NONE;
  t.alive = false;
  t.respawnT = HP.respawnTime;
  t.farting = false;
  t.eggT = 0; t.chiliT = 0;
  t.special = SPECIAL_NONE; t.rocketT = 0; t.poopT = 0;
  t.streak = 0;
  const recent = sim.time - t.lastDamageT <= HP.killCreditWindow;
  const by = recent && t.lastDamager !== t.id ? t.lastDamager : -1;
  t.deaths++;
  const k = by >= 0 ? sim.players[by] : undefined;
  if (k && !k.gone) {
    k.kills++;
    k.streak++;
    k.bestStreak = Math.max(k.bestStreak, k.streak);
    if (cause === 'pit' || cause === 'edge' || cause === 'turd') k.pitKills++;
  }
  events.push({ type: 'death', id: t.id, by: k && !k.gone ? by : -1, cause });
}

function applyDamage(
  sim: Sim, target: SimPlayer, by: number, dmg: number,
  cause: DamageCause, events: SimEvent[], dot = false,
): void {
  if (!target.alive || dmg <= 0 || target.protT > 0) return;
  const src = by >= 0 ? sim.players[by] : undefined;
  if (src && src !== target) {
    if (sameTeam(src, target)) return; // no friendly fire
    src.dmgDealt += Math.min(dmg, target.hp);
  }
  target.hp -= dmg;
  target.lastDamager = by;
  target.lastDamageT = sim.time;
  target.lastCause = cause;
  // damage over time would fire this every tick: one event per hitEventEvery is plenty
  if (!dot || sim.time - target.hitEvT >= TUNING.net.hitEventEvery) {
    if (dot) target.hitEvT = sim.time;
    events.push({ type: 'hit', id: target.id, by, cause });
  }
  if (target.hp <= 0) kill(sim, target, cause, events);
}

const teamSide = (p: SimPlayer) => (p.team === 0 ? -1 : p.team === 1 ? 1 : 0);
const scratchSample: GasSample = { d: 0, top: 0, surf: 0, owner: -1 };

// Respawn point: own side (teams), farthest from living enemies, clear of gas.
function pickSpawn(sim: Sim, world: World, me: SimPlayer): V3 {
  let best = world.spawns[0], bestScore = -Infinity;
  const side = teamSide(me);
  for (const sp of world.spawns) {
    const gassy = sim.field ? sampleField(sim.field, sp.x, sp.z, scratchSample).d > HP.spawnGasClear : false;
    let md = 1e9;
    for (const o of sim.players) {
      if (o === me || !o.alive || sameTeam(o, me)) continue;
      md = Math.min(md, Math.hypot(o.phys.x - sp.x, o.phys.z - sp.z));
    }
    const wrongSide = side !== 0 && Math.sign(sp.x) !== side;
    const score = md - (gassy ? 1000 : 0) - (wrongSide ? 500 : 0) + sim.rng() * 0.5;
    if (score > bestScore) { bestScore = score; best = sp; }
  }
  return best;
}

function placeAt(p: SimPlayer, sp: V3, events: SimEvent[]): void {
  p.phys = createPlayer(sp.x, sp.y, sp.z);
  p.phys.yaw = Math.atan2(sp.x, sp.z);
  p.hp = HP.max;
  p.bar = HP.respawnBar;
  p.alive = true;
  p.respawnT = 0;
  p.protT = HP.spawnProtect;
  p.stunT = 0;
  p.megaReqT = -1;
  p.fartAcc = F.puffInterval;
  p.eggT = 0; p.chiliT = 0;
  p.farting = false;
  p.lastDamager = -1;
  p.slipT = 0; p.slipKind = SLIP_NONE;
  p.rocketT = 0; p.poopT = 0;
  events.push({ type: 'respawn', id: p.id });
}

// Put every player on a distinct spawn (match / round start). Teams spawn on their own half.
export function spawnAll(sim: Sim, world: World, events: SimEvent[]): void {
  const used: V3[] = [];
  for (const p of sim.players) {
    if (p.gone) continue;
    const side = teamSide(p);
    let best = world.spawns[0], bestScore = -Infinity;
    for (const sp of world.spawns) {
      if (used.includes(sp)) continue;
      let md = 1e3;
      for (const u of used) md = Math.min(md, Math.hypot(u.x - sp.x, u.z - sp.z));
      const score = md - (side !== 0 && Math.sign(sp.x) !== side ? 500 : 0);
      if (score > bestScore) { bestScore = score; best = sp; }
    }
    used.push(best);
    placeAt(p, best, events);
  }
}

export function clearGas(sim: Sim): void {
  sim.puffs.length = 0;
  sim.turds.length = 0;
  sim.shots.length = 0;
  if (sim.field) clearField(sim.field);
}

// stepping on an enemy turd (server: removes it; client prediction: marks it consumed)
function turdStep(sim: Sim, p: SimPlayer, events: SimEvent[], predict: boolean): void {
  if (p.slipKind !== SLIP_NONE || !p.phys.grounded || p.protT > 0) return;
  const list = sim.hazardTurds ?? sim.turds;
  for (let k = list.length - 1; k >= 0; k--) {
    const t = list[k];
    if (!t.landed || t.owner === p.id || sim.consumedTurds?.has(t.id)) continue;
    const owner = sim.players[t.owner];
    if (owner && sameTeam(owner, p)) continue;
    if (Math.hypot(p.phys.x - t.x, p.phys.z - t.z) > T.triggerR) continue;
    if (Math.abs(p.phys.y - R - t.y) > 0.6) continue;
    if (sim.consumedTurds) sim.consumedTurds.add(t.id);
    if (!predict || !sim.consumedTurds) list.splice(k, 1);
    if (t.kind === SLIP_SLIDE) {
      let dx = p.phys.vx, dz = p.phys.vz;
      let d = Math.hypot(dx, dz);
      if (d < 0.5) { dx = -Math.sin(p.phys.yaw); dz = -Math.cos(p.phys.yaw); d = 1; }
      p.phys.vx = (dx / d) * T.slideSpeed;
      p.phys.vz = (dz / d) * T.slideSpeed;
      p.slipKind = SLIP_SLIDE;
      p.slipT = T.slideDist / T.slideSpeed;
    } else {
      p.phys.vx = 0; p.phys.vz = 0;
      p.slipKind = SLIP_FALL;
      p.slipT = T.fallTime;
    }
    p.phys.vy = T.flipHop; // feet fly out: hop for the backflip
    p.phys.grounded = false;
    p.lastSlipT = sim.time;
    p.lastDamager = t.owner;
    p.lastDamageT = sim.time;
    events.push({ type: 'slip', id: p.id, kind: p.slipKind, by: t.owner });
    return;
  }
}

// A turd pops out of p's butt. owner: who it belongs to (a poop curse makes it the thrower's).
function dropTurd(sim: Sim, world: World, p: SimPlayer, owner: number, free: boolean, events: SimEvent[]): void {
  const bx = Math.sin(p.phys.yaw), bz = Math.cos(p.phys.yaw);
  let sx = p.phys.x + bx * 0.55, sz = p.phys.z + bz * 0.55;
  if (insideSolid(world, sx, p.phys.y - 0.1, sz)) { sx = p.phys.x; sz = p.phys.z; }
  const spread = free ? (sim.rng() - 0.5) * 3 : 0;
  sim.turds.push({
    id: sim.nextTurdId++, owner,
    x: sx, y: p.phys.y - 0.1, z: sz,
    vx: bx * T.popBack + p.phys.vx * 0.3 + bz * spread, vy: T.popUp, vz: bz * T.popBack + p.phys.vz * 0.3 - bx * spread,
    landed: false, bounced: false,
    kind: sim.rng() < T.slipChance ? SLIP_SLIDE : SLIP_FALL,
    life: free ? SP.poopTurdLife : T.life,
    free,
  });
  if (!free) {
    const mine = sim.turds.filter((t) => t.owner === owner && !t.free);
    if (mine.length > T.maxPerPlayer) sim.turds.splice(sim.turds.indexOf(mine[0]), 1);
  }
  if (sim.turds.length > T.maxTotal) sim.turds.shift();
  events.push({ type: 'turd', id: p.id });
}

// Burn gas: everything within igniteR of the point catches, and fire spreads through touching gas.
// Burning gas is consumed. Hurts anyone standing in it — the thrower too (teammates are safe).
function ignite(sim: Sim, by: number, x: number, y: number, z: number, events: SimEvent[]): void {
  const f = sim.field;
  const cells: number[] = [];
  if (f) {
    const seen = new Uint8Array(f.d.length);
    const r = SP.igniteR, n = f.n;
    for (let i = 0; i < f.d.length; i++) {
      if (f.d[i] < GAS.minDensity) continue;
      const cx = f.origin + ((i % n) + 0.5) * f.cell, cz = f.origin + (((i / n) | 0) + 0.5) * f.cell;
      if ((cx - x) * (cx - x) + (cz - z) * (cz - z) <= r * r) { seen[i] = 1; cells.push(i); }
    }
    for (let q = 0; q < cells.length && cells.length < SP.maxCells; q++) {
      const i = cells[q], cx = i % n, cz = (i / n) | 0;
      for (const j of [cx > 0 ? i - 1 : -1, cx < n - 1 ? i + 1 : -1, cz > 0 ? i - n : -1, cz < n - 1 ? i + n : -1]) {
        if (j < 0 || seen[j] || f.d[j] < GAS.minDensity) continue;
        seen[j] = 1; cells.push(j);
      }
    }
    for (const p of sim.players) {
      if (!p.alive) continue;
      const cx = Math.floor((p.phys.x - f.origin) / f.cell), cz = Math.floor((p.phys.z - f.origin) / f.cell);
      if (cx < 0 || cz < 0 || cx >= n || cz >= n) continue;
      const i = cz * n + cx;
      if (!seen[i] || p.phys.y - R > f.surf[i] + f.d[i] * GAS.thickness + 0.8) continue;
      applyDamage(sim, p, by, SP.fireBase + SP.fireDense * Math.min(1.5, f.d[i]), 'fire', events);
      if (p.alive) { p.phys.vy = Math.max(p.phys.vy, 5); p.phys.grounded = false; }
    }
    for (let k = sim.puffs.length - 1; k >= 0; k--) {
      const pf = sim.puffs[k];
      const cx = Math.floor((pf.x - f.origin) / f.cell), cz = Math.floor((pf.z - f.origin) / f.cell);
      if (cx >= 0 && cz >= 0 && cx < n && cz < n && seen[cz * n + cx]) sim.puffs.splice(k, 1);
    }
    for (const i of cells) { f.d[i] = 0; f.owner[i] = -1; }
  }
  events.push({ type: 'ignite', id: by, x, y, z, cells });
}

// Thrown specials: straight for seekAfter metres, then home on the nearest enemy.
function stepShots(sim: Sim, world: World, dt: number, events: SimEvent[]): void {
  for (let k = sim.shots.length - 1; k >= 0; k--) {
    const s = sim.shots[k];
    const owner = sim.players[s.owner];
    s.life -= dt;
    if (s.travelled >= SP.seekAfter) {
      let best: SimPlayer | null = null, bd: number = SP.seekRange;
      for (const t of sim.players) {
        if (!t.alive || t.id === s.owner || (owner && sameTeam(owner, t))) continue;
        const d = Math.hypot(t.phys.x - s.x, t.phys.y - s.y, t.phys.z - s.z);
        if (d < bd) { bd = d; best = t; }
      }
      if (best) {
        const tx = (best.phys.x - s.x) / bd, ty = (best.phys.y - s.y) / bd, tz = (best.phys.z - s.z) / bd;
        const b = Math.min(1, SP.turn * dt);
        let vx = s.vx / SP.speed + (tx - s.vx / SP.speed) * b, vy = s.vy / SP.speed + (ty - s.vy / SP.speed) * b, vz = s.vz / SP.speed + (tz - s.vz / SP.speed) * b;
        const l = Math.hypot(vx, vy, vz) || 1;
        vx /= l; vy /= l; vz /= l;
        s.vx = vx * SP.speed; s.vy = vy * SP.speed; s.vz = vz * SP.speed;
      }
    }
    s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
    s.travelled += SP.speed * dt;
    const g = groundHeightAt(world, s.x, s.z, s.y + 1);
    if (Number.isFinite(g) && s.y < g + 0.3) { s.y = g + 0.3; if (s.vy < 0) s.vy = 0; } // skims the floor

    let hit: SimPlayer | null = null;
    for (const t of sim.players) {
      if (!t.alive || t.id === s.owner || (owner && sameTeam(owner, t))) continue;
      if (Math.hypot(t.phys.x - s.x, t.phys.y - s.y, t.phys.z - s.z) < R + SP.hitR) { hit = t; break; }
    }
    let blocked = false;
    if (!hit) {
      for (const b of world.boxes) {
        if (b.kind === 'floor' || b.kind === 'fence') continue;
        if (pointInBox(b, s.x, s.y, s.z)) { blocked = true; break; }
      }
    }
    if (!hit && !blocked && s.life > 0 && s.y > -8) continue;

    sim.shots.splice(k, 1);
    if (s.kind === SPECIAL_MATCH) {
      if (hit) applyDamage(sim, hit, s.owner, SP.matchHit, 'fire', events);
      ignite(sim, s.owner, s.x, s.y, s.z, events); // a match lights wherever it ends up
    } else if (hit && hit.protT <= 0) {
      hit.curseBy = s.owner;
      if (s.kind === SPECIAL_POOP) { hit.poopT = SP.poopTime; hit.poopAcc = 0; }
      else hit.rocketT = SP.rocketTime;
      events.push({ type: 'curse', id: hit.id, by: s.owner, kind: s.kind });
    }
  }
}

// One living player's tick: buffs, bar, mega, turd, movement, hazards, pit, trail puffs.
// predict=true (client-side): no damage to others, no pit death — the server decides those.
export function stepOnePlayer(
  sim: Sim, p: SimPlayer, raw: PlayerInput,
  world: World, dt: number, events: SimEvent[], predict: boolean,
): void {
  p.stunT = Math.max(0, p.stunT - dt);
  p.eggT = Math.max(0, p.eggT - dt);
  p.chiliT = Math.max(0, p.chiliT - dt);
  p.turdCd = Math.max(0, p.turdCd - dt);
  p.protT = Math.max(0, p.protT - dt);
  if (raw.fart || raw.mega || raw.turd || raw.special) p.protT = 0; // attacking ends spawn protection

  // special attack: thrown where you look (server decides; clients see it in the next snapshot)
  if (raw.special && p.special !== SPECIAL_NONE && !predict) {
    const pitch = Math.max(-1.4, Math.min(1.4, raw.pitch ?? 0));
    const cp = Math.cos(pitch);
    const dx = -Math.sin(p.phys.yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(p.phys.yaw) * cp;
    sim.shots.push({
      id: sim.nextShotId++, owner: p.id, kind: p.special,
      x: p.phys.x + dx * 0.8, y: p.phys.y + 0.25 + dy * 0.8, z: p.phys.z + dz * 0.8,
      vx: dx * SP.speed, vy: dy * SP.speed, vz: dz * SP.speed,
      travelled: 0, life: SP.life,
    });
    events.push({ type: 'special', id: p.id, kind: p.special });
    p.special = SPECIAL_NONE;
  }

  // curses
  const rocket = p.rocketT > 0;
  if (rocket) {
    p.rocketT = Math.max(0, p.rocketT - dt);
    if (p.curseBy >= 0 && !predict) { p.lastDamager = p.curseBy; p.lastDamageT = sim.time; } // their kill if it flings you off
  }
  if (p.poopT > 0) {
    p.poopT = Math.max(0, p.poopT - dt);
    if (!predict) {
      p.poopAcc += dt;
      while (p.poopAcc >= 1 / SP.poopRate) {
        p.poopAcc -= 1 / SP.poopRate;
        dropTurd(sim, world, p, p.curseBy >= 0 ? p.curseBy : p.id, true, events);
      }
    }
  }
  if (p.slipT > 0) {
    p.slipT = Math.max(0, p.slipT - dt);
    if (p.slipT === 0) p.slipKind = SLIP_NONE;
  }
  let inp: PlayerInput;
  if (p.slipKind === SLIP_SLIDE) {
    inp = { forward: 0, strafe: 0, yaw: raw.yaw, jump: false, stunned: true, slip: true };
  } else if (p.slipKind === SLIP_FALL) {
    inp = { forward: 0, strafe: 0, yaw: raw.yaw, jump: false, stunned: true };
    p.phys.vx = 0; p.phys.vz = 0;
  } else if (p.stunT > 0) {
    inp = { forward: 0, strafe: 0, yaw: raw.yaw, jump: false, stunned: true };
  } else {
    inp = raw;
  }

  // turd special: pops out of the butt, arcs to the floor
  if (raw.turd && p.turdCd <= 0 && p.slipKind === SLIP_NONE) {
    p.turdCd = T.cooldown;
    dropTurd(sim, world, p, p.id, false, events);
  }

  // mega request + input buffer. Checked BEFORE the fart drains the bar, so holding fart
  // and right-clicking on a full bar always fires the mega.
  let megaNow = false;
  if (raw.mega) p.megaReqT = 0;
  else if (p.megaReqT >= 0) p.megaReqT += dt;
  if (p.megaReqT >= 0 && p.megaReqT <= M.inputBuffer && p.bar >= 100) {
    fireMega(sim, p, world, events, predict);
    p.megaReqT = -1;
    megaNow = true;
  } else if (p.megaReqT > M.inputBuffer) {
    p.megaReqT = -1;
  }

  // fart bar
  p.farting = rocket || (!!raw.fart && p.bar > 0 && !megaNow);
  if (rocket) { /* cursed farts are free */ }
  else if (p.farting) p.bar = Math.max(0, p.bar - (100 / F.drainTime) * dt);
  else if (!megaNow) p.bar = Math.min(100, p.bar + (100 / F.chargeTime) * dt);

  // physics
  const chili = p.chiliT > 0 ? PK.chiliMul : 1;
  const wasGrounded = p.phys.grounded;
  const vyBefore = p.phys.vy, vxBefore = p.phys.vx, vzBefore = p.phys.vz;
  if (wasGrounded && inp.jump) events.push({ type: 'jump', id: p.id });
  const flags = stepPlayer(p.phys, { ...inp, fartThrust: p.farting ? F.thrustBoost * chili * (rocket ? SP.rocketMul : 1) : 0 }, world, dt, sim.gscale);
  if (flags & STEP_PAD) events.push({ type: 'pad', id: p.id });
  if (!wasGrounded && p.phys.grounded) events.push({ type: 'land', id: p.id, impact: -vyBefore });
  const dvx = Math.abs(vxBefore) - Math.abs(p.phys.vx);
  const dvz = Math.abs(vzBefore) - Math.abs(p.phys.vz);
  if (dvx > 3.5 || dvz > 3.5) {
    events.push(dvx > dvz
      ? { type: 'bump', id: p.id, axis: 'x', strength: dvx }
      : { type: 'bump', id: p.id, axis: 'z', strength: dvz });
  }

  turdStep(sim, p, events, predict);

  // pit
  if (!predict && p.phys.y < HP.pitDeathY) {
    // over the fence or through a gap: off the edge; anywhere else: a pit
    const S = world.grid ? -world.grid.origin : Infinity;
    kill(sim, p, Math.abs(p.phys.x) > S || Math.abs(p.phys.z) > S ? 'edge' : 'pit', events);
    return;
  }

  // trail puffs out the butt (never inside a wall)
  if (p.farting) {
    p.fartAcc += dt;
    while (p.fartAcc >= F.puffInterval) {
      p.fartAcc -= F.puffInterval;
      const yaw = p.phys.yaw;
      const bx = Math.sin(yaw), bz = Math.cos(yaw); // backward
      const rng = mulberry32(sim.nextPuffId * 2654435761);
      const sp = F.puffSpeed * chili;
      let x = p.phys.x + bx * F.buttOffset, z = p.phys.z + bz * F.buttOffset;
      const y = p.phys.y - 0.1;
      if (insideSolid(world, x, y, z)) { x = p.phys.x; z = p.phys.z; }
      spawnPuff(
        sim, p, x, y, z,
        p.phys.vx * F.puffInherit + bx * sp + (rng() - 0.5) * F.puffSpread,
        p.phys.vy * 0.2 + rng() * F.puffRise,
        p.phys.vz * F.puffInherit + bz * sp + (rng() - 0.5) * F.puffSpread,
        F.contactDmg, GAS.puffAmount,
      );
      events.push({ type: 'puff', id: p.id });
    }
  } else {
    p.fartAcc = F.puffInterval; // primed: first puff leaves on the same tick the fart starts
  }

  p.contactTokens = Math.min(F.contactBurst, p.contactTokens + F.contactRate * dt);
}

// sphere vs sphere: 3D push-apart, stand on heads, body-checks at speed
function playerCollisions(sim: Sim, world: World, events: SimEvent[]): void {
  const n = sim.players.length;
  for (let a = 0; a < n; a++) {
    const A = sim.players[a];
    if (!A.alive) continue;
    for (let b = a + 1; b < n; b++) {
      const B = sim.players[b];
      if (!B.alive) continue;
      let dx = B.phys.x - A.phys.x, dy = B.phys.y - A.phys.y, dz = B.phys.z - A.phys.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= 4 * R * R) continue;
      let d = Math.sqrt(d2);
      if (d < 1e-6) { dx = 1; dy = 0; dz = 0; d = 1; }
      const nx = dx / d, ny = dy / d, nz = dz / d;
      const overlap = 2 * R - Math.min(d, 2 * R);
      A.phys.x -= nx * overlap * 0.5; A.phys.y -= ny * overlap * 0.5; A.phys.z -= nz * overlap * 0.5;
      B.phys.x += nx * overlap * 0.5; B.phys.y += ny * overlap * 0.5; B.phys.z += nz * overlap * 0.5;
      // standing on someone's head
      if (ny > 0.6 && B.phys.vy < 0) { B.phys.vy = 0; B.phys.grounded = true; }
      if (ny < -0.6 && A.phys.vy < 0) { A.phys.vy = 0; A.phys.grounded = true; }

      // horizontal closing speed along the contact normal
      const hn = Math.hypot(nx, nz);
      if (hn > 0.3) {
        const ux = nx / hn, uz = nz / hn;
        const va = A.phys.vx * ux + A.phys.vz * uz;   // A moving toward B
        const vb = -(B.phys.vx * ux + B.phys.vz * uz); // B moving toward A
        const closing = va + vb;
        if (closing > PL.bodyCheckSpeed) {
          // the faster one checks the other
          const atk = va >= vb ? A : B, vic = atk === A ? B : A;
          const sx = atk === A ? ux : -ux, sz = atk === A ? uz : -uz;
          if (vic.protT <= 0) {
            const imp = PL.bodyCheckImpulse * (closing / PL.bodyCheckSpeed);
            vic.phys.vx += sx * imp; vic.phys.vz += sz * imp;
            vic.phys.vy = Math.max(vic.phys.vy, 3);
            vic.phys.grounded = false;
            vic.stunT = Math.max(vic.stunT, PL.bodyCheckStun);
            if (!sameTeam(atk, vic)) { vic.lastDamager = atk.id; vic.lastDamageT = sim.time; }
            events.push({ type: 'check', id: vic.id, by: atk.id, strength: closing });
          }
          atk.phys.vx -= sx * closing * 0.3; atk.phys.vz -= sz * closing * 0.3;
        } else if (closing > 0) {
          // soft bump: cancel the closing speed so spheres don't pass through each other
          A.phys.vx -= ux * Math.max(0, va) * 0.5; A.phys.vz -= uz * Math.max(0, va) * 0.5;
          B.phys.vx += ux * Math.max(0, vb) * 0.5; B.phys.vz += uz * Math.max(0, vb) * 0.5;
        }
      }
      // never get shoved into geometry
      resolveWorld(A.phys, world);
      resolveWorld(B.phys, world);
    }
  }
}

export function simStep(
  sim: Sim,
  inputs: (PlayerInput | null)[],
  world: World,
  dt: number,
  events: SimEvent[],
): void {
  sim.time += dt;

  // ---- players ----
  for (let i = 0; i < sim.players.length; i++) {
    const p = sim.players[i];
    if (p.gone) continue;

    if (!p.alive) {
      if (!sim.respawn) continue; // LSS: out until next round
      p.respawnT -= dt;
      if (p.respawnT <= 0) placeAt(p, pickSpawn(sim, world, p), events);
      continue;
    }

    const raw = inputs[i] ?? { forward: 0, strafe: 0, yaw: p.phys.yaw, jump: false };
    stepOnePlayer(sim, p, raw, world, dt, events, false);
  }

  playerCollisions(sim, world, events);
  stepShots(sim, world, dt, events);

  // ---- pickups ----
  for (const pk of sim.pickups) {
    if (pk.kind === 'box' && sim.specials === false) { pk.active = false; continue; }
    if (!pk.active) {
      pk.t -= dt;
      if (pk.t <= 0) placePickup(sim, world, pk);
      continue;
    }
    for (const p of sim.players) {
      if (!p.alive) continue;
      const dx = p.phys.x - pk.x, dy = p.phys.y - pk.y, dz = p.phys.z - pk.z;
      if (dx * dx + dy * dy + dz * dz > (R + PK.radius) ** 2) continue;
      if (!applyPickup(sim, p, pk.kind)) continue;
      pk.active = false;
      pk.t = PK.respawnDelay;
      events.push(pk.kind === 'box' ? { type: 'pickup', id: p.id, kind: pk.kind, special: p.special } : { type: 'pickup', id: p.id, kind: pk.kind });
      break;
    }
  }

  // ---- turds fly / land ----
  stepTurds(sim.turds, world, dt, sim.gscale);

  // ---- puffs fly, then settle into the gas field ----
  const field = sim.field;
  stepPuffs(sim.puffs, dt, world, field ? (pf) => deposit(field, pf.x, pf.z, pf.amount, pf.owner) : undefined);
  if (field) stepField(field, dt, sim.gscale);

  // ---- contact hits from fresh puffs (rate-capped) ----
  for (const t of sim.players) {
    if (!t.alive) continue;
    let contact = 0, by = -1;
    const bit = 1 << t.id;
    for (const pf of sim.puffs) {
      if (pf.contactDmg <= 0 || pf.owner === t.id || (pf.hitMask & bit) || t.contactTokens < 1) continue;
      const o = sim.players[pf.owner];
      if (o && sameTeam(o, t)) continue;
      const rad = puffRadius(pf) + R;
      const dx = t.phys.x - pf.x, dy = t.phys.y - pf.y, dz = t.phys.z - pf.z;
      if (dx * dx + dy * dy + dz * dz > rad * rad) continue;
      t.contactTokens -= 1;
      pf.hitMask |= bit;
      contact += pf.contactDmg * pf.mul;
      by = pf.owner;
    }
    if (contact > 0) applyDamage(sim, t, by, contact, 'gas', events);
  }

  // ---- lingering gas: standing in a pool hurts ----
  if (field) {
    for (const t of sim.players) {
      if (!t.alive) continue;
      const s = sampleField(field, t.phys.x, t.phys.z, scratchSample);
      if (s.d < GAS.minDensity * 2 || s.owner < 0 || s.owner === t.id) continue;
      if (t.phys.y - R > s.top) continue; // above the gas (jumping, or on a platform above a pool)
      if (t.phys.y + R < s.surf - 0.6) continue;
      const o = sim.players[s.owner];
      if (o && sameTeam(o, t)) continue;
      applyDamage(sim, t, s.owner, GAS.dps * Math.min(1.5, s.d) * dt, 'gas', events, true);
    }
  }

  // ---- stench ring: damage outside the safe radius (kill credit keeps last damager) ----
  if (sim.ring > 0) {
    for (const t of sim.players) {
      if (!t.alive || Math.hypot(t.phys.x, t.phys.z) <= sim.ring) continue;
      t.hp -= TUNING.ring.dps * dt;
      if (t.hp <= 0) kill(sim, t, 'ring', events);
    }
  }
}

// returns false if the pickup would be wasted (full hp / full bar)
function applyPickup(sim: Sim, p: SimPlayer, kind: PickupKind): boolean {
  switch (kind) {
    case 'pill':
      if (p.hp >= HP.max) return false;
      p.hp = Math.min(HP.max, p.hp + PK.pillHeal);
      return true;
    case 'bean':
      if (p.bar >= 100) return false;
      p.bar = Math.min(100, p.bar + PK.beanBar);
      return true;
    case 'box': // one special at a time
      if (p.special !== SPECIAL_NONE) return false;
      p.special = 1 + Math.floor(sim.rng() * 3);
      return true;
    case 'egg':
      p.eggT = PK.buffTime;
      return true;
    case 'chili':
      p.chiliT = PK.buffTime;
      return true;
  }
}

function fireMega(sim: Sim, p: SimPlayer, world: World, events: SimEvent[], predict: boolean): void {
  p.bar = 0;
  const px = p.phys.x, py = p.phys.y, pz = p.phys.z;
  const mul = p.eggT > 0 ? PK.eggMul : 1;
  events.push({ type: 'mega', id: p.id, x: px, y: py, z: pz });

  if (!predict) {
    for (const t of sim.players) {
      if (t.id === p.id || !t.alive || sameTeam(t, p) || t.protT > 0) continue;
      const dx = t.phys.x - px, dy = t.phys.y - py, dz = t.phys.z - pz;
      const d = Math.hypot(dx, dy, dz);
      if (d > M.radius) continue;
      if (segmentBlocked(world, px, py, pz, t.phys.x, t.phys.y, t.phys.z)) continue; // cover blocks the blast
      const k = 1 - d / M.radius;
      applyDamage(sim, t, p.id, (M.dmgEdge + (M.dmgCenter - M.dmgEdge) * k) * mul, 'mega', events);
      if (!t.alive) continue;
      const far = d > 0.01;
      const nx = far ? dx / d : 0;
      const ny = far ? dy / d + 0.5 : 1;
      const nz = far ? dz / d : 0;
      const kb = M.knockback * (0.4 + 0.6 * k);
      t.phys.vx += nx * kb;
      t.phys.vy += ny * kb * 0.5 * Math.sqrt(sim.gscale);
      t.phys.vz += nz * kb;
      t.phys.grounded = false;
      t.stunT = M.stunTime;
    }
    if (sim.field) depositDisc(sim.field, px, pz, TUNING.gas.megaCloudR, TUNING.gas.megaAmount * mul, p.id);
  }

  // self-launch: rocket-jump equivalent
  const yaw = p.phys.yaw;
  p.phys.vx += -Math.sin(yaw) * M.launchFwd;
  p.phys.vz += -Math.cos(yaw) * M.launchFwd;
  p.phys.vy = Math.max(p.phys.vy, 0) + M.launchUp * Math.sqrt(sim.gscale);
  p.phys.grounded = false;

  // visual burst (no contact damage, a little extra gas when it settles)
  const rng = mulberry32(sim.nextPuffId * 2654435761);
  for (let n = 0; n < M.cloudPuffs; n++) {
    const a = (n / M.cloudPuffs) * Math.PI * 2 + rng() * 0.4;
    const spd = 3 + rng() * 4;
    spawnPuff(
      sim, p,
      px, py + (rng() - 0.3) * 0.6, pz,
      Math.cos(a) * spd, 0.5 + rng() * 1.5, Math.sin(a) * spd,
      0, 0.08,
    );
  }
}
