// World geometry + navigation grid types. Procgen (mapgen.ts) emits World;
// sandboxWorld() stays as a fixed layout for physics tests.

export interface V3 { x: number; y: number; z: number; }

export type BoxKind = 'floor' | 'wall' | 'crate' | 'chunk' | 'platform' | 'fan';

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

// cell types (what the cell IS)
export const C = { Floor: 0, Pit: 1, Crate: 2, Chunk: 3, Platform: 4, Ramp: 5, Fan: 6 } as const;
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
}

export interface World {
  boxes: Box[];
  ramps: Ramp[];
  pits: Rect[];
  fans: Fan[];
  spawns: V3[];
  grid?: Grid;
  seed: number;
  theme: number;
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
      if (b.kind === 'floor') continue;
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

  return { boxes, ramps, pits: [], fans: [], spawns: [{ x: 0, y: 1, z: 0 }], seed: 0, theme: 0 };
}
