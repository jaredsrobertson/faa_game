// World geometry + navigation grid types. Procgen (mapgen.ts) emits World;
// sandboxWorld() stays as a fixed layout for physics tests.

export interface V3 { x: number; y: number; z: number; }

export type BoxKind = 'floor' | 'wall' | 'crate' | 'chunk' | 'platform' | 'fan' | 'fence';

export interface Box {
  kind: BoxKind;
  min: V3;
  max: V3;
}

export interface Ramp {
  minX: number; maxX: number;
  minZ: number; maxZ: number;
  y0: number;   // height at low end
  y1: number;   // height at high end
  axis: 'x' | 'z'; // axis along which height changes
  dir: 1 | -1;     // 1: height rises toward max coord, -1: toward min coord
}

export interface Rect { minX: number; maxX: number; minZ: number; maxZ: number; }

export interface Fan { x: number; z: number; dx: number; dz: number; }

export const CELL = 2.5; // m per grid cell
export const FAN_HEIGHT = 1.4; // m fan housing (solid, jumpable onto)
export const FENCE_H = 2.6;    // m arena fence: a normal jump (even fart-gliding) can't clear it, low gravity can
export const FENCE_T = 0.3;    // m collision thickness (bars drawn inside it; fast spheres are sub-stepped, see stepPlayer)

// cell types (what the cell IS)
export const C = { Floor: 0, Pit: 1, Crate: 2, Chunk: 3, Platform: 4, Ramp: 5, Fan: 6 } as const;
// floor material per cell (what the floor is MADE OF). Sand is lumpy.
export const FLOOR = { Concrete: 0, Grass: 1, Sand: 2 } as const;
// hazards layered on walkable cells (what the cell DOES)
export const H = { None: 0, Pad: 1, Slick: 2, Wind: 3 } as const;

export interface Grid {
  n: number;           // n x n cells
  origin: number;      // world x/z of cell 0's min edge
  type: Uint8Array;
  h: Float32Array;     // surface height (platform height)
  rdx: Int8Array;      // ramp uphill direction
  rdz: Int8Array;
  rlo: Float32Array;   // ramp height at downhill edge
  rhi: Float32Array;   // ramp height at uphill edge
  haz: Uint8Array;     // H.*
  hdx: Int8Array;      // wind direction
  hdz: Int8Array;
  floor: Uint8Array;   // FLOOR.* per cell
  sandW: Uint8Array;   // (n+1)^2 grid corners: 1 where all four cells around are open sand (lumps fade to flat elsewhere)
  sandPhase: number;   // per-arena offset of the lump pattern
  // upper level: a slab floating over the ground cell (split level mezzanines, pipes). Ground keeps going underneath.
  deck: Float32Array;  // walk height of the slab here, 0 = no deck
  dwall: Uint8Array;   // deck edges with a wall (pipe sides): 1 +x, 2 -x, 4 +z, 8 -z
}

export type ArenaKind = 'flat' | 'split' | 'corkscrew' | 'pipes';
export const ARENAS: ArenaKind[] = ['flat', 'split', 'corkscrew', 'pipes'];
export type ArenaPick = ArenaKind | 'random';
export const ARENA_NAMES: Record<ArenaPick, string> = { random: 'RANDOM', flat: 'FLAT', split: 'SPLIT LEVEL', corkscrew: 'CORKSCREW', pipes: 'PIPES' };
export const DECK_H = 4.5;    // m: upper level walk height
export const DECK_T = 0.5;    // m: slab thickness
export const PIPE_WALL = 1.2; // m: pipe side walls above the deck

export interface World {
  boxes: Box[];
  ramps: Ramp[];
  pits: Rect[];
  fans: Fan[];
  spawns: V3[];
  grid?: Grid;
  seed: number;
  theme: number;
  arena: ArenaKind;
}

export function cellAt(g: Grid, wx: number, wz: number): number {
  const x = Math.floor((wx - g.origin) / CELL);
  const z = Math.floor((wz - g.origin) / CELL);
  if (x < 0 || z < 0 || x >= g.n || z >= g.n) return -1;
  return z * g.n + x;
}

export function cellAtClamped(g: Grid, wx: number, wz: number): number {
  const x = Math.min(g.n - 1, Math.max(0, Math.floor((wx - g.origin) / CELL)));
  const z = Math.min(g.n - 1, Math.max(0, Math.floor((wz - g.origin) / CELL)));
  return z * g.n + x;
}

export function cellCenter(g: Grid, i: number): { x: number; z: number } {
  const x = i % g.n, z = (i / g.n) | 0;
  return { x: g.origin + (x + 0.5) * CELL, z: g.origin + (z + 0.5) * CELL };
}

export function isWalkable(t: number): boolean {
  return t === C.Floor || t === C.Ramp || t === C.Platform;
}

export function isSolidCell(t: number): boolean {
  return t === C.Crate || t === C.Chunk || t === C.Fan;
}

// Surface height of a walkable cell (ramps: average), -Infinity for pits, NaN for solids.
export function cellSurface(g: Grid, i: number): number {
  const t = g.type[i];
  if (t === C.Floor) return 0;
  if (t === C.Platform) return g.h[i];
  if (t === C.Ramp) return (g.rlo[i] + g.rhi[i]) / 2;
  if (t === C.Pit) return -Infinity;
  return NaN;
}

// ---- navigation over both levels: node = cell (ground) or N + cell (deck) ----
export const wallBit = (dx: number, dz: number) => (dx > 0 ? 1 : dx < 0 ? 2 : dz > 0 ? 4 : 8);

// node under a sphere at (x, y, z): the deck if it's standing on (or over) one
export function navNode(g: Grid, x: number, y: number, z: number): number {
  const c = cellAtClamped(g, x, z);
  return g.deck[c] > 0 && y > g.deck[c] - 0.6 ? g.n * g.n + c : c;
}

// walk height at a node's edge facing (dx,dz); NaN = can't leave that way
function nodeEdge(g: Grid, node: number, dx: number, dz: number): number {
  const N = g.n * g.n;
  if (node < N) return edgeHeight(g, node, dx, dz);
  const c = node - N;
  return g.dwall[c] & wallBit(dx, dz) ? NaN : g.deck[c];
}

// The node reached by leaving `node` one cell in (dx,dz), or -1. Walks level, climbs <= 0.3 m, drops any height.
export function navStep(g: Grid, node: number, dx: number, dz: number): number {
  const n = g.n, N = n * n, c = node % N;
  const x = (c % n) + dx, z = ((c / n) | 0) + dz;
  if (x < 0 || z < 0 || x >= n || z >= n) return -1;
  const ha = nodeEdge(g, node, dx, dz);
  if (Number.isNaN(ha)) return -1;
  const j = z * n + x;
  const d = g.deck[j];
  if (d > 0 && d <= ha + 0.3) return g.dwall[j] & wallBit(-dx, -dz) ? -1 : N + j; // onto the deck (level, or dropped onto it)
  const hb = edgeHeight(g, j, -dx, -dz);
  if (Number.isNaN(hb) || hb > ha + 0.3) return -1;
  return j;
}

export const nodeCenter = (g: Grid, node: number) => cellCenter(g, node % (g.n * g.n));

// Height of cell i's surface at its edge facing (dx,dz). NaN = can't cross that edge.
export function edgeHeight(g: Grid, i: number, dx: number, dz: number): number {
  const t = g.type[i];
  if (t === C.Floor) return 0;
  if (t === C.Platform) return g.h[i];
  if (t === C.Ramp) {
    if (dx === g.rdx[i] && dz === g.rdz[i]) return g.rhi[i];
    if (dx === -g.rdx[i] && dz === -g.rdz[i]) return g.rlo[i];
    return NaN; // ramp sides
  }
  return NaN;
}

// Can a sphere move from cell a to neighbor b (b = a + (dx,dz))? Drops allowed, climbs <= 0.3 m.
export function canStep(g: Grid, a: number, b: number, dx: number, dz: number): boolean {
  const ha = edgeHeight(g, a, dx, dz);
  const hb = edgeHeight(g, b, -dx, -dz);
  if (Number.isNaN(ha) || Number.isNaN(hb)) return false;
  return hb <= ha + 0.3;
}

const box = (
  kind: BoxKind,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
): Box => ({ kind, min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });

export function wallBoxes(S: number, H_ = 4, T = 1): Box[] {
  return [
    box('wall', -S - T, 0, -S - T, S + T, H_, -S),
    box('wall', -S - T, 0, S, S + T, H_, S + T),
    box('wall', -S - T, 0, -S, -S, H_, S),
    box('wall', S, 0, -S, S + T, H_, S),
  ];
}

// Arena fence: thin wrought-iron segments just outside the grid, with open gaps.
// gaps[k] = true: the cell k along every side is open (same cells on all four sides).
export function fenceBoxes(S: number, n: number, gaps: boolean[]): Box[] {
  const out: Box[] = [];
  const at = (k: number) => -S + k * CELL;
  const T = FENCE_T;
  for (let side = 0; side < 4; side++) {
    let k = 0;
    while (k < n) {
      if (gaps[k]) { k++; continue; }
      const k0 = k;
      while (k < n && !gaps[k]) k++;
      // runs touching a corner extend through it so corners are closed
      const a = k0 === 0 ? -S - T : at(k0), b = k === n ? S + T : at(k);
      if (side === 0) out.push(box('fence', a, 0, -S - T, b, FENCE_H, -S));
      else if (side === 1) out.push(box('fence', a, 0, S, b, FENCE_H, S + T));
      else if (side === 2) out.push(box('fence', -S - T, 0, a, -S, FENCE_H, b));
      else out.push(box('fence', S, 0, a, S + T, FENCE_H, b));
    }
  }
  return out;
}

// Sand lumps: gentle sphere-sized rises, 0..SAND_H above the flat floor, fading to flat at the
// edge of every sand patch (so ramps, crates, pads and other floors meet it cleanly).
export const SAND_H = 0.22;
const SAND_K = 2.2; // rad/m: one lump is ~1.4 m across
export function sandHeight(world: World, x: number, z: number): number {
  const g = world.grid;
  if (!g) return 0;
  const fx = (x - g.origin) / CELL, fz = (z - g.origin) / CELL;
  const cx = Math.floor(fx), cz = Math.floor(fz);
  if (cx < 0 || cz < 0 || cx >= g.n || cz >= g.n) return 0;
  const m = g.n + 1, i = cz * m + cx;
  const w00 = g.sandW[i], w10 = g.sandW[i + 1], w01 = g.sandW[i + m], w11 = g.sandW[i + m + 1];
  if (!(w00 | w10 | w01 | w11)) return 0;
  const tx = fx - cx, tz = fz - cz;
  const w = (w00 * (1 - tx) + w10 * tx) * (1 - tz) + (w01 * (1 - tx) + w11 * tx) * tz;
  const p = g.sandPhase;
  const nse = Math.sin(x * SAND_K + p) * Math.sin(z * SAND_K * 0.93 + p * 1.7) * 0.7 + Math.sin((x + z) * SAND_K * 0.47 + p * 0.6) * 0.3;
  return w * SAND_H * (0.5 + 0.5 * nse);
}

export { box as makeBox };

export function pointInBox(b: Box, x: number, y: number, z: number, pad = 0): boolean {
  return x > b.min.x - pad && x < b.max.x + pad && y > b.min.y - pad && y < b.max.y + pad && z > b.min.z - pad && z < b.max.z + pad;
}

// Is the straight segment a->b blocked by any solid (non-floor) box? Used for mega line of sight.
export function segmentBlocked(world: World, ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const steps = Math.max(1, Math.ceil(len / 0.25));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
    for (const b of world.boxes) {
      if (b.kind === 'floor' || b.kind === 'fence') continue; // fence bars don't stop a blast
      if (pointInBox(b, x, y, z)) return true;
    }
  }
  return false;
}

// Fixed layout used by physics smoke tests.
export function sandboxWorld(): World {
  const S = 30;
  const boxes: Box[] = [box('floor', -S, -1, -S, S, 0, S), ...wallBoxes(S)];

  const crate = (cx: number, cz: number) =>
    boxes.push(box('crate', cx - 1.25, 0, cz - 1.25, cx + 1.25, 1.5, cz + 1.25));
  crate(-8, -4); crate(-5.5, -4); crate(10, 6); crate(4, -14);
  crate(-14, 10); crate(16, -10); crate(-2, 18);

  boxes.push(box('chunk', -20, 0, -2, -15, 3, -0.75));
  boxes.push(box('chunk', 6, 0, 12, 7.25, 3, 20));
  boxes.push(box('chunk', -4, 0, -22, 6, 3, -20.75));

  boxes.push(box('platform', 12, 0, 14, 24, 1.5, 24));
  boxes.push(box('platform', -26, 0, -26, -16, 3, -18));

  const ramps: Ramp[] = [
    { minX: 14, maxX: 19, minZ: 9, maxZ: 14, y0: 0, y1: 1.5, axis: 'z', dir: 1 },
    { minX: -16, maxX: -11, minZ: -24, maxZ: -20, y0: 0, y1: 3, axis: 'x', dir: -1 },
  ];

  return { boxes, ramps, pits: [], fans: [], spawns: [{ x: 0, y: 1, z: 0 }], seed: 0, theme: 0, arena: 'flat' };
}
