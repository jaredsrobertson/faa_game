// Damage, death, spawning.

import { TUNING } from '../tuning';
import { createPlayer } from '../physics';
import type { World, V3 } from '../world';
import { sampleField, type GasSample } from '../gasfield';
import { SLIP_NONE, SPECIAL_NONE, sameTeam, type DamageCause, type DeathCause, type Sim, type SimEvent, type SimPlayer } from './types';

const F = TUNING.fart;
const HP = TUNING.hp;
const T = TUNING.turd;

export function kill(sim: Sim, t: SimPlayer, cause: DeathCause, events: SimEvent[]): void {
  if (cause === 'pit' && sim.time - t.lastSlipT < T.pitCredit) cause = 'turd';
  t.hp = 0;
  t.slipT = 0; t.slipKind = SLIP_NONE;
  t.alive = false;
  t.respawnT = HP.respawnTime;
  t.farting = false;
  t.eggT = 0; t.chiliT = 0; t.pruneT = 0; t.freshT = 0; t.corkT = 0;
  t.special = SPECIAL_NONE; t.rocketT = 0; t.poopT = 0;
  t.streak = 0;
  const recent = sim.time - t.lastDamageT <= HP.killCreditWindow;
  const by = recent && t.lastDamager !== t.id ? t.lastDamager : -1;
  t.deaths++;
  const k = by >= 0 ? sim.players[by] : undefined;
  if (k && !k.gone) {
    k.kills++;
    k.streak++;
    if (k.alive) k.bar = Math.min(100, k.bar + F.killRefund);
    k.bestStreak = Math.max(k.bestStreak, k.streak);
    if (cause === 'pit' || cause === 'edge' || cause === 'turd') k.pitKills++;
  }
  events.push({ type: 'death', id: t.id, by: k && !k.gone ? by : -1, cause });
}

export function applyDamage(
  sim: Sim, target: SimPlayer, by: number, dmg: number,
  cause: DamageCause, events: SimEvent[], dot = false,
): void {
  if (!target.alive || dmg <= 0 || target.protT > 0) return;
  if (target.freshT > 0 && (cause === 'gas' || cause === 'fire')) return; // air freshener
  const src = by >= 0 ? sim.players[by] : undefined;
  if (src && src !== target) {
    if (sameTeam(src, target)) return; // no friendly fire
    src.dmgDealt += Math.min(dmg, target.hp);
  }
  target.hp -= dmg;
  // hurting yourself (your own fire) doesn't erase whoever softened you up: they still get the kill
  if (by !== target.id) { target.lastDamager = by; target.lastDamageT = sim.time; }
  target.lastCause = cause;
  // damage over time would fire this every tick: one event per hitEventEvery is plenty
  target.hitAcc += dmg;
  if (!dot || sim.time - target.hitEvT >= TUNING.net.hitEventEvery) {
    if (dot) target.hitEvT = sim.time;
    events.push({ type: 'hit', id: target.id, by, cause, dmg: Math.round(target.hitAcc) });
    target.hitAcc = 0;
  }
  if (target.hp <= 0) kill(sim, target, cause, events);
}

const teamSide = (p: SimPlayer) => (p.team === 0 ? -1 : p.team === 1 ? 1 : 0);
export const scratchSample: GasSample = { d: 0, top: 0, surf: 0, owner: -1 };

// Respawn point: own side (teams), farthest from living enemies, clear of gas.
export function pickSpawn(sim: Sim, world: World, me: SimPlayer): V3 {
  let best = world.spawns[0], bestScore = -Infinity;
  const side = teamSide(me);
  for (const sp of world.spawns) {
    const gassy = sim.field ? sampleField(sim.field, sp.x, 0, sp.z, scratchSample).d > HP.spawnGasClear : false;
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

export function placeAt(p: SimPlayer, sp: V3, events: SimEvent[]): void {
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
  p.eggT = 0; p.chiliT = 0; p.pruneT = 0; p.freshT = 0; p.corkT = 0;
  p.farting = false;
  p.lastDamager = -1;
  p.slipT = 0; p.slipKind = SLIP_NONE;
  p.rocketT = 0; p.poopT = 0; p.poopAcc = 0; p.curseBy = -1;
  p.contactTokens = F.contactBurst;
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
