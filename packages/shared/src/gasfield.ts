// Gas field: lingering gas as density on a grid over the arena.
// Gas is heavier than air: it levels out like a thick liquid, pours off
// platform edges, pools in pits and low ground, is blocked by walls, gets
// pushed by fans, and slowly fades. Fresh puffs fly first, then settle in here.
// Runs on the server (and in solo). Clients render the synced density.
import { TUNING } from './tuning';
import { C, H, CELL, isSolidCell, cellSurface, type World } from './world';

const G = TUNING.gas;
const SUB = Math.round(CELL / G.cell); // field cells per map cell along an axis (2)

export interface GasField {
  n: number;            // n x n cells
  cell: number;         // m
  origin: number;       // world x/z of cell 0's min edge
  d: Float32Array;      // density
  owner: Int8Array;     // player id who owns most of the gas here, -1 none
  surf: Float32Array;   // floor height under the gas (pits: pitFloor)
  solid: Uint8Array;    // walls / crates / chunks / fans
  windX: Int8Array;     // fan direction
  windZ: Int8Array;
  next: Float32Array;   // scratch
  active: number;       // cells with gas (for quick skips)
}

export function createField(world: World): GasField | null {
  const g = world.grid;
  if (!g) return null;
  const n = g.n * SUB, N = n * n;
  const f: GasField = {
    n, cell: G.cell, origin: g.origin,
    d: new Float32Array(N), owner: new Int8Array(N).fill(-1),
    surf: new Float32Array(N), solid: new Uint8Array(N),
    windX: new Int8Array(N), windZ: new Int8Array(N),
    next: new Float32Array(N), active: 0,
  };
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      const gi = ((z / SUB) | 0) * g.n + ((x / SUB) | 0);
      const t = g.type[gi];
      f.solid[i] = isSolidCell(t) ? 1 : 0;
      const s = cellSurface(g, gi);
      f.surf[i] = t === C.Pit ? G.pitFloor : Number.isFinite(s) ? s : 0;
      if (g.haz[gi] === H.Wind) { f.windX[i] = g.hdx[gi]; f.windZ[i] = g.hdz[gi]; }
    }
  }
  return f;
}

export function clearField(f: GasField): void {
  f.d.fill(0);
  f.owner.fill(-1);
  f.active = 0;
}

export function fieldIndex(f: GasField, x: number, z: number): number {
  const cx = Math.floor((x - f.origin) / f.cell), cz = Math.floor((z - f.origin) / f.cell);
  if (cx < 0 || cz < 0 || cx >= f.n || cz >= f.n) return -1;
  return cz * f.n + cx;
}

export function fieldCenter(f: GasField, i: number): { x: number; z: number } {
  return { x: f.origin + ((i % f.n) + 0.5) * f.cell, z: f.origin + (((i / f.n) | 0) + 0.5) * f.cell };
}

// add gas at a world point (into the nearest open cell if it lands in a wall)
export function deposit(f: GasField, x: number, z: number, amount: number, owner: number): void {
  let i = fieldIndex(f, x, z);
  if (i < 0) return;
  if (f.solid[i]) {
    const cx = i % f.n, cz = (i / f.n) | 0;
    i = -1;
    for (const [dx, dz] of NB) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= f.n || nz >= f.n) continue;
      const j = nz * f.n + nx;
      if (!f.solid[j]) { i = j; break; }
    }
    if (i < 0) return;
  }
  const before = f.d[i];
  f.d[i] = Math.min(G.maxDensity, before + amount);
  if (amount >= before * 0.6 || f.owner[i] < 0) f.owner[i] = owner;
}

// gas in a disc (mega cloud)
export function depositDisc(f: GasField, x: number, z: number, r: number, amount: number, owner: number): void {
  const r2 = r * r;
  for (let cz = 0; cz < f.n; cz++) {
    const wz = f.origin + (cz + 0.5) * f.cell;
    if (Math.abs(wz - z) > r) continue;
    for (let cx = 0; cx < f.n; cx++) {
      const wx = f.origin + (cx + 0.5) * f.cell;
      const dx = wx - x, dz = wz - z;
      if (dx * dx + dz * dz > r2) continue;
      const i = cz * f.n + cx;
      if (f.solid[i]) continue;
      const k = 1 - Math.sqrt(dx * dx + dz * dz) / r * 0.5;
      const before = f.d[i];
      f.d[i] = Math.min(G.maxDensity, before + amount * k);
      if (amount * k >= before * 0.6 || f.owner[i] < 0) f.owner[i] = owner;
    }
  }
}

const NB = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

// gscale: low gravity makes gas sink and spread more lazily
export function stepField(f: GasField, dt: number, gscale = 1): void {
  const n = f.n, d = f.d, next = f.next;
  const decay = Math.exp(-dt / G.decay);
  const g = 0.4 + 0.6 * gscale;
  const pourK = Math.min(0.24, G.pour * dt * g);
  const spreadK = Math.min(0.24, G.spread * dt * g);
  const fanK = Math.min(0.5, G.fanPush * dt);
  next.set(d);
  let active = 0;
  for (let i = 0; i < n * n; i++) {
    const di = d[i];
    if (di < G.minDensity * 0.1) continue;
    active++;
    const cx = i % n, cz = (i / n) | 0;
    const li = f.surf[i] + di * G.thickness;
    // downhill / level-out flow to each open neighbor (explicit, flux capped per neighbor)
    for (const [dx, dz] of NB) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const j = nz * n + nx;
      if (f.solid[j]) continue;
      const lj = f.surf[j] + d[j] * G.thickness;
      if (li <= lj) continue;
      // can only pour as much as sits above the neighbor's level
      const head = Math.min(di * G.thickness, li - lj);
      const k = f.surf[i] > f.surf[j] + 0.1 ? pourK : spreadK; // ledges pour, flat ground levels slowly
      const amt = Math.min(di * 0.25, (head / G.thickness) * k);
      if (amt <= 0) continue;
      next[i] -= amt;
      next[j] += amt;
      if (amt > d[j] * 0.5) f.owner[j] = f.owner[i];
    }
    // fans blow gas onward
    const wx = f.windX[i], wz = f.windZ[i];
    if (wx || wz) {
      const nx = cx + wx, nz = cz + wz;
      if (nx >= 0 && nz >= 0 && nx < n && nz < n) {
        const j = nz * n + nx;
        if (!f.solid[j]) {
          const amt = di * fanK;
          next[i] -= amt;
          next[j] += amt;
          if (amt > d[j] * 0.5) f.owner[j] = f.owner[i];
        }
      }
    }
  }
  for (let i = 0; i < n * n; i++) {
    let v = next[i] * decay;
    if (v < G.minDensity * 0.1) { v = 0; f.owner[i] = -1; }
    d[i] = Math.min(G.maxDensity, v);
  }
  f.active = active;
}

export interface GasSample { d: number; top: number; surf: number; owner: number; }

export function sampleField(f: GasField, x: number, z: number, out: GasSample): GasSample {
  const i = fieldIndex(f, x, z);
  if (i < 0 || f.solid[i]) { out.d = 0; out.top = -Infinity; out.surf = 0; out.owner = -1; return out; }
  out.d = f.d[i];
  out.surf = f.surf[i];
  out.top = f.surf[i] + f.d[i] * G.thickness;
  out.owner = f.owner[i];
  return out;
}

// ---- wire format: sparse cells, 4 bytes each [idx hi, idx lo, density*48, owner+1] ----
export function packField(f: GasField): Uint8Array {
  let count = 0;
  for (let i = 0; i < f.d.length; i++) if (f.d[i] >= G.minDensity) count++;
  const out = new Uint8Array(count * 4);
  let k = 0;
  for (let i = 0; i < f.d.length; i++) {
    const v = f.d[i];
    if (v < G.minDensity) continue;
    out[k++] = i >> 8;
    out[k++] = i & 255;
    out[k++] = Math.min(255, Math.round(v * 48));
    out[k++] = f.owner[i] + 1;
  }
  return out;
}

export function unpackField(bytes: Uint8Array, d: Float32Array, owner: Int8Array): void {
  d.fill(0);
  owner.fill(-1);
  for (let k = 0; k + 3 < bytes.length; k += 4) {
    const i = (bytes[k] << 8) | bytes[k + 1];
    if (i >= d.length) continue;
    d[i] = bytes[k + 2] / 48;
    owner[i] = bytes[k + 3] - 1;
  }
}
