// Things a sphere leaves behind: gas puffs and turds.

import { TUNING } from '../tuning';
import { groundHeightAt } from '../physics';
import { pointInBox, type World } from '../world';
import { SLIP_FALL, SLIP_NONE, SLIP_SLIDE, launchMul, sameTeam, type Puff, type Sim, type SimEvent, type SimPlayer, type Turd, TURD_CUSHION } from './types';

const F = TUNING.fart;
const PK = TUNING.pickups;
const PL = TUNING.player;
const R = PL.radius;
const T = TUNING.turd;
const SP = TUNING.special;

export function insideSolid(world: World, x: number, y: number, z: number, pad = 0): boolean {
  for (const b of world.boxes) {
    if (b.kind === 'floor') continue;
    if (pointInBox(b, x, y, z, pad)) return true;
  }
  return false;
}

// sat on a whoopee cushion: launched straight up with a tremendous noise
export function cushionLaunch(sim: Sim, p: SimPlayer, by: number, events: SimEvent[]): void {
  const C = TUNING.cushion;
  const a = (p.id * 2.39996 + sim.time * 7) % (Math.PI * 2);
  p.phys.vy = C.up * launchMul(p); p.phys.grounded = false;
  p.phys.vx = p.phys.vx * 0.3 + Math.cos(a) * C.push; p.phys.vz = p.phys.vz * 0.3 + Math.sin(a) * C.push;
  p.stunT = Math.max(p.stunT, C.stun);
  if (by !== p.id) { p.lastDamager = by; p.lastDamageT = sim.time; }
  events.push({ type: 'cushion', id: p.id, by });
  events.push({ type: 'launch', id: p.id, by });
}

export function spawnPuff(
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

// stepping on an enemy turd (server: removes it; client prediction: marks it consumed)
export function turdStep(sim: Sim, p: SimPlayer, events: SimEvent[], predict: boolean): void {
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
    if (t.kind === TURD_CUSHION) { cushionLaunch(sim, p, t.owner, events); return; }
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
export function dropTurd(sim: Sim, world: World, p: SimPlayer, owner: number, free: boolean, events: SimEvent[]): void {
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
