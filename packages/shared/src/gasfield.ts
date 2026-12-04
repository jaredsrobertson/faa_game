// Gas field: lingering gas as density on a grid over the arena.
// Gas is heavier than air: it levels out like a thick liquid, pours off
// platform edges, pools in pits and low ground, is blocked by walls, gets
// pushed by fans, and slowly fades. Fresh puffs fly first, then settle in here.
// Runs on the server (and in solo). Clients render the synced density.
// Two layers where the arena has an upper level: index < N is the ground, N + cell is the deck
// over that cell. Deck gas pours off the deck's open edges down onto the ground layer.
import { TUNING } from './tuning';
import { C, H, CELL, isSolidCell, cellSurface, wallBit, type World } from './world';

const G = TUNING.gas;
const SUB = Math.round(CELL / G.cell); // field cells per map cell along an axis (2)

export interface GasField {
  n: number;            // n x n cells per layer
  layers: number;       // 1, or 2 with an upper level
  deckH: Float32Array;  // per (ground) cell: deck walk height, 0 = none
  walls: Uint8Array;    // per (ground) cell: deck edges with a pipe wall (wallBit)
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
  const layers = g.deck.some((h) => h > 0) ? 2 : 1, M = N * layers;
  const f: GasField = {
    n, layers, deckH: new Float32Array(N), walls: new Uint8Array(N), cell: G.cell, origin: g.origin,
    d: new Float32Array(M), owner: new Int8Array(M).fill(-1),
    surf: new Float32Array(M), solid: new Uint8Array(M),
    windX: new Int8Array(M), windZ: new Int8Array(M),
    next: new Float32Array(M), active: 0,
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
      const dh = g.deck[gi];
      f.deckH[i] = dh;
      if (layers > 1) {
        f.solid[N + i] = dh > 0 ? 0 : 1;
        f.surf[N + i] = dh;
        // a field cell is half a map cell: only the half on that edge gets its wall
        const sx = x % SUB, sz = z % SUB, w = g.dwall[gi];
        f.walls[i] = (w & 1 && sx === SUB - 1 ? 1 : 0) | (w & 2 && sx === 0 ? 2 : 0) | (w & 4 && sz === SUB - 1 ? 4 : 0) | (w & 8 && sz === 0 ? 8 : 0);
      }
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

// the layer cell at a point: the deck's if it's at (or above) deck level there
export function fieldIndexAt(f: GasField, x: number, y: number, z: number): number {
  const i = fieldIndex(f, x, z);
  return i >= 0 && f.layers > 1 && f.deckH[i] > 0 && y > f.deckH[i] - 0.6 ? f.n * f.n + i : i;
}

export function fieldCenter(f: GasField, i: number): { x: number; z: number } {
  i %= f.n * f.n;
  return { x: f.origin + ((i % f.n) + 0.5) * f.cell, z: f.origin + (((i / f.n) | 0) + 0.5) * f.cell };
}

// add gas at a world point (into the nearest open cell if it lands in a wall)
export function deposit(f: GasField, x: number, y: number, z: number, amount: number, owner: number): void {
  let i = fieldIndexAt(f, x, y, z);
  if (i < 0) return;
  if (f.solid[i]) {
    const N = f.n * f.n, base = i >= N ? N : 0, c = i - base;
    const cx = c % f.n, cz = (c / f.n) | 0;
    i = -1;
    for (const [dx, dz] of NB) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= f.n || nz >= f.n) continue;
      const j = base + nz * f.n + nx;
      if (!f.solid[j]) { i = j; break; }
    }
    if (i < 0) return;
  }
  const before = f.d[i];
  f.d[i] = Math.min(G.maxDensity, before + amount);
  if (amount >= before * 0.6 || f.owner[i] < 0) f.owner[i] = owner;
}

// gas in a disc (mega cloud)
export function depositDisc(f: GasField, x: number, y: number, z: number, r: number, amount: number, owner: number): void {
  const N = f.n * f.n;
  const r2 = r * r;
  for (let cz = 0; cz < f.n; cz++) {
    const wz = f.origin + (cz + 0.5) * f.cell;
    if (Math.abs(wz - z) > r) continue;
    for (let cx = 0; cx < f.n; cx++) {
      const wx = f.origin + (cx + 0.5) * f.cell;
      const dx = wx - x, dz = wz - z;
      if (dx * dx + dz * dz > r2) continue;
      let i = cz * f.n + cx;
      if (f.layers > 1 && f.deckH[i] > 0 && y > f.deckH[i] - 0.6) i += N; // on the deck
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
  const n = f.n, N = n * n, M = N * f.layers, d = f.d, next = f.next;
  const decay = Math.exp(-dt / G.decay);
  const g = 0.4 + 0.6 * gscale;
  const pourK = Math.min(0.24, G.pour * dt * g);
  const spreadK = Math.min(0.24, G.spread * dt * g);
  const fanK = Math.min(0.5, G.fanPush * dt);
  next.set(d);
  let active = 0;
  for (let i = 0; i < M; i++) {
    const di = d[i];
    if (di < G.minDensity * 0.1) continue;
    active++;
    const up = i >= N, c = up ? i - N : i;
    const cx = c % n, cz = (c / n) | 0;
    const li = f.surf[i] + di * G.thickness;
    // downhill / level-out flow to each open neighbor (explicit, flux capped per neighbor)
    for (const [dx, dz] of NB) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const cj = nz * n + nx;
      let j = cj;
      if (up) {
        if (f.walls[c] & wallBit(dx, dz)) continue;
        if (f.deckH[cj] > 0) { if (f.walls[cj] & wallBit(-dx, -dz)) continue; j = N + cj; } // along the deck
        // else: off the edge, down onto the ground layer
      } else if (f.layers > 1 && f.deckH[cj] > 0 && Math.abs(f.deckH[cj] - f.surf[i]) < 0.5) j = N + cj; // tower top onto a pipe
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
    // fans blow gas onward (on the ground)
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
  for (let i = 0; i < M; i++) {
    let v = next[i] * decay;
    if (v < G.minDensity * 0.1) { v = 0; f.owner[i] = -1; }
    d[i] = Math.min(G.maxDensity, v);
  }
  f.active = active;
}

export interface GasSample { d: number; top: number; surf: number; owner: number; }

// y: where the asker is (picks the deck layer over the ground under it)
export function sampleField(f: GasField, x: number, y: number, z: number, out: GasSample): GasSample {
  const i = fieldIndexAt(f, x, y, z);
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

// ---- deltas: the same 4-byte cells, but only those that changed since they were last sent (density 0 = gone).
// `sent` is what the receivers hold. A full field (keyframe) every so often mops up the small drift the
// change threshold allows, and anything a receiver missed.
export interface FieldSent { q: Uint8Array; owner: Int8Array; turn: number; }
export const createFieldSent = (f: GasField): FieldSent => ({ q: new Uint8Array(f.d.length), owner: new Int8Array(f.d.length).fill(-1), turn: 0 });
const quant = (v: number): number => (v < G.minDensity ? 0 : Math.max(1, Math.min(255, Math.round(v * 48))));

export function packFieldSync(f: GasField, sent: FieldSent, full: boolean, maxCells = Infinity): Uint8Array {
  if (full) {
    const out = packField(f);
    sent.q.fill(0); sent.owner.fill(-1);
    for (let k = 0; k + 3 < out.length; k += 4) { const i = (out[k] << 8) | out[k + 1]; sent.q[i] = out[k + 2]; sent.owner[i] = out[k + 3] - 1; }
    return out;
  }
  // what changed, and by how much: appearing, vanishing and changing hands always count in full;
  // a level change only once it's visible
  let idx: number[] = [];
  const score: number[] = [];
  for (let i = 0; i < f.d.length; i++) {
    const q = quant(f.d[i]), was = sent.q[i];
    if (q === was && (q === 0 || f.owner[i] === sent.owner[i])) continue;
    const level = q !== 0 && was !== 0 && f.owner[i] === sent.owner[i];
    if (level && Math.abs(q - was) < G.syncStep) continue;
    idx.push(i); score.push(level ? Math.abs(q - was) : 255);
  }
  // more than fits in one message: the biggest changes go now, the rest next time (they keep their turn:
  // a cell that waits only grows more out of date, and ties are taken from a start point that moves on)
  if (idx.length > maxCells) {
    const hist = new Uint32Array(256);
    for (const sc of score) hist[sc]++;
    let cut = 255, above = 0;
    while (cut > 0 && above + hist[cut] <= maxCells) above += hist[cut--];
    const pick: number[] = [];
    let ties = maxCells - above;
    const start = sent.turn++ % idx.length;
    for (let k = 0; k < idx.length; k++) {
      const m = (start + k) % idx.length;
      if (score[m] > cut) pick.push(idx[m]);
      else if (score[m] === cut && ties > 0) { ties--; pick.push(idx[m]); }
    }
    idx = pick.sort((a, b) => a - b);
  }
  const out = new Uint8Array(idx.length * 4);
  let k = 0;
  for (const i of idx) {
    const q = quant(f.d[i]);
    out[k++] = i >> 8; out[k++] = i & 255; out[k++] = q; out[k++] = q ? f.owner[i] + 1 : 0;
    sent.q[i] = q; sent.owner[i] = q ? f.owner[i] : -1;
  }
  return out;
}

export function unpackFieldDelta(bytes: Uint8Array, d: Float32Array, owner: Int8Array): void {
  for (let k = 0; k + 3 < bytes.length; k += 4) {
    const i = (bytes[k] << 8) | bytes[k + 1];
    if (i >= d.length) continue;
    d[i] = bytes[k + 2] / 48;
    owner[i] = bytes[k + 2] ? bytes[k + 3] - 1 : -1;
  }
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
