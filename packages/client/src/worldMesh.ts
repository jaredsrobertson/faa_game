// Level geometry. Static parts are merged into a handful of meshes (one draw call per
// material) with world-space floor UVs. Hazards get their own small animated meshes.
import * as THREE from 'three';
import { toon, surface } from './toon';
import { buildSky, buildSurroundings } from './spaceSky';
import { mulberry32 } from '../../shared/src/rng';
import { CELL, C, H, FLOOR, FENCE_H, cellCenter, cellSurface, sandHeight, type World, type Box, type Ramp, type BoxKind } from '../../shared/src/world';
import { rampHeightAt } from '../../shared/src/physics';
import { TUNING } from '../../shared/src/tuning';

interface Theme { wall: number; crate: number; chunk: number; platform: number; ramp: number; }

// industrial: weathered concrete, rusted containers, painted steel. Still no yellow-green, so toxic gas always stands out
export const THEMES: Theme[] = [
  { wall: 0x565d6e, crate: 0x9a5432, chunk: 0x666d7e, platform: 0x5f5578, ramp: 0x46566a },
  { wall: 0x625752, crate: 0x41707f, chunk: 0x766b64, platform: 0x834444, ramp: 0x5a5a64 },
  { wall: 0x474b5b, crate: 0xad6a30, chunk: 0x5c6172, platform: 0x6c5290, ramp: 0x4c5a6c },
  { wall: 0x5e6169, crate: 0x7a4058, chunk: 0x777b86, platform: 0x41617f, ramp: 0x5d5048 },
];
const FAN_COLOR = 0x2e3038;
// floor patches, a few shades each: concrete greys, steel deck plates (the generator's "grass"), dirt (its "sand")
const FLOOR_SHADES: Record<number, number[]> = {
  [FLOOR.Concrete]: [0x5e6169, 0x5b5e66, 0x61646c, 0x585b63],
  [FLOOR.Grass]: [0x4c5362, 0x4a5160, 0x4f5665],
  [FLOOR.Sand]: [0x55443a, 0x58463a, 0x524238, 0x5b483c],
};
// cheap stable hash -> 0..1 (same arena always gets the same speckle)
const hash2 = (x: number, z: number) => { const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return v - Math.floor(v); };
const shade = (mat: number, x: number, z: number) => { const l = FLOOR_SHADES[mat]; return l[Math.floor(hash2(x, z) * l.length) % l.length]; };

const IRON = 0x34363f;
const BAR_STEP = 0.3; // m between fence bars
// The perimeter: each stretch of fence gets its own build, so the edge reads as a patched-together compound:
// iron bars, chain-link, broken concrete wall, corrugated sheet with panels missing (bars behind the gaps).
// Solid pieces never stand lower than the real (invisible) fence height: what you see is what blocks you.
type FenceStyle = 'bars' | 'chain' | 'concrete' | 'sheet';
let chainTex: THREE.Texture | null = null;
function chainLink(): THREE.Texture {
  if (chainTex) return chainTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d')!;
  g.strokeStyle = '#fff'; g.lineWidth = 5;
  g.beginPath(); g.moveTo(0, 0); g.lineTo(64, 64); g.moveTo(64, 0); g.lineTo(0, 64); g.stroke();
  chainTex = new THREE.CanvasTexture(cv);
  chainTex.wrapS = chainTex.wrapT = THREE.RepeatWrapping;
  return chainTex;
}
function fence(boxes: Box[], soup: Soup, metal: Soup, seed: number): THREE.Group {
  const g = new THREE.Group();
  const runs = boxes.filter((b) => b.kind === 'fence');
  if (!runs.length) return g;
  const rng = mulberry32((seed ^ 0xfe9ce) >>> 0);
  const bars: { x: number; z: number }[] = [];
  const chain: { a0: number; a1: number; c: number; alongX: boolean }[] = [];
  const at = (alongX: boolean, a: number, c: number, w: number, y0: number, y1: number, d: number): Box => (alongX
    ? { kind: 'fence', min: { x: a, y: y0, z: c - d }, max: { x: a + w, y: y1, z: c + d } }
    : { kind: 'fence', min: { x: c - d, y: y0, z: a }, max: { x: c + d, y: y1, z: a + w } });
  for (const b of runs) {
    const alongX = b.max.x - b.min.x > b.max.z - b.min.z;
    const A0 = alongX ? b.min.x : b.min.z, A1 = alongX ? b.max.x : b.max.z;
    const lo = alongX ? b.min.z : b.min.x, hi = alongX ? b.max.z : b.max.x;
    const inner = Math.abs(lo) < Math.abs(hi) ? lo : hi;
    const c = inner - Math.sign(inner) * 0.15;
    // split the run into stretches of 6-12 m, each its own style
    for (let a0 = A0; a0 < A1 - 0.01;) {
      const a1 = Math.min(A1, a0 + 6 + rng() * 6 > A1 - 3 ? A1 : a0 + 6 + rng() * 6);
      const r = rng();
      const style: FenceStyle = r < 0.32 ? 'bars' : r < 0.52 ? 'chain' : r < 0.78 ? 'concrete' : 'sheet';
      const len = a1 - a0;
      const barRun = (s0: number, s1: number) => {
        const count = Math.max(1, Math.round((s1 - s0) / BAR_STEP));
        for (let k = 0; k <= count; k++) { const a = s0 + ((s1 - s0) * k) / count; bars.push(alongX ? { x: a, z: c } : { x: c, z: a }); }
        for (const y of [0.35, FENCE_H - 0.3]) metal.box(at(alongX, s0, c, s1 - s0, y, y + 0.09, 0.05), IRON);
      };
      if (style === 'bars') barRun(a0, a1);
      else if (style === 'chain') {
        chain.push({ a0, a1, c, alongX });
        const posts = Math.max(1, Math.round(len / 3));
        for (let k = 0; k <= posts; k++) metal.box(at(alongX, a0 + (len * k) / posts - 0.06, c, 0.12, 0, FENCE_H + 0.15, 0.06), IRON);
        metal.box(at(alongX, a0, c, len, FENCE_H + 0.05, FENCE_H + 0.13, 0.05), IRON);
      } else if (style === 'concrete') {
        for (let s0 = a0; s0 < a1 - 0.01;) {
          const w = Math.min(a1 - s0, 1.2 + rng() * 1.6);
          const top = FENCE_H + 0.1 + rng() * 0.8;
          soup.box(at(alongX, s0, c, w, 0, top, 0.22), 0x5d5a5a);
          if (rng() < 0.45) soup.box(at(alongX, s0 + w * (0.2 + rng() * 0.3), c, w * 0.35, top, top + 0.2 + rng() * 0.45, 0.2), 0x575454); // a broken chunk still standing
          if (rng() < 0.3) for (let k = 0; k < 3; k++) metal.box(at(alongX, s0 + 0.2 + rng() * (w - 0.4), c, 0.04, top, top + 0.25 + rng() * 0.4, 0.02), 0x5a3a28); // rebar
          s0 += w;
        }
      } else {
        for (let s0 = a0; s0 < a1 - 0.01;) {
          const w = Math.min(a1 - s0, 1.15);
          if (rng() < 0.18) barRun(s0, s0 + w); // a panel's gone: bars behind it
          else {
            const tint = [0x5a5f6b, 0x6b5a4e, 0x4f5868, 0x73604f][Math.floor(rng() * 4)];
            metal.box(at(alongX, s0 + 0.02, c, w - 0.04, 0, FENCE_H + 0.25 + (rng() < 0.2 ? -0.0 : 0), 0.05), tint);
          }
          s0 += w;
        }
        const posts = Math.max(1, Math.round(len / 2.3));
        for (let k = 0; k <= posts; k++) metal.box(at(alongX, a0 + (len * k) / posts - 0.07, c, 0.14, 0, FENCE_H + 0.4, 0.09), IRON);
      }
      a0 = a1;
    }
  }
  const mat = surface('metal', { color: IRON });
  const barGeo = new THREE.CylinderGeometry(0.03, 0.03, FENCE_H, 6).translate(0, FENCE_H / 2, 0);
  const tipGeo = new THREE.ConeGeometry(0.065, 0.2, 6).translate(0, FENCE_H + 0.1, 0);
  const m4 = new THREE.Matrix4();
  if (bars.length) for (const geo of [barGeo, tipGeo]) {
    const im = new THREE.InstancedMesh(geo, mat, bars.length);
    im.castShadow = true;
    bars.forEach((p, i) => im.setMatrixAt(i, m4.makeTranslation(p.x, 0, p.z)));
    im.computeBoundingSphere();
    g.add(im);
  }
  if (chain.length) {
    const tex = chainLink();
    for (const ch of chain) {
      const len = ch.a1 - ch.a0;
      const t = tex.clone();
      t.needsUpdate = true;
      t.repeat.set(len / 0.22, FENCE_H / 0.22);
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(len, FENCE_H), toon({ color: 0x8a8f98, map: t, alphaTest: 0.5, side: THREE.DoubleSide }));
      pl.position.set(ch.alongX ? (ch.a0 + ch.a1) / 2 : ch.c, FENCE_H / 2, ch.alongX ? ch.c : (ch.a0 + ch.a1) / 2);
      if (!ch.alongX) pl.rotation.y = Math.PI / 2;
      pl.castShadow = true;
      g.add(pl);
    }
  }
  return g;
}

// growable triangle soup: position, normal, color, uv
class Soup {
  p: number[] = []; n: number[] = []; c: number[] = []; uv: number[] = [];
  private col = new THREE.Color();
  // quad a-b-c-d (counter-clockwise seen from outside); uv from world x/z (floors) or 0
  quad(a: number[], b: number[], c: number[], d: number[], color: number, shade = 1): void {
    this.col.setHex(color).multiplyScalar(shade);
    // normal from the diagonals: still right when one edge has zero length (a ramp's low end)
    const e1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], e2 = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    const l = Math.hypot(nx, ny, nz) || 1;
    for (const v of [a, b, c, a, c, d]) {
      this.p.push(v[0], v[1], v[2]);
      this.n.push(nx / l, ny / l, nz / l);
      this.c.push(this.col.r, this.col.g, this.col.b);
      // tops: one checker square per cell, continuous across boxes; sides: wrap around (x+z) and height
      if (Math.abs(ny / l) > 0.5) this.uv.push(v[0] / (2 * CELL), -v[2] / (2 * CELL));
      else this.uv.push((v[0] + v[2]) / (2 * CELL), v[1] / (2 * CELL));
    }
  }
  box(b: Box, color: number, top = true): void {
    const x0 = b.min.x, x1 = b.max.x, y0 = b.min.y, y1 = b.max.y, z0 = b.min.z, z1 = b.max.z;
    if (top) this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], color);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color, 0.92); // +z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color, 0.92); // -z
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color, 0.84); // +x
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color, 0.84); // -x
    if (y0 > 0.01) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color, 0.55); // underside (decks)
  }
  ramp(r: Ramp, color: number): void {
    const h = (x: number, z: number) => rampHeightAt(r, x, z);
    const c = [[r.minX, r.minZ], [r.maxX, r.minZ], [r.maxX, r.maxZ], [r.minX, r.maxZ]];
    const top = c.map(([x, z]) => [x, h(x, z), z]), bot = c.map(([x, z]) => [x, 0, z]);
    this.quad(top[3], top[2], top[1], top[0], color);
    this.quad(bot[1], bot[0], top[0], top[1], color, 0.9);
    this.quad(bot[2], bot[1], top[1], top[2], color, 0.85);
    this.quad(bot[3], bot[2], top[2], top[3], color, 0.9);
    this.quad(bot[0], bot[3], top[3], top[0], color, 0.85);
  }
  mesh(mat: THREE.Material): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeBoundingSphere();
    return new THREE.Mesh(g, mat);
  }
}

export interface WorldView {
  group: THREE.Group;
  sky: number;              // fog / horizon colour
  keyDir: THREE.Vector3;    // toward the planet: where the key light comes from
  update(dt: number, t: number): void;
}

const PIPE = 0x6f8a5a; // pipe green

export function buildWorldMeshes(world: World): WorldView {
  const theme = THEMES[world.theme % THEMES.length];
  const skyB = buildSky(world.seed);
  const color: Record<BoxKind, number> = {
    floor: 0xffffff, wall: theme.wall, crate: theme.crate, chunk: theme.chunk, platform: theme.platform, fan: FAN_COLOR, fence: IRON,
  };
  const g = new THREE.Group();

  // ---- static level: 2 draw calls (checker floor, everything else) ----
  const floor = new Soup(), deck = new Soup(), solid = new Soup(), metal = new Soup();
  for (const b of world.boxes) {
    if (b.kind === 'floor') floor.box(b, 0x6f7278, false); // sides only (pit walls, arena edge); tops are per cell below
    else if (b.kind === 'platform' || b.kind === 'fan' || (b.kind === 'wall' && b.min.y > 0.01)) metal.box(b, b.kind === 'wall' ? PIPE : color[b.kind]); // (raised walls: pipe sides)
    else if (b.kind !== 'fence') solid.box(b, color[b.kind]);
  }
  for (const r of world.ramps) metal.ramp(r, theme.ramp);
  g.add(fence(world.boxes, solid, metal, world.seed), skyB.mesh);
  // the moon outside: ground with a hole for the arena, a dead skyline, floodlight towers
  let ax0 = Infinity, ax1 = -Infinity, az0 = Infinity, az1 = -Infinity;
  for (const b of world.boxes) if (b.kind === 'floor' || b.kind === 'fence') { ax0 = Math.min(ax0, b.min.x); ax1 = Math.max(ax1, b.max.x); az0 = Math.min(az0, b.min.z); az1 = Math.max(az1, b.max.z); }
  const around = buildSurroundings(world.seed, ax0, ax1, az0, az1);
  g.add(around.group);
  // floor tops: concrete / grass / sand per cell, two-tone checker; sand is a lumpy little height field
  const grid0 = world.grid;
  if (grid0) {
    const n = grid0.n, SUB = 5;
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
      const i = z * n + x;
      if (grid0.type[i] === C.Pit) continue;
      const x0 = grid0.origin + x * CELL, z0 = grid0.origin + z * CELL;
      const mat = grid0.floor[i];
      const m = n + 1, c = z * m + x;
      const lumpy = grid0.sandW[c] | grid0.sandW[c + 1] | grid0.sandW[c + m] | grid0.sandW[c + m + 1];
      // every cell is a few patches, each its own shade: reads as texture, not as a checkerboard
      const sub = lumpy ? SUB : mat === FLOOR.Grass ? 1 : 4;
      const into = mat === FLOOR.Grass ? deck : floor;
      const d = CELL / sub;
      const h = (px: number, pz: number) => (lumpy ? sandHeight(world, px, pz) : 0);
      for (let a = 0; a < sub; a++) for (let b2 = 0; b2 < sub; b2++) {
        const xa = x0 + a * d, xb = xa + d, za = z0 + b2 * d, zb = za + d;
        into.quad([xa, h(xa, zb), zb], [xb, h(xb, zb), zb], [xb, h(xb, za), za], [xa, h(xa, za), za], shade(mat, x * sub + a, z * sub + b2));
      }
    }
  } else {
    for (const b of world.boxes) if (b.kind === 'floor') floor.quad([b.min.x, 0, b.max.z], [b.max.x, 0, b.max.z], [b.max.x, 0, b.min.z], [b.min.x, 0, b.min.z], 0x8f9298);
  }
  if (floor.p.length) { const m = floor.mesh(surface('rough', { vertexColors: true })); m.receiveShadow = true; g.add(m); }
  if (deck.p.length) { const m = deck.mesh(surface('metal', { vertexColors: true })); m.receiveShadow = true; g.add(m); }
  // shadows are cast from back faces: lit faces can't shadow themselves, so no offset is needed and none leaks light where walls meet the floor
  if (solid.p.length) { const m = solid.mesh(surface('rough', { vertexColors: true, shadowSide: THREE.BackSide })); m.castShadow = m.receiveShadow = true; g.add(m); }
  if (metal.p.length) { const m = metal.mesh(surface('metal', { vertexColors: true, shadowSide: THREE.BackSide })); m.castShadow = m.receiveShadow = true; g.add(m); }

  // pits: the void below the floor reads as a dark shaft
  const pit = new Soup();
  for (const p of world.pits) {
    pit.box({ kind: 'chunk', min: { x: p.minX, y: -15, z: p.minZ }, max: { x: p.maxX, y: -1.01, z: p.maxZ } } as Box, 0x120f16);
  }
  if (pit.p.length) g.add(pit.mesh(new THREE.MeshBasicMaterial({ vertexColors: true })));

  const animators: ((dt: number, t: number) => void)[] = [];
  const grid = world.grid;
  if (grid) {
    // ---- oil: the slick cells drawn as one rounded puddle (a blobby field over the cells, edge where it
    // crosses a threshold), near-black and glossy with a faint drifting sheen ----
    const oilCells: { x: number; z: number; y: number }[] = [];
    for (let i = 0; i < grid.n * grid.n; i++) if (grid.haz[i] === H.Slick) { const c = cellCenter(grid, i); oilCells.push({ x: c.x, z: c.z, y: cellSurface(grid, i) }); }
    if (oilCells.length) {
      const R2 = 1.45 * 1.45, STEP = 0.25, TH = 0.5;
      const field = (x: number, z: number) => { let f = 0; for (const c of oilCells) { const dx = x - c.x, dz = z - c.z, d2 = dx * dx + dz * dz; if (d2 < 9) f += Math.exp(-d2 / R2); } return f; };
      const pos: number[] = [], fv: number[] = [];
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y = 0;
      for (const c of oilCells) { x0 = Math.min(x0, c.x - 2); x1 = Math.max(x1, c.x + 2); z0 = Math.min(z0, c.z - 2); z1 = Math.max(z1, c.z + 2); y = Math.max(y, c.y); }
      y += 0.012;
      for (let z = z0; z < z1; z += STEP) for (let x = x0; x < x1; x += STEP) {
        const f00 = field(x, z), f10 = field(x + STEP, z), f01 = field(x, z + STEP), f11 = field(x + STEP, z + STEP);
        if (Math.max(f00, f10, f01, f11) < TH - 0.05) continue;
        pos.push(x, y, z + STEP, x + STEP, y, z + STEP, x + STEP, y, z, x, y, z + STEP, x + STEP, y, z, x, y, z);
        fv.push(f01, f11, f10, f01, f10, f00);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('aF', new THREE.Float32BufferAttribute(fv, 1));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, k) => (k % 3 === 1 ? 1 : 0)), 3));
      const oilT = { value: 0 };
      const mat = new THREE.MeshPhongMaterial({ color: 0x0d0a12, transparent: true, shininess: 140, specular: 0xb0a0c8, depthWrite: false });
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.uT = oilT;
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aF; varying float vF; varying vec2 vOil;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvF = aF; vOil = position.xz;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vF; varying vec2 vOil; uniform float uT;')
          .replace('#include <color_fragment>', `#include <color_fragment>
            float sw = sin(vOil.x * 1.3 + sin(vOil.y * 1.1 + uT * 0.4) * 2.0 + uT * 0.3);
            diffuseColor.rgb += 0.02 * (0.5 + 0.5 * vec3(sin(sw * 3.0), sin(sw * 3.0 + 2.1), sin(sw * 3.0 + 4.2)));
            diffuseColor.a = smoothstep(${(TH - 0.03).toFixed(2)}, ${(TH + 0.03).toFixed(2)}, vF) * 0.92;
            if (diffuseColor.a < 0.01) discard;`);
      };
      const oil = new THREE.Mesh(geo, mat);
      oil.receiveShadow = true;
      oil.renderOrder = 1;
      g.add(oil);
      animators.push((_dt, t) => { oilT.value = t; });
    }

    // ---- jump pads: glowing disc + rising rings ----
    const padMat = new THREE.MeshBasicMaterial({ color: 0xff7a2e, transparent: true, opacity: 0.85, depthWrite: false });
    const plateMat = surface('metal', { color: 0x3c3f48 });
    const plateGeo = new THREE.CylinderGeometry(1.25, 1.35, 0.08, 8);
    const stripeGeo = new THREE.RingGeometry(1.0, 1.22, 8, 1).rotateX(-Math.PI / 2);
    const stripeTex = (() => { const cv = document.createElement('canvas'); cv.width = 64; cv.height = 8; const x = cv.getContext('2d')!; x.fillStyle = '#ffb02e'; x.fillRect(0, 0, 64, 8); x.fillStyle = '#16141c'; for (let k = 0; k < 8; k++) { x.beginPath(); x.moveTo(k * 8, 8); x.lineTo(k * 8 + 4, 8); x.lineTo(k * 8 + 8, 0); x.lineTo(k * 8 + 4, 0); x.fill(); } const t = new THREE.CanvasTexture(cv); t.wrapS = THREE.RepeatWrapping; t.repeat.set(6, 1); return t; })();
    const stripeMat = new THREE.MeshBasicMaterial({ map: stripeTex, color: 0xb0b0b0 });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb070, transparent: true, opacity: 0.6, depthWrite: false, blending: THREE.AdditiveBlending });
    const padGeo = new THREE.CircleGeometry(0.95, 32).rotateX(-Math.PI / 2);
    const ringGeo = new THREE.RingGeometry(0.9, 1.1, 32).rotateX(-Math.PI / 2);
    const chevGeo = new THREE.RingGeometry(0.34, 0.5, 24).rotateX(-Math.PI / 2); // launches whichever way you're going: no arrow
    const chevMat = new THREE.MeshBasicMaterial({ color: 0x2a1408, depthWrite: false, transparent: true });
    const rings: THREE.Mesh[] = [];
    for (let i = 0; i < grid.n * grid.n; i++) {
      if (grid.haz[i] !== H.Pad) continue;
      const c = cellCenter(grid, i), y = cellSurface(grid, i);
      const pad = new THREE.Group();
      pad.position.set(c.x, y + 0.02, c.z);
      const plate = new THREE.Mesh(plateGeo, plateMat); plate.position.y = -0.03; plate.receiveShadow = true; pad.add(plate);
      const stripe = new THREE.Mesh(stripeGeo, stripeMat); stripe.position.y = 0.012; pad.add(stripe);
      pad.add(new THREE.Mesh(padGeo, padMat));
      const ch = new THREE.Mesh(chevGeo, chevMat);
      ch.position.y = 0.005;
      pad.add(ch);
      const r = new THREE.Mesh(ringGeo, ringMat.clone());
      r.position.y = 0.01;
      pad.add(r);
      rings.push(r);
      g.add(pad);
    }
    if (rings.length) {
      animators.push((_dt, t) => {
        const ph = (t * 1.4) % 1;
        for (const r of rings) {
          r.scale.setScalar(1 + ph * 0.6);
          r.position.y = 0.01 + ph * 0.8;
          (r.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - ph);
        }
        padMat.opacity = 0.75 + Math.sin(t * 6) * 0.15;
      });
    }

    // ---- fans: spinning blades on the housing face + wind streaks down the lane ----
    const bladeGeo = new THREE.BoxGeometry(0.16, 1.05, 0.04);
    const bladeMat = surface('metal', { color: 0x8a8f99 });
    const warnMat = new THREE.MeshBasicMaterial({ color: 0xff6a20 });
    const warnGeo = new THREE.SphereGeometry(0.09, 8, 6);
    const warns: THREE.Mesh[] = [];
    const hubGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.1, 12).rotateX(Math.PI / 2);
    const grilleGeo = new THREE.TorusGeometry(0.6, 0.04, 6, 24);
    const rotors: THREE.Group[] = [];
    for (const f of world.fans) {
      const rotor = new THREE.Group();
      for (let k = 0; k < 4; k++) {
        const bl = new THREE.Mesh(bladeGeo, bladeMat);
        bl.rotation.z = (k * Math.PI) / 2;
        bl.rotation.y = 0.35;
        rotor.add(bl);
      }
      rotor.add(new THREE.Mesh(hubGeo, bladeMat));
      const mount = new THREE.Group();
      mount.position.set(f.x + f.dx * (CELL / 2 + 0.06), 0.72, f.z + f.dz * (CELL / 2 + 0.06));
      mount.lookAt(mount.position.x + f.dx, 0.72, mount.position.z + f.dz);
      mount.add(rotor);
      mount.add(new THREE.Mesh(grilleGeo, bladeMat));
      const wl = new THREE.Mesh(warnGeo, warnMat); wl.position.set(0, 0.78, -0.05); mount.add(wl); warns.push(wl);
      g.add(mount);
      rotors.push(rotor);
    }
    if (world.fans.length) {
      const STREAKS = 14 * world.fans.length;
      const reach = TUNING.hazards.fanReach * CELL;
      const streakGeo = new THREE.BoxGeometry(0.03, 0.03, 0.9);
      const streakMat = new THREE.MeshBasicMaterial({ color: 0xc8d0ff, transparent: true, opacity: 0.35, depthWrite: false });
      const streaks = new THREE.InstancedMesh(streakGeo, streakMat, STREAKS);
      streaks.frustumCulled = false;
      const seeds = Array.from({ length: STREAKS }, (_, k) => ({ f: world.fans[k % world.fans.length], o: Math.random(), s: (Math.random() - 0.5) * 2.2, h: 0.2 + Math.random() * 1.6, v: 0.8 + Math.random() * 0.5 }));
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 0, 1);
      g.add(streaks);
      animators.push((dt, t) => {
        for (const r of rotors) r.rotation.z -= dt * 22;
        for (const w of warns) w.visible = (t % 0.9) < 0.45;
        for (let k = 0; k < STREAKS; k++) {
          const sd = seeds[k], f = sd.f;
          const along = ((sd.o + t * 0.45 * sd.v) % 1) * reach + CELL / 2;
          pos.set(f.x + f.dx * along - f.dz * sd.s, sd.h, f.z + f.dz * along + f.dx * sd.s);
          q.setFromUnitVectors(up, new THREE.Vector3(f.dx, 0, f.dz));
          const fade = 1 - along / (reach + CELL / 2);
          scl.set(1, 1, 0.3 + fade);
          m4.compose(pos, q, scl);
          streaks.setMatrixAt(k, m4);
        }
        streaks.instanceMatrix.needsUpdate = true;
      });
    }
  }

  return {
    group: g,
    sky: skyB.look.fog,
    keyDir: skyB.look.keyDir,
    update(dt, t) { for (const a of animators) a(dt, t); skyB.tick(t); around.tick(t); },
  };
}

export function disposeGroup(g: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    // an instanced mesh owns GPU buffers of its own (per-instance matrices and colours) that its geometry doesn't
    if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    if (m.geometry) geos.add(m.geometry);
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => mats.add(x));
    else if (mat) mats.add(mat);
  });
  for (const geo of geos) geo.dispose();
  for (const mat of mats) {
    const map = (mat as THREE.MeshToonMaterial).map;
    if (map) map.dispose();
    mat.dispose();
  }
}
