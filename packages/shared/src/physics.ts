// Deterministic player physics. No dependencies, no three.js.
// Runs identically in browser (prediction / solo sim) and Node (server).
import { TUNING } from './tuning';
import { H, cellAt, cellSurface, sandHeight, type World, type Ramp } from './world';

export interface PlayerInput {
  forward: number;      // -1..1, + = toward facing
  strafe: number;       // -1..1, + = right
  yaw: number;          // radians
  jump: boolean;
  fart?: boolean;       // wants to fart (sim decides if bar allows)
  mega?: boolean;       // mega requested this tick (edge)
  fartThrust?: number;  // m/s forward thrust, set by sim while farting
  stunned?: boolean;    // no control: velocity slides (knockback carries)
  slip?: boolean;       // turd slide: no control and no friction at all
  turd?: boolean;       // drop a turd this tick (edge)
  special?: boolean;    // throw the held special this tick (edge)
  pitch?: number;       // look pitch (radians), for aiming specials
  target?: number;      // with special: the player id locked on (-1 / missing: none)
  speed?: number;       // run speed multiplier (prune juice)
  lobby?: boolean;      // online lobby only: farting for show (the sim ignores it; the server shows it to the room)
}

export interface PlayerState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number;
  grounded: boolean;
  hop: number;     // m/s extra top speed from chained jumps
  groundT: number; // s on the ground since landing
}

const MAX_STEP = 0.35; // m a sphere may move between collision checks

// stepPlayer result flags
export const STEP_PAD = 1;

const P = TUNING.player;
const HZ = TUNING.hazards;
// +g*dt/2 compensates semi-implicit Euler so the discrete apex hits jumpHeight
export const JUMP_VEL = Math.sqrt(2 * P.gravity * P.jumpHeight) + (P.gravity * TUNING.tickDt) / 2;

export function createPlayer(x: number, y: number, z: number): PlayerState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, yaw: 0, grounded: false, hop: 0, groundT: 1 };
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function rampHeightAt(r: Ramp, x: number, z: number): number {
  const t = r.axis === 'x'
    ? (x - r.minX) / (r.maxX - r.minX)
    : (z - r.minZ) / (r.maxZ - r.minZ);
  const tt = r.dir === 1 ? t : 1 - t;
  return r.y0 + clamp(tt, 0, 1) * (r.y1 - r.y0);
}

// Highest walkable surface at (x,z) at or below belowY. Used for blob shadows, turds.
export function groundHeightAt(world: World, x: number, z: number, belowY: number): number {
  let g = -Infinity;
  for (const b of world.boxes) {
    if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) continue;
    if (b.max.y <= belowY + 0.01 && b.max.y > g) g = b.max.y;
  }
  for (const r of world.ramps) {
    if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
    const h = rampHeightAt(r, x, z);
    if (h <= belowY + 0.01 && h > g) g = h;
  }
  if (g === 0) g = sandHeight(world, x, z); // lumpy sand on the arena floor
  return g;
}

// Push a sphere out of all boxes + ramp sides; sets grounded when resting on top of something.
export function resolveWorld(s: PlayerState, world: World): void {
  const r = P.radius;
  for (const rp of world.ramps) {
    if (s.x < rp.minX || s.x > rp.maxX || s.z < rp.minZ || s.z > rp.maxZ) continue;
    const h = rampHeightAt(rp, s.x, s.z);
    const bottom = s.y - r;
    if (bottom <= h + 0.05 && bottom >= h - 0.9) {
      s.y = h + r;
      if (s.vy < 0) s.vy = 0;
      s.grounded = true;
    } else if (bottom < h - 0.9) {
      // walked into the ramp's solid side: push out the nearest side
      const dl = s.x - rp.minX, dr = rp.maxX - s.x, db = s.z - rp.minZ, df = rp.maxZ - s.z;
      const m = Math.min(dl, dr, db, df);
      if (m === dl) { s.x = rp.minX - 0.01; if (s.vx > 0) s.vx = 0; }
      else if (m === dr) { s.x = rp.maxX + 0.01; if (s.vx < 0) s.vx = 0; }
      else if (m === db) { s.z = rp.minZ - 0.01; if (s.vz > 0) s.vz = 0; }
      else { s.z = rp.maxZ + 0.01; if (s.vz < 0) s.vz = 0; }
    }
  }
  // lumpy sand: ride the lumps (and stick to them going downhill, so you stay grounded)
  if (s.y - r < 0.6 && s.y - r > -0.2) {
    const sh = sandHeight(world, s.x, s.z);
    if (sh > 0 && s.y - r < sh + (s.vy <= 0.5 ? 0.16 : 0)) {
      s.y = sh + r;
      if (s.vy < 0) s.vy = 0;
      s.grounded = true;
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const b of world.boxes) {
      const cx = clamp(s.x, b.min.x, b.max.x);
      const cy = clamp(s.y, b.min.y, b.max.y);
      const cz = clamp(s.z, b.min.z, b.max.z);
      let nx = s.x - cx, ny = s.y - cy, nz = s.z - cz;
      const d2 = nx * nx + ny * ny + nz * nz;
      if (d2 >= r * r) continue;
      const d = Math.sqrt(d2);
      if (d < 1e-6) {
        // center got inside (fast mover, thin box): leave through the nearest side or the top
        const ex = [s.x - b.min.x, b.max.x - s.x, s.z - b.min.z, b.max.z - s.z, b.max.y - s.y];
        let m = 0;
        for (let k = 1; k < 5; k++) if (ex[k] < ex[m]) m = k;
        nx = m === 0 ? -1 : m === 1 ? 1 : 0;
        nz = m === 2 ? -1 : m === 3 ? 1 : 0;
        ny = m === 4 ? 1 : 0;
        if (m === 0) s.x = b.min.x - r; else if (m === 1) s.x = b.max.x + r;
        else if (m === 2) s.z = b.min.z - r; else if (m === 3) s.z = b.max.z + r;
        else s.y = b.max.y + r;
      } else {
        const push = (r - d) / d;
        s.x += nx * push; s.y += ny * push; s.z += nz * push;
        nx /= d; ny /= d; nz /= d;
      }
      const vn = s.vx * nx + s.vy * ny + s.vz * nz;
      if (vn < 0) { s.vx -= nx * vn; s.vy -= ny * vn; s.vz -= nz * vn; }
      if (ny > 0.7) s.grounded = true;
    }
  }
}

// gscale: gravity multiplier (low gravity mutator). Returns STEP_* flags.
export function stepPlayer(s: PlayerState, inp: PlayerInput, world: World, dt: number, gscale = 1): number {
  let flags = 0;
  const g = world.grid;
  // hazard under the player (only while standing on its surface; wind also in the air above it)
  let haz = 0, hdx = 0, hdz = 0, surf = 0;
  if (g) {
    const c = cellAt(g, s.x, s.z);
    if (c >= 0) { haz = g.haz[c]; hdx = g.hdx[c]; hdz = g.hdz[c]; surf = cellSurface(g, c); }
    if (haz !== H.None && haz !== H.Wind && s.y - P.radius > surf + 0.6) haz = 0; // up on a deck over it
  }

  // ---- desired horizontal velocity (facing-relative) ----
  let f = inp.forward, st = inp.strafe;
  const len = Math.hypot(f, st);
  if (len > 1) { f /= len; st /= len; }
  if (f < 0) f *= P.backpedalFactor;

  const sin = Math.sin(inp.yaw), cos = Math.cos(inp.yaw);
  const fx = -sin, fz = -cos;  // forward
  const rx = cos, rz = -sin;   // right
  const boost = inp.fartThrust ?? 0; // fart recoil pushes forward

  // bunny hop: jump again right after landing to keep building top speed; it bleeds off on the ground
  if (s.grounded) {
    s.groundT += dt;
    if (s.groundT > P.hopWindow) s.hop = Math.max(0, s.hop - P.hopDecay * dt);
  }
  const jumping = s.grounded && inp.jump && !inp.stunned;
  if (jumping && s.groundT <= P.hopWindow && Math.hypot(s.vx, s.vz) > P.runSpeed * 0.7) {
    s.hop = Math.min(P.hopMax, s.hop + P.hopStep);
  }
  const spd = P.runSpeed * (inp.speed ?? 1);
  const run = spd + (f > 0 ? s.hop : 0);
  let tx = fx * (f * run + boost) + rx * st * spd;
  let tz = fz * (f * run + boost) + rz * st * spd;
  // fan lane: the air itself is moving, so it carries you (run against it and you barely hold your ground)
  const windy = haz === H.Wind && s.y - P.radius < surf + HZ.fanHeight;
  if (windy) { tx += hdx * HZ.fanWind; tz += hdz * HZ.fanWind; }

  if (inp.stunned) {
    // knocked: slide, light friction on the ground only (turd slides: none)
    if (s.grounded && !inp.slip && haz !== H.Slick) { // (knocked onto oil: no friction at all, you keep sliding)
      const sp = Math.hypot(s.vx, s.vz);
      if (sp > 1e-9) {
        const k = Math.max(0, sp - TUNING.mega.stunFriction * dt) / sp;
        s.vx *= k; s.vz *= k;
      }
    }
  } else {
    let accel = (P.runSpeed / P.accelTime) * (s.grounded ? 1 : P.airControl);
    if (s.grounded && haz === H.Slick) accel *= HZ.slickAccel; // ice: barely any grip either way
    const maxD = accel * dt;
    const dx = tx - s.vx, dz = tz - s.vz;
    const dl = Math.hypot(dx, dz);
    if (dl > 1e-9) {
      const k = Math.min(1, maxD / dl);
      s.vx += dx * k;
      s.vz += dz * k;
    }
  }

  // ---- hazards ----
  if (windy && inp.stunned) { // knocked down: no footing at all, the wind just takes you
    s.vx += hdx * HZ.fanForce * dt;
    s.vz += hdz * HZ.fanForce * dt;
  }
  if (haz === H.Pad && s.grounded && s.vy <= 0.5) {
    // launch up and onward the way you were going (standing still: straight up)
    const sp = Math.hypot(s.vx, s.vz);
    s.vy = HZ.padUp * Math.sqrt(gscale);
    if (sp > 1) {
      const k = Math.max(HZ.padForward, sp) / sp;
      s.vx *= k; s.vz *= k;
    }
    s.grounded = false;
    flags |= STEP_PAD;
  }

  // ---- vertical ----
  if (s.grounded && inp.jump) { s.vy = JUMP_VEL; s.grounded = false; }
  const wasAir = !s.grounded;
  const lift = !s.grounded && boost > 0 ? TUNING.fart.airLift : 0; // fart glide
  s.vy -= P.gravity * gscale * (1 - lift) * dt;
  if (s.vy < -P.maxFall) s.vy = -P.maxFall;

  // ---- integrate + collide (fast spheres in sub-steps, so they can't skip through thin fences) ----
  s.yaw = inp.yaw;
  s.grounded = false;
  const steps = Math.min(4, Math.max(1, Math.ceil((Math.hypot(s.vx, s.vy, s.vz) * dt) / MAX_STEP)));
  const h = dt / steps;
  for (let k = 0; k < steps; k++) {
    s.x += s.vx * h;
    s.y += s.vy * h;
    s.z += s.vz * h;
    resolveWorld(s, world);
  }
  if (s.grounded && wasAir) s.groundT = 0; // just landed

  // safety net: far out of world -> reset (pit deaths are handled by the sim)
  if (s.y < -40) {
    const sp = world.spawns[0];
    s.x = sp.x; s.y = sp.y; s.z = sp.z;
    s.vx = s.vy = s.vz = 0;
  }
  return flags;
}
