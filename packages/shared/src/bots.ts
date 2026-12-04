// Bot AI: produces a PlayerInput per tick, same as a human. Runs in browser or server.
// Behavior: grab pickups when needed -> path to nearest enemy -> crop-dust run-bys
// (run past the target so the trail lands on them) -> mega when close and full.
import type { PlayerInput } from './physics';
import { canFart, sameTeam, type Sim, type SimPlayer, type PickupKind } from './sim';
import { sampleField, type GasSample } from './gasfield';
import { C, cellAt, navNode, navStep, nodeCenter, type Grid, type World } from './world';

// easy / normal / hard
// turdMode: 0 random-ish, 1 enemy close behind, 2 tactical. avoid: chance to sidestep enemy turds.
// megaRange: a mega launches hardest point-blank, so the better the bot, the closer it waits to fire
const DIFF = [
  { think: 0.7, turn: 4, fartRange: 3.5, megaRange: 3.6, hopGas: false, wantPickups: 0.5, hesitate: 0.42, turdMode: 0, avoid: 0, boost: false },
  { think: 0.3, turn: 7, fartRange: 4.5, megaRange: 2.8, hopGas: true, wantPickups: 1, hesitate: 0, turdMode: 1, avoid: 0.5, boost: false },
  { think: 0.12, turn: 11, fartRange: 5.2, megaRange: 2.2, hopGas: true, wantPickups: 1.3, hesitate: 0, turdMode: 2, avoid: 1, boost: true },
] as const;

const gs: GasSample = { d: 0, top: 0, surf: 0, owner: -1 };

export interface Brain {
  diff: number;
  idleT: number;
  path: number[];
  goalCell: number;
  repathT: number;
  thinkT: number;
  target: number;
  pickup: number;
  runX: number; runZ: number; runT: number; hasRun: boolean;
  stuckT: number;
  yaw: number;
}

export function createBrain(yaw: number, diff = 1): Brain {
  return {
    diff: Math.max(0, Math.min(2, diff)), idleT: 0,
    path: [], goalCell: -1, repathT: 0, thinkT: 0,
    target: -1, pickup: -1,
    runX: 0, runZ: 0, runT: 0, hasRun: false,
    stuckT: 0, yaw,
  };
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

// A* over both levels (4-neighbor, honors ramps, drops, decks, pipe walls). Nodes: see navNode. Returns nodes after `from`.
export function findPath(g: Grid, from: number, to: number): number[] {
  if (from < 0 || to < 0) return [];
  if (from === to) return [];
  const n = g.n, N = n * n, M = 2 * N;
  const gs = new Float32Array(M).fill(Infinity);
  const came = new Int32Array(M).fill(-1);
  const closed = new Uint8Array(M);
  const tc = to % N, tx = tc % n, tz = (tc / n) | 0;
  const h = (i: number) => { const c = i % N; return Math.abs((c % n) - tx) + Math.abs(((c / n) | 0) - tz); };
  const open: number[] = [from];
  gs[from] = 0;
  while (open.length) {
    let bi = 0, bf = Infinity;
    for (let k = 0; k < open.length; k++) {
      const f = gs[open[k]] + h(open[k]);
      if (f < bf) { bf = f; bi = k; }
    }
    const cur = open[bi];
    open[bi] = open[open.length - 1];
    open.pop();
    if (cur === to) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    for (const [dx, dz] of DIRS) {
      const ni = navStep(g, cur, dx, dz);
      if (ni < 0 || closed[ni]) continue;
      const ng = gs[cur] + 1;
      if (ng < gs[ni]) { gs[ni] = ng; came[ni] = cur; open.push(ni); }
    }
  }
  if (came[to] === -1) return [];
  const path: number[] = [];
  for (let c = to; c !== from; c = came[c]) path.push(c);
  return path.reverse();
}

const wrap = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

function blockedAhead(g: Grid, x: number, z: number): boolean {
  const c = cellAt(g, x, z);
  if (c < 0) return true;
  const t = g.type[c];
  return t === C.Pit || t === C.Crate || t === C.Chunk;
}

export function botInput(sim: Sim, world: World, me: SimPlayer, b: Brain, dt: number): PlayerInput | null {
  const g = world.grid;
  if (!me.alive || !g) {
    b.path = []; b.hasRun = false; b.yaw = me.phys.yaw;
    return null;
  }
  const px = me.phys.x, pz = me.phys.z;
  const D = DIFF[b.diff];

  // easy bots zone out now and then
  if (b.idleT > 0) {
    b.idleT -= dt;
    return { forward: 0, strafe: 0, yaw: b.yaw, jump: false };
  }

  // ---- decide target + pickup (a few times per second) ----
  b.thinkT -= dt;
  if (b.thinkT <= 0) {
    b.thinkT = D.think + (me.id % 4) * 0.03;
    if (D.hesitate > 0 && sim.rng() < D.hesitate * 0.15) b.idleT = 0.6 + sim.rng();
    let best = -1, bd = Infinity;
    for (const o of sim.players) {
      if (o === me || !o.alive || sameTeam(o, me)) continue;
      const d = Math.hypot(o.phys.x - px, o.phys.z - pz);
      if (d < bd) { bd = d; best = o.id; }
    }
    b.target = best;

    b.pickup = -1;
    let pd = Infinity;
    const want = (k: PickupKind): number => {
      if (k === 'pill') return me.hp < 45 ? 30 : 0;
      if (k === 'prune' || k === 'fresh') return 7;
      if (k === 'box') return me.special || b.diff === 0 ? 0 : 10;
      if (k === 'egg') return me.eggT > 0 ? 0 : 9;
      return me.chiliT > 0 ? 0 : 9; // chili
    };
    for (const pk of sim.pickups) {
      if (!pk.active) continue;
      const range = want(pk.kind) * D.wantPickups;
      const d = Math.hypot(pk.x - px, pk.z - pz);
      if (d < range && d < pd) { pd = d; b.pickup = pk.id; }
    }
  }

  const tgt = b.target >= 0 ? sim.players[b.target] : null;
  const tDist = tgt ? Math.hypot(tgt.phys.x - px, tgt.phys.z - pz) : Infinity;
  const pk = b.pickup >= 0 ? sim.pickups[b.pickup] : null;

  // ---- goal ----
  let gx = px, gy = me.phys.y, gz = pz, direct = false, moving = true;
  const ringDanger = sim.ring > 0 && Math.hypot(px, pz) > sim.ring - 3;
  if (ringDanger) {
    gx = 0; gz = 0; gy = 0; // get inside the stench ring first
  } else if (pk && pk.active) {
    gx = pk.x; gz = pk.z; gy = pk.y;
  } else if (tgt) {
    const sameLevel = Math.abs(tgt.phys.y - me.phys.y) < 1.2;
    if (tDist < 7 && sameLevel) {
      // crop-dust run-by: aim past the target, slightly to one side
      b.runT -= dt;
      const rd = Math.hypot(b.runX - px, b.runZ - pz);
      if (!b.hasRun || rd < 1 || b.runT <= 0) {
        const dx = tgt.phys.x - px, dz = tgt.phys.z - pz;
        const d = Math.max(0.1, Math.hypot(dx, dz));
        const side = (me.id + Math.floor(sim.time * 0.7)) % 2 ? 1 : -1;
        b.runX = tgt.phys.x + (dx / d) * 3.2 + (-dz / d) * side * 1.2;
        b.runZ = tgt.phys.z + (dz / d) * 3.2 + (dx / d) * side * 1.2;
        b.runT = 2.2;
        b.hasRun = true;
      }
      gx = b.runX; gz = b.runZ;
      direct = true;
    } else {
      b.hasRun = false;
      gx = tgt.phys.x; gz = tgt.phys.z; gy = tgt.phys.y;
    }
  } else {
    moving = false;
  }

  // ---- steering ----
  let dx = gx - px, dz = gz - pz;
  let dist = Math.hypot(dx, dz);
  if (direct && dist > 0.1) {
    const ux = dx / dist, uz = dz / dist;
    if (blockedAhead(g, px + ux * 1.4, pz + uz * 1.4)) direct = false; // don't run into pits/cover
  }
  if (!direct && moving) {
    const myCell = navNode(g, px, me.phys.y, pz);
    const goalCell = navNode(g, gx, gy, gz);
    b.repathT -= dt;
    if (goalCell !== b.goalCell || b.repathT <= 0) {
      b.path = findPath(g, myCell, goalCell);
      b.goalCell = goalCell;
      b.repathT = 0.6;
    }
    while (b.path.length) {
      const c = nodeCenter(g, b.path[0]);
      if (b.path[0] === myCell || Math.hypot(c.x - px, c.z - pz) < 0.8) b.path.shift();
      else break;
    }
    if (b.path.length) {
      const c = nodeCenter(g, b.path[0]);
      dx = c.x - px; dz = c.z - pz;
      dist = Math.hypot(dx, dz);
    }
  }

  let forward = 0;
  if (moving && dist > 0.35) {
    const want = Math.atan2(-dx, -dz);
    const diff = wrap(want - b.yaw);
    const maxTurn = D.turn * dt;
    b.yaw = wrap(b.yaw + Math.max(-maxTurn, Math.min(maxTurn, diff)));
    forward = Math.abs(diff) < 1.0 ? 1 : 0.25;
  }

  // ---- fart: target behind us and close ----
  const fx = -Math.sin(b.yaw), fz = -Math.cos(b.yaw);
  let fart = false, mega = false;
  if (tgt) {
    const tx = (tgt.phys.x - px) / Math.max(0.1, tDist), tz = (tgt.phys.z - pz) / Math.max(0.1, tDist);
    if (canFart(me) && tDist < D.fartRange && tx * fx + tz * fz < -0.2) fart = true;
    if (me.bar >= 100 && tDist < D.megaRange) mega = true;
  }

  // ---- jump: stuck, or hop over enemy gas ahead ----
  const speed = Math.hypot(me.phys.vx, me.phys.vz);
  if (forward > 0.5 && speed < 1.2) b.stuckT += dt;
  else b.stuckT = 0;
  let jump = b.stuckT > 0.5;
  if (!jump && D.hopGas && me.phys.grounded && forward > 0.5 && sim.field) {
    const s = sampleField(sim.field, px + fx * 1.8, me.phys.y - 0.5, pz + fz * 1.8, gs);
    const owner = s.owner >= 0 ? sim.players[s.owner] : undefined;
    if (s.d > 0.45 && s.owner !== me.id && !(owner && sameTeam(owner, me)) && s.top > me.phys.y - 0.5) jump = true;
  }
  if (jump) b.stuckT = 0;

  // ---- turds ----
  let turd = false;
  if (tgt && me.turdCd <= 0) {
    const tx = (tgt.phys.x - px) / Math.max(0.1, tDist), tz = (tgt.phys.z - pz) / Math.max(0.1, tDist);
    const behind = tx * fx + tz * fz < 0;
    if (D.turdMode === 0) {
      // easy: drops one whenever someone is vaguely nearby, wherever it happens to be
      if (tDist < 8 && b.thinkT > D.think - dt) turd = sim.rng() < 0.35;
    } else {
      if (tDist < 5 && behind) turd = true;
      if (D.turdMode === 2 && !turd) {
        // hard: cover the retreat when hurt, or bait a pickup an enemy is heading for
        if (me.hp < 35 && tDist < 8) turd = true;
        for (const pk of sim.pickups) {
          if (turd || !pk.active || Math.hypot(pk.x - px, pk.z - pz) > 2.2) continue;
          if (Math.hypot(pk.x - tgt.phys.x, pk.z - tgt.phys.z) < 14 && me.hp > 60) turd = true;
        }
      }
    }
  }

  // ---- sidestep enemy turds on the way ----
  let strafe = 0;
  if (D.avoid > 0 && forward > 0.5) {
    for (const t of sim.turds) {
      if (!t.landed || t.owner === me.id) continue;
      const owner = sim.players[t.owner];
      if (owner && sameTeam(owner, me)) continue;
      const rx = t.x - px, rz = t.z - pz;
      const ahead = rx * fx + rz * fz;
      if (ahead < 0 || ahead > 3) continue;
      const side = rx * -fz + rz * fx; // + = turd on our right
      if (Math.abs(side) > 1) continue;
      if (D.avoid < 1 && ((t.id * 7 + me.id) % 2) === 0) continue; // normal: notices half of them
      strafe = side > 0 ? -1 : 1;
      break;
    }
  }

  // ---- hard: fart-boost jumps to close distance, mega-launch out of trouble ----
  if (D.boost && tgt) {
    if (tDist > 10 && me.bar > 55 && me.phys.grounded && forward > 0.5 && Math.abs(me.phys.y - tgt.phys.y) < 1) {
      jump = true;
      fart = true;
    }
    if (!me.phys.grounded && me.phys.vy < 2 && tDist > 8 && me.bar > 30) fart = true;
    if (me.hp < 30 && me.bar >= 100 && tDist < 6) mega = true;
  }

  // specials home on their own: throw as soon as someone is in reach
  // (easy bots only bother with boxes half the time and throw late)
  const special = me.special > 0 && !!tgt && tDist < (b.diff === 0 ? 8 : 30);
  return { forward, strafe, yaw: b.yaw, jump, fart, mega, turd, special, pitch: 0.15, target: special && tgt ? tgt.id : -1 };
}
