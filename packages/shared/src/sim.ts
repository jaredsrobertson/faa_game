// Authoritative match simulation: players, gas, damage, mega, pickups, pits, ring, turds, hazards.
// Runs in-browser for solo, on the server for online, and per-player on the
// client for prediction (stepOnePlayer with predict=true).
// Match rules (scoring, phases, rounds) live in match.ts on top of this.

import { TUNING } from './tuning';
import { stepPlayer, resolveWorld, STEP_PAD, type PlayerInput } from './physics';
import type { World } from './world';
import { mulberry32 } from './rng';
import { deposit, stepField, sampleField } from './gasfield';
import { fireMega, stepShots } from './sim/attacks';
import { applyDamage, kill, pickSpawn, placeAt, scratchSample } from './sim/combat';
import { dropTurd, insideSolid, spawnPuff, stepPuffs, stepTurds, turdStep } from './sim/gas';
import { applyPickup, placePickup } from './sim/setup';
import { SLIP_FALL, SLIP_NONE, SLIP_SLIDE, SPECIAL_NONE, canFart, launchMul, puffRadius, sameTeam, type Sim, type SimEvent, type SimPlayer, SPECIAL_CUSHION } from './sim/types';

const F = TUNING.fart;
const M = TUNING.mega;
const HP = TUNING.hp;
const PK = TUNING.pickups;
const GAS = TUNING.gas;
const PL = TUNING.player;
const R = PL.radius;
const T = TUNING.turd;
const SP = TUNING.special;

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
    let dx = -Math.sin(p.phys.yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(p.phys.yaw) * cp;
    // locked on: thrown at them (a little lob), and it hunts only them
    const tg = sim.players[raw.target ?? -1];
    const inReach = !!tg && Math.hypot(tg.phys.x - p.phys.x, tg.phys.y - p.phys.y, tg.phys.z - p.phys.z) <= SP.seekRange * SP.lockSlack; // (a client can name anyone: only those it could have locked)
    const target = tg && tg.alive && tg.id !== p.id && !sameTeam(tg, p) && inReach ? tg.id : -1;
    if (tg && target >= 0) {
      const ax = tg.phys.x - p.phys.x, ay = tg.phys.y - p.phys.y + 0.8, az = tg.phys.z - p.phys.z, al = Math.hypot(ax, ay, az) || 1;
      dx = ax / al; dy = ay / al; dz = az / al;
    }
    let vx = dx * SP.speed, vy = dy * SP.speed, vz = dz * SP.speed;
    if (p.special === SPECIAL_CUSHION) { // lobbed in an arc: on them if locked, else ~where you look
      const hl = Math.hypot(dx, dz) || 1, H = 13, G = TUNING.cushion.gravity;
      const dist = tg && target >= 0 ? Math.hypot(tg.phys.x - p.phys.x, tg.phys.z - p.phys.z) : 9 + Math.max(0, pitch) * 14;
      const dh = tg && target >= 0 ? tg.phys.y - p.phys.y - 0.25 : 0;
      const t = Math.max(0.25, dist / H);
      vx = (dx / hl) * H; vz = (dz / hl) * H; vy = G * t / 2 + dh / t;
    }
    sim.shots.push({
      id: sim.nextShotId++, owner: p.id, kind: p.special,
      x: p.phys.x + dx * 0.8, y: p.phys.y + 0.25 + dy * 0.8, z: p.phys.z + dz * 0.8,
      vx, vy, vz,
      travelled: 0, life: SP.life, target,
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
  p.pruneT = Math.max(0, p.pruneT - dt); p.freshT = Math.max(0, p.freshT - dt); p.corkT = Math.max(0, p.corkT - dt);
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
  } else if (rocket) {
    // rocket butt: no brakes, no backing up; you can only steer
    inp = { ...raw, forward: 1, jump: false };
    if (p.phys.grounded) { p.phys.vy = SP.rocketHop * Math.sqrt(sim.gscale); p.phys.grounded = false; }
  } else {
    inp = raw;
  }

  // turd special: pops out of the butt, arcs to the floor
  if (raw.turd && p.turdCd <= 0 && p.slipKind === SLIP_NONE) {
    p.turdCd = T.cooldown;
    dropTurd(sim, world, p, p.id, false, events);
  }

  // corked: nothing comes out
  if (p.corkT > 0) raw = { ...raw, fart: false, mega: false };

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
  // A fart needs a bit of bar to start (one already going runs to empty), and the bar only refills with the
  // button up. Without both, holding the button at empty flickered between a tick of refill and a tick of
  // fart: endless boost with no decision in it.
  p.farting = rocket || (!!raw.fart && canFart(p) && !megaNow);
  if (rocket) { /* cursed farts are free */ }
  else if (p.farting) p.bar = Math.max(0, p.bar - (100 / F.drainTime) * dt);
  else if (!megaNow && !raw.fart) p.bar = Math.min(100, p.bar + (100 / F.chargeTime) * dt);

  // physics
  const chili = p.chiliT > 0 ? PK.chiliMul : 1;
  const wasGrounded = p.phys.grounded;
  const vyBefore = p.phys.vy, vxBefore = p.phys.vx, vzBefore = p.phys.vz;
  if (wasGrounded && inp.jump) events.push({ type: 'jump', id: p.id });
  const flags = stepPlayer(p.phys, { ...inp, speed: p.pruneT > 0 ? PK.pruneMul : 1, fartThrust: p.farting ? F.thrustBoost * chili * (rocket ? SP.rocketMul : 1) : 0 }, world, dt, sim.gscale);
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
          // the faster one checks the other, as hard as it is faster (a runner flattens someone standing still)
          const atk = va >= vb ? A : B, vic = atk === A ? B : A;
          const sx = atk === A ? ux : -ux, sz = atk === A ? uz : -uz;
          if (vic.protT <= 0) {
            const edge = Math.max(va, vb) - Math.min(va, vb) * 0.5;
            const airmail = !vic.phys.grounded && vic.stunT > 0 && !sameTeam(atk, vic);
            const imp = PL.bodyCheckImpulse * Math.max(edge, closing * 0.5) * launchMul(vic) * (airmail ? TUNING.combo.launchMul : 1);
            if (airmail) events.push({ type: 'combo', id: atk.id, victim: vic.id, kind: 'airmail' });
            vic.phys.vx += sx * imp; vic.phys.vz += sz * imp;
            vic.phys.vy = Math.max(vic.phys.vy, 3 + imp * 0.22);
            vic.phys.grounded = false;
            vic.stunT = Math.max(vic.stunT, PL.bodyCheckStun);
            if (!sameTeam(atk, vic)) { vic.lastDamager = atk.id; vic.lastDamageT = sim.time; }
            events.push({ type: 'check', id: vic.id, by: atk.id, strength: closing });
            if (imp > 14) events.push({ type: 'launch', id: vic.id, by: atk.id });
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

// Passed for a player whose own tick is skipped (the server waiting on late inputs, see Room.consume).
export const HOLD_INPUT: PlayerInput = Object.freeze({ forward: 0, strafe: 0, yaw: 0, jump: false });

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

    if (inputs[i] === HOLD_INPUT) continue; // their inputs are late: they catch these ticks up when it arrives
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
      if (dx * dx + dz * dz > (R + PK.radius) ** 2 || Math.abs(dy) > PK.reachY) continue;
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
  stepPuffs(sim.puffs, dt, world, field ? (pf) => deposit(field, pf.x, pf.y, pf.z, pf.amount, pf.owner) : undefined);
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
      const s = sampleField(field, t.phys.x, t.phys.y - 0.5, t.phys.z, scratchSample);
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

export * from './sim/types';
export * from './sim/setup';
export { spawnAll } from './sim/combat';
export { stepPuffs, stepTurds } from './sim/gas';
