// Sim lifecycle: create / reset, player slots, pickup placement and effects.

import { TUNING } from '../tuning';
import { createPlayer } from '../physics';
import { C, H, CELL, nodeCenter, type World } from '../world';
import { mulberry32 } from '../rng';
import { createField, clearField } from '../gasfield';
import { PICKUP_KINDS, SLIP_NONE, SPECIAL_NONE, type Pickup, type PickupKind, type Sim, type SimPlayer, SPECIAL_COUNT } from './types';

const F = TUNING.fart;
const HP = TUNING.hp;
const PK = TUNING.pickups;

function pickupCellsOf(world: World): number[] {
  const out: number[] = [];
  const g = world.grid;
  if (g) {
    for (let i = 0; i < g.n * g.n; i++) {
      if ((g.type[i] === C.Floor || g.type[i] === C.Platform) && g.haz[i] === H.None) out.push(i);
    }
    for (let i = 0; i < g.n * g.n; i++) if (g.deck[i] > 0) out.push(g.n * g.n + i); // up on the decks too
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
    eggT: 0, chiliT: 0, pruneT: 0, freshT: 0, corkT: 0,
    lastDamager: -1, lastDamageT: -1e9, lastCause: 'gas',
    kills: 0, deaths: 0, dmgDealt: 0, streak: 0, bestStreak: 0, pitKills: 0,
    turdCd: 0, slipT: 0, slipKind: SLIP_NONE, lastSlipT: -1e9, hitEvT: -1e9, hitAcc: 0,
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

export function placePickup(sim: Sim, world: World, pk: Pickup): boolean {
  const g = world.grid;
  const cells = sim.pickupCells;
  if (!g || cells.length === 0) { pk.active = false; pk.t = 1; return false; }
  // spread evenly: the arena is cut into zones, and a new pickup goes to (one of) the emptiest
  const Z = PK.zones, span = g.n * CELL;
  const zoneOf = (x: number, z: number) => Math.min(Z - 1, Math.max(0, Math.floor(((x - g.origin) / span) * Z)))
    + Z * Math.min(Z - 1, Math.max(0, Math.floor(((z - g.origin) / span) * Z)));
  const load = new Array<number>(Z * Z).fill(0);
  for (const o of sim.pickups) if (o !== pk && o.active) load[zoneOf(o.x, o.z)] += o.kind === pk.kind ? 3 : 1; // and not two of a kind together
  const least = Math.min(...load);
  for (let tries = 0; tries < 60; tries++) {
    const c = cells[Math.floor(sim.rng() * cells.length)];
    const p = nodeCenter(g, c);
    if (tries < 45 && load[zoneOf(p.x, p.z)] > least + (tries < 25 ? 0 : 1)) continue;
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
    const N = g.n * g.n;
    pk.y = (c >= N ? g.deck[c - N] : g.type[c] === C.Platform ? g.h[c] : 0) + 0.55;
    pk.active = true;
    return true;
  }
  pk.active = false;
  pk.t = 0.5; // try again soon
  return false;
}

export function clearGas(sim: Sim): void {
  sim.puffs.length = 0;
  sim.turds.length = 0;
  sim.shots.length = 0;
  if (sim.field) clearField(sim.field);
}

// returns false if the pickup would be wasted (full hp / full bar)
export function applyPickup(sim: Sim, p: SimPlayer, kind: PickupKind): boolean {
  switch (kind) {
    case 'pill':
      if (p.hp >= HP.max) return false;
      p.hp = Math.min(HP.max, p.hp + PK.pillHeal);
      return true;
    case 'prune':
      p.pruneT = PK.pruneTime;
      return true;
    case 'fresh':
      p.freshT = PK.freshTime;
      return true;
    case 'box': // one special at a time
      if (p.special !== SPECIAL_NONE) return false;
      p.special = 1 + Math.floor(sim.rng() * SPECIAL_COUNT);
      return true;
    case 'egg':
      p.eggT = PK.buffTime;
      return true;
    case 'chili':
      p.chiliT = PK.buffTime;
      return true;
  }
}
