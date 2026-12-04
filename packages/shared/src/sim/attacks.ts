// Mega fart and thrown specials (match / poop storm / rocket butt).

import { TUNING } from '../tuning';
import { groundHeightAt } from '../physics';
import { pointInBox, segmentBlocked, wallBit, type World } from '../world';
import { mulberry32 } from '../rng';
import { depositDisc, fieldIndexAt } from '../gasfield';
import { applyDamage } from './combat';
import { spawnPuff } from './gas';
import { SPECIAL_CORK, SPECIAL_CUSHION, SPECIAL_MATCH, SPECIAL_PLUNGER, SPECIAL_POOP, TURD_CUSHION, launchMul, sameTeam, type Sim, type SimEvent, type SimPlayer } from './types';

const M = TUNING.mega;
const PK = TUNING.pickups;
const GAS = TUNING.gas;
const PL = TUNING.player;
const R = PL.radius;
const SP = TUNING.special;
const FIRE_NB = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

// Burn gas: everything within igniteR of the point catches, and fire spreads through touching gas.
// Burning gas is consumed. Hurts anyone standing in it — the thrower too (teammates are safe).
export function ignite(sim: Sim, by: number, x: number, y: number, z: number, events: SimEvent[]): void {
  const f = sim.field;
  const cells: number[] = [];
  if (f) {
    const seen = new Uint8Array(f.d.length);
    const r = SP.igniteR, n = f.n, N = n * n, two = f.layers > 1;
    const lit = (j: number): void => { if (!seen[j] && f.d[j] >= GAS.minDensity) { seen[j] = 1; cells.push(j); } };
    // the spark: the layer the point is on (the deck's where it is at deck level, like deposits)
    for (let c = 0; c < N; c++) {
      const cx = f.origin + ((c % n) + 0.5) * f.cell, cz = f.origin + (((c / n) | 0) + 0.5) * f.cell;
      if ((cx - x) * (cx - x) + (cz - z) * (cz - z) > r * r) continue;
      lit(two && f.deckH[c] > 0 && y > f.deckH[c] - 0.6 ? N + c : c);
    }
    // spread: the same neighbours gas flows between (along a deck, off its open edges, tower top onto a pipe)
    for (let q = 0; q < cells.length && cells.length < SP.maxCells; q++) {
      const i = cells[q], up = i >= N, c = up ? i - N : i, cx = c % n, cz = (c / n) | 0;
      for (const [dx, dz] of FIRE_NB) {
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const cj = nz * n + nx;
        if (up) {
          if (f.walls[c] & wallBit(dx, dz)) continue;
          if (f.deckH[cj] > 0) { if (!(f.walls[cj] & wallBit(-dx, -dz))) lit(N + cj); }
          else lit(cj); // off the edge, down onto the ground
          continue;
        }
        lit(cj);
        if (!two || f.deckH[cj] <= 0 || f.walls[cj] & wallBit(-dx, -dz)) continue;
        if (f.deckH[c] <= 0 || Math.abs(f.deckH[cj] - f.surf[i]) < 0.5) lit(N + cj); // up an open deck edge
      }
    }
    const caught: { p: SimPlayer; i: number }[] = [];
    for (const p of sim.players) {
      if (!p.alive) continue;
      const i = fieldIndexAt(f, p.phys.x, p.phys.y, p.phys.z);
      if (i < 0 || !seen[i] || p.phys.y - R > f.surf[i] + f.d[i] * GAS.thickness + 0.8) continue;
      caught.push({ p, i });
    }
    // FLAMBÉ: lighting up a crowd
    const thrower = sim.players[by];
    const enemies = caught.filter(({ p }) => p.id !== by && !(thrower && sameTeam(thrower, p)));
    const flambe = enemies.length >= TUNING.combo.flambeMin;
    if (flambe) for (const { p } of enemies) events.push({ type: 'combo', id: by, victim: p.id, kind: 'flambe' });
    for (const { p, i } of caught) {
      const bonus = flambe && enemies.some((e) => e.p === p) ? TUNING.combo.flambeBonus : 0;
      applyDamage(sim, p, by, SP.fireBase + SP.fireDense * Math.min(1.5, f.d[i]) + bonus, 'fire', events);
      if (p.alive) { p.phys.vy = Math.max(p.phys.vy, 5); p.phys.grounded = false; }
    }
    for (let k = sim.puffs.length - 1; k >= 0; k--) {
      const pf = sim.puffs[k];
      const i = fieldIndexAt(f, pf.x, pf.y, pf.z);
      if (i >= 0 && seen[i]) sim.puffs.splice(k, 1);
    }
    for (const i of cells) { f.d[i] = 0; f.owner[i] = -1; }
  }
  events.push({ type: 'ignite', id: by, x, y, z, cells });
}

// Thrown specials: straight for seekAfter metres, then home on the nearest enemy.
export function stepShots(sim: Sim, world: World, dt: number, events: SimEvent[]): void {
  for (let k = sim.shots.length - 1; k >= 0; k--) {
    const s = sim.shots[k];
    const owner = sim.players[s.owner];
    s.life -= dt;
    const locked = sim.players[s.target];
    const lockedOn = !!locked && locked.alive;
    const lobbed = s.kind === SPECIAL_CUSHION; // a cushion is lobbed: it falls, it doesn't hunt
    if (lobbed) s.vy -= TUNING.cushion.gravity * dt;
    else if (lockedOn || s.travelled >= SP.seekAfter) {
      let best: SimPlayer | null = null, bd: number = SP.seekRange;
      if (lockedOn) { best = locked; bd = Math.hypot(locked.phys.x - s.x, locked.phys.y - s.y, locked.phys.z - s.z) || 1; }
      else for (const t of sim.players) {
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
    let landed = false;
    if (Number.isFinite(g) && s.y < g + 0.3) {
      s.y = g + 0.3;
      if (lobbed) landed = true; else if (s.vy < 0) s.vy = 0; // skims the floor
    }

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
    if (!hit && !blocked && !landed && s.life > 0 && s.y > -8) continue;

    sim.shots.splice(k, 1);
    if (s.kind === SPECIAL_MATCH) {
      if (hit) applyDamage(sim, hit, s.owner, SP.matchHit, 'fire', events);
      ignite(sim, s.owner, s.x, s.y, s.z, events); // a match lights wherever it ends up
    } else if (s.kind === SPECIAL_CUSHION && !hit) {
      // missed (or landed): it lies there for the next enemy to roll over
      if (s.y > -6 && Number.isFinite(g)) sim.turds.push({
        id: sim.nextTurdId++, owner: s.owner, x: s.x, y: g, z: s.z, vx: 0, vy: 0, vz: 0,
        landed: true, bounced: true, kind: TURD_CUSHION, life: TUNING.cushion.life, free: true,
      });
    } else if (hit && hit.protT <= 0) {
      hit.curseBy = s.owner;
      hit.lastDamager = s.owner; hit.lastDamageT = sim.time;
      if (s.kind === SPECIAL_POOP) { hit.poopT = SP.poopTime; hit.poopAcc = 0; }
      else if (s.kind === SPECIAL_PLUNGER) {
        // yanked toward whoever threw it (into their mega range, if they planned it)
        const o = owner ?? hit;
        const dx = o.phys.x - hit.phys.x, dz = o.phys.z - hit.phys.z, d = Math.hypot(dx, dz) || 1;
        const pull = Math.min(TUNING.plunger.pull, 4 + d * 2.2);
        hit.phys.vx = (dx / d) * pull; hit.phys.vz = (dz / d) * pull;
        hit.phys.vy = Math.max(hit.phys.vy, TUNING.plunger.up); hit.phys.grounded = false;
        hit.stunT = Math.max(hit.stunT, TUNING.plunger.stun);
      } else if (s.kind === SPECIAL_CORK) hit.corkT = TUNING.cork.time;
      else if (s.kind === SPECIAL_CUSHION) cushionLaunch(sim, hit, s.owner, events);
      else hit.rocketT = SP.rocketTime;
      events.push({ type: 'curse', id: hit.id, by: s.owner, kind: s.kind });
    }
  }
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

export function fireMega(sim: Sim, p: SimPlayer, world: World, events: SimEvent[], predict: boolean): void {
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
      // combos: blasting someone already flying, or sliding on a turd
      const combo = !t.phys.grounded && t.stunT > 0 ? 'airmail' : t.slipT > 0 ? 'slipnblast' : null;
      const cm = combo ? TUNING.combo.dmgMul : 1;
      if (combo) events.push({ type: 'combo', id: p.id, victim: t.id, kind: combo });
      applyDamage(sim, t, p.id, (M.dmgEdge + (M.dmgCenter - M.dmgEdge) * k) * mul * cm, 'mega', events);
      if (!t.alive) continue;
      const far = d > 0.01;
      const nx = far ? dx / d : 0;
      const ny = (far ? Math.max(0, dy / d) : 1) + M.knockLoft;
      const nz = far ? dz / d : 0;
      const kb = M.knockback * (0.4 + 0.6 * k) * launchMul(t) * (combo ? TUNING.combo.launchMul : 1); // hp is already down from this blast
      t.phys.vx += nx * kb;
      t.phys.vy += ny * kb * M.knockUp * Math.sqrt(sim.gscale);
      t.phys.vz += nz * kb;
      t.phys.grounded = false;
      t.stunT = Math.max(t.stunT, M.stunTime + M.stunPerSpeed * kb);
      events.push({ type: 'launch', id: t.id, by: p.id });
    }
    if (sim.field) depositDisc(sim.field, px, p.phys.y - 0.5, pz, TUNING.gas.megaCloudR, TUNING.gas.megaAmount * mul, p.id);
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
