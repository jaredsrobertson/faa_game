// Seeded, mirrored arena generator. Same seed (+ arena pick) -> identical World on every machine.
// Four arena types share one recipe: lay out the type's structure (decks, rings, towers + pipes),
// then fill the rest of the floor with cover, pits and hazards.
import { mulberry32 } from './rng';
import {
  ARENAS, C, H, FLOOR, CELL, DECK_H, DECK_T, PIPE_WALL, FAN_HEIGHT, cellCenter, isWalkable, makeBox, fenceBoxes, navStep,
  type ArenaKind, type ArenaPick, type Box, type Fan, type Grid, type Ramp, type Rect, type V3, type World,
} from './world';
import { TUNING } from './tuning';

export const THEME_COUNT = 4;
const SPAWN_COUNT = 12;
export const SOLO_N = 22, ONLINE_N = 34; // 55 m / 85 m arenas

function emptyGrid(n: number): Grid {
  const N = n * n;
  return {
    n, origin: -(n * CELL) / 2,
    type: new Uint8Array(N), h: new Float32Array(N),
    rdx: new Int8Array(N), rdz: new Int8Array(N),
    rlo: new Float32Array(N), rhi: new Float32Array(N),
    haz: new Uint8Array(N), hdx: new Int8Array(N), hdz: new Int8Array(N),
    floor: new Uint8Array(N), sandW: new Uint8Array((n + 1) * (n + 1)), sandPhase: 0,
    deck: new Float32Array(N), dwall: new Uint8Array(N),
  };
}

// which arena a pick means (random: decided by the seed, so every machine agrees)
export function resolveArena(seed: number, pick: ArenaPick = 'random'): ArenaKind {
  if (pick !== 'random' && ARENAS.includes(pick)) return pick;
  return ARENAS[Math.floor(mulberry32((seed ^ 0xa7e4a) >>> 0)() * ARENAS.length)];
}

// online: the big arena. hazards=false: same kind of arena without fans, jump pads or slick floor
export function generateWorld(seed: number, online: boolean, hazards = true, pick: ArenaPick = 'random'): World {
  const n = online ? ONLINE_N : SOLO_N;
  const arena = resolveArena(seed, pick);
  const rng = mulberry32(seed);
  const fourWay = arena === 'corkscrew' || arena === 'pipes' || rng() < 0.5;
  for (let attempt = 0; attempt < 80; attempt++) {
    const g = tryGrid(n, rng, fourWay, hazards, arena);
    if (validateGrid(g)) return buildWorld(g, seed, rng, arena);
  }
  return buildWorld(emptyGrid(n), seed, rng, arena); // fallback: open room
}

function tryGrid(n: number, rng: () => number, fourWay: boolean, hazards: boolean, arena: ArenaKind): Grid {
  const g = emptyGrid(n);
  const qx = n / 2, qz = fourWay ? n / 2 : n;
  const scale = n / 20; // fill counts grow with the arena
  const ri = (a: number, b: number) => a + Math.floor(rng() * (b - a + 1));
  const rs = (a: number, b: number) => ri(Math.round(a * scale), Math.round(b * scale));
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
  const underDeck = (x: number, z: number, rad = 0) => {
    for (let dz = -rad; dz <= rad; dz++) for (let dx = -rad; dx <= rad; dx++) {
      if (inGrid(x + dx, z + dz) && g.deck[(z + dz) * n + x + dx] > 0) return true;
    }
    return false;
  };

  // mirror copies: [x, z, sx, sz]
  const copies = (x: number, z: number): [number, number, number, number][] => {
    const out: [number, number, number, number][] = [[x, z, 1, 1], [n - 1 - x, z, -1, 1]];
    if (fourWay) out.push([x, n - 1 - z, 1, -1], [n - 1 - x, n - 1 - z, -1, -1]);
    return out;
  };
  // write a cell + its mirror copies (ramp directions flip with the mirror)
  const set = (x: number, z: number, type: number, h = 0, rdx = 0, rdz = 0, rlo = 0, rhi = 0) => {
    for (const [mx, mz, sx, sz] of copies(x, z)) {
      const i = mz * n + mx;
      g.type[i] = type; g.h[i] = h;
      g.rdx[i] = rdx * sx; g.rdz[i] = rdz * sz;
      g.rlo[i] = rlo; g.rhi[i] = rhi;
    }
  };
  // a deck cell + mirrors; walls: bits of wallBit (they flip with the mirror)
  const setDeck = (x: number, z: number, h: number, walls = 0) => {
    for (const [mx, mz, sx, sz] of copies(x, z)) {
      let w = 0;
      if (walls & 1) w |= sx > 0 ? 1 : 2;
      if (walls & 2) w |= sx > 0 ? 2 : 1;
      if (walls & 4) w |= sz > 0 ? 4 : 8;
      if (walls & 8) w |= sz > 0 ? 8 : 4;
      g.deck[mz * n + mx] = h; g.dwall[mz * n + mx] = w;
    }
  };
  // a straight ramp: `len` cells from (x,z) going uphill (ux,uz), climbing h0 -> h1. Mirrored unless raw.
  const ramp = (x: number, z: number, ux: number, uz: number, len: number, h0: number, h1: number, raw = false) => {
    for (let k = 0; k < len; k++) {
      const lo = h0 + ((h1 - h0) * k) / len, hi = h0 + ((h1 - h0) * (k + 1)) / len;
      const cx = x + ux * k, cz = z + uz * k;
      if (raw) {
        const i = cz * n + cx;
        g.type[i] = C.Ramp; g.h[i] = 0; g.rdx[i] = ux; g.rdz[i] = uz; g.rlo[i] = lo; g.rhi[i] = hi;
      } else set(cx, cz, C.Ramp, 0, ux, uz, lo, hi);
    }
  };
  // ramp candidates climbing onto the edge of a rectangle (x0..x0+w-1, z0..z0+d-1): [x, z, ux, uz] of the low cell
  const rampSpots = (x0: number, z0: number, w: number, d: number, len: number) => {
    const out: [number, number, number, number][] = [];
    for (let x = x0; x < x0 + w; x++) { out.push([x, z0 - len, 0, 1]); out.push([x, z0 + d + len - 1, 0, -1]); }
    for (let z = z0; z < z0 + d; z++) { out.push([x0 - len, z, 1, 0]); out.push([x0 + w + len - 1, z, -1, 0]); }
    return out.filter(([x, z, ux, uz]) => {
      for (let k = -1; k < len; k++) { // the run plus a free foot cell before it
        const cx = x + ux * k, cz = z + uz * k;
        if (!free(cx, cz) || underDeck(cx, cz)) return false;
      }
      return true;
    });
  };

  // ======== structure ========
  if (arena === 'split') {
    // mezzanine decks over part of the floor, reached by long ramps; pillars hold them up
    const decks = fourWay ? 1 : ri(1, 2);
    for (let k = 0; k < decks; k++) {
      for (let tries = 0; tries < 30; tries++) {
        const w = rs(4, 6), d = rs(3, 5);
        const x0 = rng() < 0.5 ? qx - w : ri(1, qx - w); // often spans the middle: one big deck
        const z0 = ri(1, qz - d - 1);
        let ok = true;
        for (let z = z0 - 1; z <= z0 + d && ok; z++) for (let x = x0 - 1; x <= x0 + w && ok; x++) if (inGrid(x, z) && g.deck[z * n + x] > 0) ok = false;
        if (!ok) continue;
        const spots = rampSpots(x0, z0, w, d, 3);
        if (spots.length < 1) continue;
        for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) setDeck(x, z, DECK_H);
        const [rx, rz, ux, uz] = spots[Math.floor(rng() * spots.length)];
        ramp(rx, rz, ux, uz, 3, 0, DECK_H);
        // pillars at the outer corners (cover underneath, holds the deck up)
        for (const [px, pz] of [[x0, z0], [x0, z0 + d - 1]]) if (free(px, pz) && x0 !== qx - w) set(px, pz, C.Chunk, DECK_H - DECK_T);
        break;
      }
    }
  } else if (arena === 'corkscrew') {
    // a square ziggurat: three rings stepping up to a top plateau, ramps winding round it
    const m0 = Math.round(n * 0.14), rw = n >= 30 ? 4 : 3;
    const lv = [2, 4, 6];
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
      const ring = Math.min(x, z, n - 1 - x, n - 1 - z) - m0; // 0.. inward
      if (ring < 0) continue;
      const level = Math.min(2, Math.floor(ring / rw));
      const i = z * n + x;
      g.type[i] = C.Platform; g.h[i] = lv[level];
    }
    // ramps: radial, climbing onto the next ring; each step turns a quarter (it spirals). 180° copies.
    for (let step = 0; step < 3; step++) {
      const inner = m0 + step * rw; // first cell of the ring being climbed onto
      const h0 = step === 0 ? 0 : lv[step - 1], h1 = lv[step];
      const sides = step === 0 ? [0, 1, 2, 3] : [step % 4, (step + 2) % 4];
      for (const side of sides) {
        const lo = m0 + step * rw, hi = n - 1 - lo; // the upper ring's side runs lo..hi
        const along = lo + Math.round((hi - lo) * [0.3, 0.55, 0.75][step]);
        // side 0: climbing +z from below (z small), 1: -x from the right, 2: -z from above, 3: +x from the left
        const L = 2;
        if (side === 0) ramp(along, inner - L, 0, 1, L, h0, h1, true);
        else if (side === 2) ramp(n - 1 - along, n - 1 - inner + L, 0, -1, L, h0, h1, true);
        else if (side === 1) ramp(n - 1 - inner + L, along, -1, 0, L, h0, h1, true);
        else ramp(inner - L, n - 1 - along, 1, 0, L, h0, h1, true);
      }
    }
  } else if (arena === 'pipes') {
    // four towers out near the corners, joined by long pipes running over the floor
    for (let tries = 0; tries < 30; tries++) {
      const w = 3, d = 3, far = Math.max(1, Math.round(qx * 0.3));
      const x0 = ri(1, far), z0 = ri(1, far);
      let ok = true;
      for (let z = z0; z < z0 + d && ok; z++) for (let x = x0; x < x0 + w && ok; x++) if (!free(x, z)) ok = false;
      if (!ok) continue;
      for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) set(x, z, C.Platform, DECK_H);
      // pipes to the mirrored towers: across x (row through the tower's middle) and across z
      const pz = z0 + 1, px = x0 + 1;
      for (let x = x0 + w; x < qx; x++) setDeck(x, pz, DECK_H, 4 | 8);
      for (let z = z0 + d; z < qz; z++) setDeck(px, z, DECK_H, 1 | 2);
      const spots = rampSpots(x0, z0, w, d, 3); // (never under a pipe)
      if (!spots.length) {
        for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) set(x, z, C.Floor);
        g.deck.fill(0); g.dwall.fill(0);
        continue;
      }
      const [rx, rz, ux, uz] = spots[Math.floor(rng() * spots.length)];
      ramp(rx, rz, ux, uz, 3, 0, DECK_H);
      break;
    }
  }

  // ======== fill ========
  // ---- low platforms + their ramps (flat / split only) ----
  const plats = arena === 'flat' || arena === 'split' ? rs(1, 2) : 0;
  for (let k = 0; k < plats; k++) {
    for (let tries = 0; tries < 25; tries++) {
      const w = ri(2, 3), d = ri(2, 3);
      const x0 = ri(0, qx - w), z0 = ri(0, qz - d);
      let ok = true;
      for (let z = z0; z < z0 + d && ok; z++) {
        for (let x = x0; x < x0 + w && ok; x++) {
          if (!free(x, z) || near(x, z, [C.Platform, C.Ramp]) || underDeck(x, z, 1)) ok = false;
        }
      }
      if (!ok) continue;
      const valid = rampSpots(x0, z0, w, d, 2);
      if (valid.length === 0) continue;
      const h = rng() < 0.5 ? 1.5 : 3;
      for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) set(x, z, C.Platform, h);
      const [lx, lz, ux, uz] = valid[Math.floor(rng() * valid.length)];
      ramp(lx, lz, ux, uz, 2, 0, h);
      break;
    }
  }

  // ---- wall chunks (3 m cover) ----
  const chunks = arena === 'flat' ? rs(2, 3) : rs(1, 2);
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
  const crates = arena === 'flat' ? rs(3, 6) : rs(2, 4);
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
    for (const [mx, mz, sx, sz] of copies(x, z)) {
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

  // ---- jump pads (never under a deck: they'd fire you into its underside). Split level: one by each deck ----
  const pads = arena === 'flat' ? 1 : 2;
  for (let k = 0; k < pads; k++) {
    for (let tries = 0; tries < 40; tries++) {
      const x = ri(1, qx - 1), z = ri(1, qz - 1);
      if (!hazFree(x, z) || near(x, z, [C.Pit, C.Ramp, C.Fan]) || underDeck(x, z, 1)) continue;
      if (arena === 'split' && k === 0 && !underDeck(x, z, 3)) continue;
      setHaz(x, z, H.Pad);
      break;
    }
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

// Every walkable spot, on both levels, must be reachable from every other (forward + reverse BFS).
export function validateGrid(g: Grid): boolean {
  const n = g.n, N = n * n;
  let walkable = 0, nodes = 0, start = -1;
  for (let i = 0; i < N; i++) {
    if (isWalkable(g.type[i])) {
      walkable++;
      if (start < 0 && g.type[i] === C.Floor) start = i;
    }
    if (g.deck[i] > 0) nodes++;
  }
  nodes += walkable;
  if (start < 0 || walkable / N < 0.55) return false;
  // reverse edges
  const rev: number[][] = Array.from({ length: 2 * N }, () => []);
  for (let a = 0; a < 2 * N; a++) {
    if (a < N ? !isWalkable(g.type[a]) : !(g.deck[a - N] > 0)) continue;
    for (const [dx, dz] of DIRS) { const b = navStep(g, a, dx, dz); if (b >= 0) rev[b].push(a); }
  }
  const bfs = (back: boolean) => {
    const seen = new Uint8Array(2 * N);
    const queue = [start];
    seen[start] = 1;
    let count = 0;
    while (queue.length) {
      const cur = queue.pop()!;
      count++;
      const next = back ? rev[cur] : DIRS.map(([dx, dz]) => navStep(g, cur, dx, dz));
      for (const ni of next) if (ni >= 0 && !seen[ni]) { seen[ni] = 1; queue.push(ni); }
    }
    return count;
  };
  return bfs(false) === nodes && bfs(true) === nodes;
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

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

function buildWorld(g: Grid, seed: number, rng: () => number, arena: ArenaKind): World {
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
  // solid cells: one box per row run of the same kind and height (fewer boxes = cheaper collision)
  const kindOf = (t: number): Box['kind'] | null => (t === C.Crate ? 'crate' : t === C.Fan ? 'fan' : t === C.Chunk ? 'chunk' : t === C.Platform ? 'platform' : null);
  const heightOf = (i: number) => (g.type[i] === C.Crate ? 1.5 : g.type[i] === C.Fan ? FAN_HEIGHT : g.h[i]);
  for (let z = 0; z < n; z++) {
    let x = 0;
    while (x < n) {
      const i = z * n + x, k = kindOf(g.type[i]);
      if (!k) { x++; continue; }
      const h = heightOf(i), x0 = x;
      while (x < n && g.type[z * n + x] === g.type[i] && heightOf(z * n + x) === h) x++;
      boxes.push(makeBox(k, wx(x0), 0, wx(z), wx(x), h, wx(z + 1)));
    }
  }
  // decks: row runs of slab; pipe walls: runs along their edge
  for (let z = 0; z < n; z++) {
    let x = 0;
    while (x < n) {
      const h = g.deck[z * n + x];
      if (!(h > 0)) { x++; continue; }
      const x0 = x;
      while (x < n && g.deck[z * n + x] === h) x++;
      boxes.push(makeBox('platform', wx(x0), h - DECK_T, wx(z), wx(x), h, wx(z + 1)));
    }
  }
  const WT = 0.25;
  for (const bit of [1, 2, 4, 8]) {
    const alongX = bit >= 4; // a wall on a z face runs along x
    for (let a = 0; a < n; a++) {
      let b = 0;
      while (b < n) {
        const i = alongX ? a * n + b : b * n + a;
        if (!(g.dwall[i] & bit)) { b++; continue; }
        const h = g.deck[i], b0 = b;
        while (b < n && (g.dwall[alongX ? a * n + b : b * n + a] & bit)) b++;
        if (alongX) {
          const zEdge = bit === 4 ? wx(a + 1) : wx(a);
          boxes.push(makeBox('wall', wx(b0), h, bit === 4 ? zEdge - WT : zEdge, wx(b), h + PIPE_WALL, bit === 4 ? zEdge : zEdge + WT));
        } else {
          const xEdge = bit === 1 ? wx(a + 1) : wx(a);
          boxes.push(makeBox('wall', bit === 1 ? xEdge - WT : xEdge, h, wx(b0), bit === 1 ? xEdge : xEdge + WT, h + PIPE_WALL, wx(b)));
        }
      }
    }
  }
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = z * n + x, t = g.type[i];
      const x0 = wx(x), x1 = wx(x + 1), z0 = wx(z), z1 = wx(z + 1);
      if (t === C.Pit) pits.push({ minX: x0, maxX: x1, minZ: z0, maxZ: z1 });
      else if (t === C.Ramp) {
        // the low cell of a ramp run: walk uphill while the next cell carries on the slope
        const dx = g.rdx[i], dz = g.rdz[i];
        const px = x - dx, pz = z - dz, pi = pz * n + px;
        const prevOn = px >= 0 && pz >= 0 && px < n && pz < n && g.type[pi] === C.Ramp && g.rdx[pi] === dx && g.rdz[pi] === dz && g.rhi[pi] === g.rlo[i];
        if (prevOn) continue;
        let hx = x, hz = z;
        for (;;) {
          const nx = hx + dx, nz = hz + dz, ni = nz * n + nx;
          if (nx < 0 || nz < 0 || nx >= n || nz >= n || g.type[ni] !== C.Ramp || g.rdx[ni] !== dx || g.rdz[ni] !== dz || g.rlo[ni] !== g.rhi[hz * n + hx]) break;
          hx = nx; hz = nz;
        }
        ramps.push({
          minX: wx(Math.min(x, hx)), maxX: wx(Math.max(x, hx) + 1),
          minZ: wx(Math.min(z, hz)), maxZ: wx(Math.max(z, hz) + 1),
          y0: g.rlo[i], y1: g.rhi[hz * n + hx],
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

  return { boxes, ramps, pits, fans, spawns, grid: g, seed, theme: Math.floor(rng() * THEME_COUNT), arena };
}
