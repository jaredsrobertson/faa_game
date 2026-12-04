// Seeded, mirrored arena generator. Same seed -> identical World on every machine.
import { mulberry32 } from './rng';
import {
  C, H, FLOOR, CELL, FAN_HEIGHT, canStep, cellCenter, isWalkable, makeBox, fenceBoxes,
  type Box, type Fan, type Grid, type Ramp, type Rect, type V3, type World,
} from './world';
import { TUNING } from './tuning';

export const THEME_COUNT = 4;
const SPAWN_COUNT = 12;

function emptyGrid(n: number): Grid {
  const N = n * n;
  return {
    n, origin: -(n * CELL) / 2,
    type: new Uint8Array(N), h: new Float32Array(N),
    rdx: new Int8Array(N), rdz: new Int8Array(N),
    rlo: new Float32Array(N), rhi: new Float32Array(N),
    haz: new Uint8Array(N), hdx: new Int8Array(N), hdz: new Int8Array(N),
    floor: new Uint8Array(N), sandW: new Uint8Array((n + 1) * (n + 1)), sandPhase: 0,
  };
}

// hazards=false: same kind of arena without fans, jump pads or slick floor
export function generateWorld(seed: number, players: number, hazards = true): World {
  const n = players <= 4 ? 18 : 28; // 45 m / 70 m arenas
  const rng = mulberry32(seed);
  const fourWay = rng() < 0.5;
  for (let attempt = 0; attempt < 80; attempt++) {
    const g = tryGrid(n, rng, fourWay, hazards);
    if (validateGrid(g)) return buildWorld(g, seed, rng);
  }
  return buildWorld(emptyGrid(n), seed, rng); // fallback: open room
}

function tryGrid(n: number, rng: () => number, fourWay: boolean, hazards: boolean): Grid {
  const g = emptyGrid(n);
  const qx = n / 2, qz = fourWay ? n / 2 : n;
  const ri = (a: number, b: number) => a + Math.floor(rng() * (b - a + 1));
  const t = (x: number, z: number) => g.type[z * n + x];
  const inGrid = (x: number, z: number) => x >= 0 && z >= 0 && x < n && z < n;
  const inRegion = (x: number, z: number) => x >= 0 && z >= 0 && x < qx && z < qz;
  const free = (x: number, z: number) => inRegion(x, z) && t(x, z) === C.Floor;
  const near = (x: number, z: number, types: number[], rad = 1) => {
    for (let dz = -rad; dz <= rad; dz++) {
      for (let dx = -rad; dx <= rad; dx++) {
        const xx = x + dx, zz = z + dz;
        if (inGrid(xx, zz) && types.includes(t(xx, zz))) return true;
      }
    }
    return false;
  };

  // write a cell + its mirror copies (ramp directions flip with the mirror)
  const set = (x: number, z: number, type: number, h = 0, rdx = 0, rdz = 0, rlo = 0, rhi = 0) => {
    const copies: [number, number, number, number][] = [[x, z, 1, 1], [n - 1 - x, z, -1, 1]];
    if (fourWay) copies.push([x, n - 1 - z, 1, -1], [n - 1 - x, n - 1 - z, -1, -1]);
    for (const [mx, mz, sx, sz] of copies) {
      const i = mz * n + mx;
      g.type[i] = type; g.h[i] = h;
      g.rdx[i] = rdx * sx; g.rdz[i] = rdz * sz;
      g.rlo[i] = rlo; g.rhi[i] = rhi;
    }
  };

  // ---- platforms + their ramps ----
  const plats = ri(1, 2);
  for (let k = 0; k < plats; k++) {
    for (let tries = 0; tries < 25; tries++) {
      const w = ri(2, 3), d = ri(2, 3);
      const x0 = ri(0, qx - w), z0 = ri(0, qz - d);
      let ok = true;
      for (let z = z0; z < z0 + d && ok; z++) {
        for (let x = x0; x < x0 + w && ok; x++) {
          if (!free(x, z) || near(x, z, [C.Platform, C.Ramp])) ok = false;
        }
      }
      if (!ok) continue;

      // ramp candidates: [lowX, lowZ, highX, highZ, footX, footZ, uphillDx, uphillDz]
      const cands: number[][] = [];
      for (let x = x0; x < x0 + w; x++) {
        cands.push([x, z0 - 2, x, z0 - 1, x, z0 - 3, 0, 1]);
        cands.push([x, z0 + d + 1, x, z0 + d, x, z0 + d + 2, 0, -1]);
      }
      for (let z = z0; z < z0 + d; z++) {
        cands.push([x0 - 2, z, x0 - 1, z, x0 - 3, z, 1, 0]);
        cands.push([x0 + w + 1, z, x0 + w, z, x0 + w + 2, z, -1, 0]);
      }
      const valid = cands.filter(([lx, lz, hx, hz, fx, fz]) =>
        free(lx, lz) && free(hx, hz) && inGrid(fx, fz) && t(fx, fz) === C.Floor);
      if (valid.length === 0) continue;

      const h = rng() < 0.5 ? 1.5 : 3;
      for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) set(x, z, C.Platform, h);
      const [lx, lz, hx, hz, , , ux, uz] = valid[Math.floor(rng() * valid.length)];
      set(lx, lz, C.Ramp, 0, ux, uz, 0, h / 2);
      set(hx, hz, C.Ramp, 0, ux, uz, h / 2, h);
      break;
    }
  }

  // ---- wall chunks (3 m cover) ----
  const chunks = ri(1, 2);
  for (let k = 0; k < chunks; k++) {
    for (let tries = 0; tries < 25; tries++) {
      const len = ri(2, 3), horiz = rng() < 0.5;
      const x0 = ri(0, qx - (horiz ? len : 1)), z0 = ri(0, qz - (horiz ? 1 : len));
      const cells: [number, number][] = [];
      for (let s = 0; s < len; s++) cells.push(horiz ? [x0 + s, z0] : [x0, z0 + s]);
      if (!cells.every(([x, z]) => free(x, z) && !near(x, z, [C.Ramp, C.Platform]))) continue;
      for (const [x, z] of cells) set(x, z, C.Chunk, 3);
      break;
    }
  }

  // ---- crates (1.5 m cover) ----
  const crates = ri(2, 4);
  for (let k = 0; k < crates; k++) {
    for (let tries = 0; tries < 25; tries++) {
      const x = ri(0, qx - 1), z = ri(0, qz - 1);
      if (!free(x, z) || near(x, z, [C.Ramp])) continue;
      set(x, z, C.Crate, 1.5);
      break;
    }
  }

  // hazard layer write + mirrors (wind directions flip with the mirror)
  const setHaz = (x: number, z: number, haz: number, dx = 0, dz = 0) => {
    const copies: [number, number, number, number][] = [[x, z, 1, 1], [n - 1 - x, z, -1, 1]];
    if (fourWay) copies.push([x, n - 1 - z, 1, -1], [n - 1 - x, n - 1 - z, -1, -1]);
    for (const [mx, mz, sx, sz] of copies) {
      const i = mz * n + mx;
      g.haz[i] = haz; g.hdx[i] = dx * sx; g.hdz[i] = dz * sz;
    }
  };
  const hazFree = (x: number, z: number) => free(x, z) && g.haz[z * n + x] === H.None;

  // ---- pits (interior, lethal) ----
  const pits = fourWay ? 1 : ri(1, 2);
  for (let k = 0; k < pits; k++) {
    for (let tries = 0; tries < 30; tries++) {
      let w = ri(1, 2), d = ri(1, 2);
      if (w * d < 2) { if (rng() < 0.5) w = 2; else d = 2; }
      const zMax = fourWay ? qz - d : n - 1 - d;
      const x0 = ri(1, qx - w), z0 = ri(1, Math.max(1, zMax));
      const cells: [number, number][] = [];
      for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) cells.push([x, z]);
      if (!cells.every(([x, z]) => free(x, z) && !near(x, z, [C.Ramp, C.Platform, C.Pit]))) continue;
      for (const [x, z] of cells) set(x, z, C.Pit);
      break;
    }
  }

  if (hazards) {
  // ---- fan: housing on the arena edge, wind blowing inward ----
  if (rng() < 0.65) {
    for (let tries = 0; tries < 20; tries++) {
      const alongX = !fourWay && rng() < 0.5; // 2-way maps may also blow along z from the z=0 edge
      const fx = alongX ? ri(1, qx - 2) : 0;
      const fz = alongX ? 0 : ri(1, qz - 2);
      const dx = alongX ? 0 : 1, dz = alongX ? 1 : 0;
      if (!free(fx, fz)) continue;
      const wind: [number, number][] = [];
      for (let s2 = 1; s2 <= TUNING.hazards.fanReach; s2++) {
        const x = fx + dx * s2, z = fz + dz * s2;
        if (!inRegion(x, z) || !isWalkable(t(x, z)) || t(x, z) === C.Ramp) break;
        wind.push([x, z]);
      }
      if (wind.length < 3) continue;
      set(fx, fz, C.Fan, FAN_HEIGHT);
      for (const [x, z] of wind) setHaz(x, z, H.Wind, dx, dz);
      break;
    }
  }

  // ---- jump pads ----
  for (let tries = 0; tries < 25; tries++) {
    const x = ri(1, qx - 1), z = ri(1, qz - 1);
    if (!hazFree(x, z) || near(x, z, [C.Pit, C.Ramp, C.Fan])) continue;
    setHaz(x, z, H.Pad);
    break;
  }

  // ---- oil spill: a rounded puddle a few cells across (near pits is allowed: that's the fun) ----
  for (let tries = 0; tries < 25; tries++) {
    const w = ri(3, 4), d = ri(3, 4);
    const x0 = ri(0, qx - w), z0 = ri(0, qz - d);
    const cells: [number, number][] = [];
    for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) {
      const corner = (x === x0 || x === x0 + w - 1) && (z === z0 || z === z0 + d - 1);
      if (corner && rng() < 0.75) continue; // round it off
      if (hazFree(x, z)) cells.push([x, z]);
    }
    if (cells.length < 6) continue;
    for (const [x, z] of cells) setHaz(x, z, H.Slick);
    break;
  }

  }
  return g;
}

// Every walkable cell must be reachable from every other (forward + reverse BFS).
export function validateGrid(g: Grid): boolean {
  const n = g.n, N = n * n;
  let walkable = 0, start = -1;
  for (let i = 0; i < N; i++) {
    if (isWalkable(g.type[i])) {
      walkable++;
      if (start < 0 && g.type[i] === C.Floor) start = i;
    }
  }
  if (start < 0 || walkable / N < 0.55) return false;
  return bfs(g, start, false) === walkable && bfs(g, start, true) === walkable;
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

function bfs(g: Grid, start: number, reverse: boolean): number {
  const n = g.n;
  const seen = new Uint8Array(n * n);
  const queue = [start];
  seen[start] = 1;
  let count = 0;
  while (queue.length) {
    const cur = queue.pop()!;
    count++;
    const cx = cur % n, cz = (cur / n) | 0;
    for (const [dx, dz] of DIRS) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const ni = nz * n + nx;
      if (seen[ni]) continue;
      const ok = reverse ? canStep(g, ni, cur, -dx, -dz) : canStep(g, cur, ni, dx, dz);
      if (!ok) continue;
      seen[ni] = 1;
      queue.push(ni);
    }
  }
  return count;
}

// Floor materials: 2-3 of concrete / grass / sand in big patches, mirrored like the layout.
// Uses its own random stream so arena layouts don't depend on it.
function paintFloors(g: Grid, seed: number): void {
  const rng = mulberry32((seed ^ 0xf100d) >>> 0);
  const n = g.n, mid = (n - 1) / 2;
  const all = [FLOOR.Concrete, FLOOR.Grass, FLOOR.Sand].sort(() => rng() - 0.5);
  const mats = rng() < 0.45 ? all : all.slice(0, 2);
  // Voronoi patches in the folded quadrant (|x|, |z|): symmetric on every map type
  const sites = Array.from({ length: mats.length + 2 + Math.floor(rng() * 2) }, (_, k) => ({ x: rng() * mid, z: rng() * mid, m: mats[k % mats.length] }));
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const ax = Math.abs(x - mid), az = Math.abs(z - mid);
    let best = sites[0], bd = Infinity;
    for (const s of sites) { const d = (s.x - ax) ** 2 + (s.z - az) ** 2; if (d < bd) { bd = d; best = s; } }
    g.floor[z * n + x] = best.m;
  }
  // lumps only where all four cells around a corner are plain open sand
  const open = (x: number, z: number) => {
    if (x < 0 || z < 0 || x >= n || z >= n) return false;
    const i = z * n + x;
    return g.floor[i] === FLOOR.Sand && g.type[i] === C.Floor && g.haz[i] === H.None;
  };
  const m = n + 1;
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) {
    g.sandW[z * m + x] = open(x - 1, z - 1) && open(x, z - 1) && open(x - 1, z) && open(x, z) ? 1 : 0;
  }
  g.sandPhase = rng() * 6.283;
}

function buildWorld(g: Grid, seed: number, rng: () => number): World {
  const n = g.n, o = g.origin, S = -o;
  const wx = (x: number) => o + x * CELL;
  const boxes: Box[] = [];
  paintFloors(g, seed);

  // floor strips (row runs of non-pit cells)
  for (let z = 0; z < n; z++) {
    let x = 0;
    while (x < n) {
      if (g.type[z * n + x] === C.Pit) { x++; continue; }
      const x0 = x;
      while (x < n && g.type[z * n + x] !== C.Pit) x++;
      boxes.push(makeBox('floor', wx(x0), -1, wx(z), wx(x), 0, wx(z + 1)));
    }
  }

  const ramps: Ramp[] = [];
  const pits: Rect[] = [];
  const fans: Fan[] = [];
  for (let i = 0; i < n * n; i++) {
    if (g.type[i] !== C.Fan) continue;
    // wind cell next to the housing tells the direction
    const x = i % n, z = (i / n) | 0;
    for (const [dx, dz] of DIRS) {
      const j = (z + dz) * n + (x + dx);
      if (x + dx < 0 || z + dz < 0 || x + dx >= n || z + dz >= n) continue;
      if (g.haz[j] === H.Wind && g.hdx[j] === dx && g.hdz[j] === dz) {
        const c = cellCenter(g, i);
        fans.push({ x: c.x, z: c.z, dx, dz });
        break;
      }
    }
  }
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = z * n + x, t = g.type[i];
      const x0 = wx(x), x1 = wx(x + 1), z0 = wx(z), z1 = wx(z + 1);
      if (t === C.Crate) boxes.push(makeBox('crate', x0, 0, z0, x1, 1.5, z1));
      else if (t === C.Fan) boxes.push(makeBox('fan', x0, 0, z0, x1, FAN_HEIGHT, z1));
      else if (t === C.Chunk) boxes.push(makeBox('chunk', x0, 0, z0, x1, 3, z1));
      else if (t === C.Platform) boxes.push(makeBox('platform', x0, 0, z0, x1, g.h[i], z1));
      else if (t === C.Pit) pits.push({ minX: x0, maxX: x1, minZ: z0, maxZ: z1 });
      else if (t === C.Ramp && g.rlo[i] === 0) {
        // low cell of a 2-cell ramp; high cell is one step uphill
        const dx = g.rdx[i], dz = g.rdz[i];
        const hx = x + dx, hz = z + dz;
        const minX = wx(Math.min(x, hx)), maxX = wx(Math.max(x, hx) + 1);
        const minZ = wx(Math.min(z, hz)), maxZ = wx(Math.max(z, hz) + 1);
        const h = g.rhi[hz * n + hx];
        ramps.push({
          minX, maxX, minZ, maxZ, y0: 0, y1: h,
          axis: dx !== 0 ? 'x' : 'z',
          dir: (dx !== 0 ? dx : dz) > 0 ? 1 : -1,
        });
      }
    }
  }

  // spawns: farthest-point sampling over safe floor cells
  const cands: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      if (g.type[z * n + x] !== C.Floor || g.haz[z * n + x] !== H.None) continue;
      let safe = true;
      for (let dz = -1; dz <= 1 && safe; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx >= 0 && zz >= 0 && xx < n && zz < n && g.type[zz * n + xx] === C.Pit) { safe = false; break; }
        }
      }
      if (safe) cands.push(z * n + x);
    }
  }
  const spawns: V3[] = [];
  const chosen: { x: number; z: number }[] = [];
  if (cands.length) chosen.push(cellCenter(g, cands[Math.floor(rng() * cands.length)]));
  while (chosen.length < Math.min(SPAWN_COUNT, cands.length)) {
    let best = cands[0], bestD = -1;
    for (const c of cands) {
      const p = cellCenter(g, c);
      let md = Infinity;
      for (const q of chosen) md = Math.min(md, Math.hypot(p.x - q.x, p.z - q.z));
      if (md > bestD) { bestD = md; best = c; }
    }
    chosen.push(cellCenter(g, best));
  }
  for (const c of chosen) spawns.push({ x: c.x, y: 1, z: c.z });
  if (spawns.length === 0) spawns.push({ x: 0, y: 1, z: 0 });

  // fence gaps: two 7.5 m openings per side, mirrored, the same cells on all four sides (fair on
  // symmetric maps). Real hazards: wide enough to blast someone through. Not right next to a spawn.
  const GAP = 3;
  const edgeCell = (side: number, k: number) => (side === 0 ? k : side === 1 ? (n - 1) * n + k : side === 2 ? k * n : k * n + n - 1);
  const spanOk = (k0: number, strict: boolean) => {
    for (let k = k0; k < k0 + GAP; k++) {
      for (let side = 0; side < 4; side++) {
        const i = edgeCell(side, k);
        if (g.type[i] !== C.Floor && g.type[i] !== C.Pit) return false; // open floor (or a pit) only
        if (g.haz[i] !== H.None) return false;
        if (strict) {
          const c = cellCenter(g, i);
          if (spawns.some((sp) => Math.hypot(sp.x - c.x, sp.z - c.z) < 4)) return false;
        }
      }
    }
    return true;
  };
  const gaps = new Array<boolean>(n).fill(false);
  const lo = 2, hi = Math.floor((n - GAP * 2) / 2) - 1; // the mirrored span never overlaps
  const order = Array.from({ length: Math.max(0, hi - lo + 1) }, (_, j) => lo + j).sort(() => rng() - 0.5);
  const mirror = (k: number) => n - GAP - k;
  const pick = order.find((k) => spanOk(k, true) && spanOk(mirror(k), true)) ?? order.find((k) => spanOk(k, false) && spanOk(mirror(k), false));
  if (pick !== undefined) for (let j = 0; j < GAP; j++) { gaps[pick + j] = true; gaps[mirror(pick) + j] = true; }
  boxes.push(...fenceBoxes(S, n, gaps));

  return { boxes, ramps, pits, fans, spawns, grid: g, seed, theme: Math.floor(rng() * THEME_COUNT) };
}
