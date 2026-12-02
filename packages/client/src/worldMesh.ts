// Level geometry. Static parts are merged into a handful of meshes (one draw call per
// material) with world-space floor UVs. Hazards get their own small animated meshes.
import * as THREE from 'three';
import { toon } from './toon';
import { CELL, C, H, FLOOR, FENCE_H, cellCenter, cellSurface, sandHeight, type World, type Box, type Ramp, type BoxKind } from '../../shared/src/world';
import { rampHeightAt } from '../../shared/src/physics';
import { TUNING } from '../../shared/src/tuning';

interface Theme {
  floor: [string, string];
  wall: number; crate: number; chunk: number; platform: number; ramp: number;
  sky: number;
}

// no yellow-green anywhere in the level, so toxic gas always stands out
export const THEMES: Theme[] = [
  { floor: ['#c3c7cf', '#b6bac3'], wall: 0x5b6478, crate: 0xd0704f, chunk: 0x7d86a0, platform: 0x8a6fc4, ramp: 0x4f8fc9, sky: 0x9ec7e8 },
  { floor: ['#d9c3bd', '#ccb5ae'], wall: 0x8a5a5a, crate: 0x5a7fb5, chunk: 0xa77a78, platform: 0x4a9bb3, ramp: 0xc46a8a, sky: 0xf0c6b8 },
  { floor: ['#9aa3b5', '#8e97a9'], wall: 0x464d61, crate: 0xd47a5a, chunk: 0x666f88, platform: 0xb06fb5, ramp: 0x5b9bd5, sky: 0x8fa8c8 },
  { floor: ['#cfdce6', '#c1cfda'], wall: 0x5c7590, crate: 0xc9764a, chunk: 0x8aa2b8, platform: 0x7b6bd0, ramp: 0xd06a6a, sky: 0xbcd8ec },
];
const FAN_COLOR = 0x3b3f47;
// [light, dark] checker per floor material. Grass is a deep blue-green: nothing like the gas.
const FLOOR_SHADES: Record<number, number[]> = {
  [FLOOR.Concrete]: [0x8e9197, 0x888b91, 0x94979d, 0x7f8288, 0x9b9ea4, 0x85888e], // mottled grays
  [FLOOR.Grass]: [0x3c9456, 0x398e52, 0x3f9a5a],
  [FLOOR.Sand]: [0xe2ca8e, 0xdcc487, 0xe7d097, 0xd6bd80],
};
// cheap stable hash -> 0..1 (same arena always gets the same speckle)
const hash2 = (x: number, z: number) => { const v = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return v - Math.floor(v); };
const shade = (mat: number, x: number, z: number) => { const l = FLOOR_SHADES[mat]; return l[Math.floor(hash2(x, z) * l.length) % l.length]; };

// Grass: "shell" fur. A few see-through copies of the floor stacked a couple of cm apart; each one only
// draws the blades (cells of a hashed grid) tall enough to reach it, thinner the higher up. Reads as dense
// plush turf for ~12 triangles a cell and no per-blade geometry. Visual only; spheres sink into it a little.
const GRASS_H = 0.15, GRASS_LAYERS = 7, GRASS_DENSITY = 15; // m tall, shells, blades per m
function grassShells(world: World): THREE.Mesh | null {
  const g = world.grid;
  if (!g) return null;
  const pos: number[] = [], lay: number[] = [];
  for (let i = 0; i < g.n * g.n; i++) {
    if (g.floor[i] !== FLOOR.Grass || g.type[i] !== C.Floor || (g.haz[i] !== H.None && g.haz[i] !== H.Wind)) continue;
    const c = cellCenter(g, i), y0 = cellSurface(g, i), h = CELL / 2;
    for (let l = 1; l <= GRASS_LAYERS; l++) {
      const k = l / GRASS_LAYERS, y = y0 + k * GRASS_H;
      pos.push(c.x - h, y, c.z - h, c.x - h, y, c.z + h, c.x + h, y, c.z + h, c.x - h, y, c.z - h, c.x + h, y, c.z + h, c.x + h, y, c.z - h);
      for (let v = 0; v < 6; v++) lay.push(k);
    }
  }
  if (!pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aLayer', new THREE.Float32BufferAttribute(lay, 1));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  const time = { value: 0 };
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, depthWrite: false }); // lit only so it takes shadows
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aLayer;\nvarying float vLayer;\nvarying vec2 vTurf;\nvarying float vFar;\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLayer = aLayer;
        // blade tips lean with a slow wind (the lookup shifts, not the geometry)
        vTurf = position.xz + vec2(sin(uTime * 1.3 + position.x * 0.7 + position.z * 0.5), cos(uTime * 1.1 + position.z * 0.8)) * 0.035 * aLayer * aLayer;
        vFar = length((modelViewMatrix * vec4(position, 1.0)).xyz);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vLayer; varying vec2 vTurf; varying float vFar;
        float turfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 gp = vTurf * ${GRASS_DENSITY.toFixed(1)};
        vec2 id = floor(gp);
        vec2 f = fract(gp) - 0.5 - (vec2(turfHash(id + 7.1), turfHash(id + 3.7)) - 0.5) * 0.45;
        float rnd = turfHash(id);
        float len = (0.4 + 0.6 * rnd) * (1.0 - smoothstep(20.0, 38.0, vFar)); // far away: blades shrink into the flat floor (no shimmer)
        float up = vLayer / max(len, 0.001);
        float rad = 0.46 * (1.0 - up * up);
        if (up > 1.0 || dot(f, f) > rad * rad) discard;
        diffuseColor.rgb = mix(vec3(0.035, 0.17, 0.06), vec3(0.17, 0.46, 0.15), up) * (0.86 + 0.28 * turfHash(id + 1.3));`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = 1; // after the other see-through floor decals
  mesh.userData.tick = (t: number) => { time.value = t; };
  return mesh;
}
const IRON = 0x2b2f38;
const SKY_TOP = 0x2f7fe0;
const BAR_STEP = 0.3; // m between fence bars

// gradient sky dome (horizon = the theme's sky color) + a ring of puffy clouds
function sky(low: number): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(SKY_TOP) }, low: { value: new THREE.Color(low) } },
    vertexShader: 'varying float h; void main() { h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 low; varying float h;\nvoid main() { gl_FragColor = vec4(mix(low, top, smoothstep(0.0, 0.55, h)), 1.0);\n#include <colorspace_fragment>\n}',
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(230, 24, 12), mat);
  dome.renderOrder = -10;
  g.add(dome);
  const cmat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const cgeo = new THREE.SphereGeometry(1, 12, 8);
  for (let i = 0; i < 9; i++) {
    const cloud = new THREE.Group();
    const lumps = 3 + Math.floor(Math.random() * 3);
    for (let k = 0; k < lumps; k++) {
      const m = new THREE.Mesh(cgeo, cmat);
      const r = 3 + Math.random() * 3;
      m.scale.set(r * 1.5, r * 0.75, r);
      m.position.set((k - lumps / 2) * 4 + Math.random() * 2, Math.random() * 1.5, Math.random() * 2);
      cloud.add(m);
    }
    const a = (i / 9) * Math.PI * 2 + Math.random() * 0.4, d = 90 + Math.random() * 50;
    cloud.position.set(Math.cos(a) * d, 28 + Math.random() * 24, Math.sin(a) * d);
    cloud.lookAt(0, cloud.position.y, 0);
    g.add(cloud);
  }
  return g;
}

// wrought-iron fence: thin bars with spear tips, two rails, square posts at the ends of each run
function fence(boxes: Box[], soup: Soup): THREE.Group {
  const g = new THREE.Group();
  const runs = boxes.filter((b) => b.kind === 'fence');
  if (!runs.length) return g;
  const bars: { x: number; z: number }[] = [];
  for (const b of runs) {
    const alongX = b.max.x - b.min.x > b.max.z - b.min.z;
    const a0 = alongX ? b.min.x : b.min.z, a1 = alongX ? b.max.x : b.max.z;
    // bars stand just inside the slab's inner face (the face nearer the arena center)
    const lo = alongX ? b.min.z : b.min.x, hi = alongX ? b.max.z : b.max.x;
    const inner = Math.abs(lo) < Math.abs(hi) ? lo : hi;
    const c = inner - Math.sign(inner) * 0.15;
    const count = Math.max(1, Math.round((a1 - a0) / BAR_STEP));
    for (let k = 0; k <= count; k++) {
      const a = a0 + ((a1 - a0) * k) / count;
      bars.push(alongX ? { x: a, z: c } : { x: c, z: a });
    }
    const w = 0.05;
    for (const y of [0.35, FENCE_H - 0.3]) {
      soup.box(alongX
        ? { kind: 'fence', min: { x: a0, y, z: c - w }, max: { x: a1, y: y + 0.09, z: c + w } }
        : { kind: 'fence', min: { x: c - w, y, z: a0 }, max: { x: c + w, y: y + 0.09, z: a1 } }, IRON);
    }
    for (const a of [a0, a1]) {
      const px = alongX ? a : c, pz = alongX ? c : a, p = 0.09;
      soup.box({ kind: 'fence', min: { x: px - p, y: 0, z: pz - p }, max: { x: px + p, y: FENCE_H + 0.12, z: pz + p } }, IRON);
    }
  }
  const mat = toon({ color: IRON });
  const barGeo = new THREE.CylinderGeometry(0.03, 0.03, FENCE_H, 6).translate(0, FENCE_H / 2, 0);
  const tipGeo = new THREE.ConeGeometry(0.065, 0.2, 6).translate(0, FENCE_H + 0.1, 0);
  const m4 = new THREE.Matrix4();
  for (const geo of [barGeo, tipGeo]) {
    const im = new THREE.InstancedMesh(geo, mat, bars.length);
    im.castShadow = true;
    bars.forEach((p, i) => im.setMatrixAt(i, m4.makeTranslation(p.x, 0, p.z)));
    im.computeBoundingSphere();
    g.add(im);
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
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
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
  sky: number;
  update(dt: number, t: number): void;
}

export function buildWorldMeshes(world: World): WorldView {
  const theme = THEMES[world.theme % THEMES.length];
  const color: Record<BoxKind, number> = {
    floor: 0xffffff, wall: theme.wall, crate: theme.crate, chunk: theme.chunk, platform: theme.platform, fan: FAN_COLOR, fence: IRON,
  };
  const g = new THREE.Group();

  // ---- static level: 2 draw calls (checker floor, everything else) ----
  const floor = new Soup(), solid = new Soup();
  for (const b of world.boxes) {
    if (b.kind === 'floor') floor.box(b, 0x6f7278, false); // sides only (pit walls, arena edge); tops are per cell below
    else if (b.kind !== 'fence') solid.box(b, color[b.kind]);
  }
  for (const r of world.ramps) solid.ramp(r, theme.ramp);
  g.add(fence(world.boxes, solid), sky(theme.sky));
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
      const sub = lumpy ? SUB : mat === FLOOR.Grass ? 2 : 4;
      const d = CELL / sub;
      const h = (px: number, pz: number) => (lumpy ? sandHeight(world, px, pz) : 0);
      for (let a = 0; a < sub; a++) for (let b2 = 0; b2 < sub; b2++) {
        const xa = x0 + a * d, xb = xa + d, za = z0 + b2 * d, zb = za + d;
        floor.quad([xa, h(xa, zb), zb], [xb, h(xb, zb), zb], [xb, h(xb, za), za], [xa, h(xa, za), za], shade(mat, x * sub + a, z * sub + b2));
      }
    }
  } else {
    for (const b of world.boxes) if (b.kind === 'floor') floor.quad([b.min.x, 0, b.max.z], [b.max.x, 0, b.max.z], [b.max.x, 0, b.min.z], [b.min.x, 0, b.min.z], 0x8f9298);
  }
  if (floor.p.length) { const m = floor.mesh(toon({ vertexColors: true })); m.receiveShadow = true; g.add(m); }
  const tufts = grassShells(world);
  if (tufts) g.add(tufts);
  // shadows are cast from back faces: lit faces can't shadow themselves, so no offset is needed and none leaks light where walls meet the floor
  if (solid.p.length) { const m = solid.mesh(toon({ vertexColors: true, shadowSide: THREE.BackSide })); m.castShadow = m.receiveShadow = true; g.add(m); }

  // pits: the void below the floor reads as a dark shaft
  const pit = new Soup();
  for (const p of world.pits) {
    pit.box({ kind: 'chunk', min: { x: p.minX, y: -15, z: p.minZ }, max: { x: p.maxX, y: -1.01, z: p.maxZ } } as Box, 0x120f16);
  }
  if (pit.p.length) g.add(pit.mesh(new THREE.MeshBasicMaterial({ vertexColors: true })));

  const animators: ((dt: number, t: number) => void)[] = [];
  const grid = world.grid;
  if (grid) {
    // ---- slick floor: glossy translucent sheet ----
    const slick = new Soup();
    for (let i = 0; i < grid.n * grid.n; i++) {
      if (grid.haz[i] !== H.Slick) continue;
      const c = cellCenter(grid, i), y = cellSurface(grid, i) + 0.012, h = CELL / 2;
      slick.quad([c.x - h, y, c.z + h], [c.x + h, y, c.z + h], [c.x + h, y, c.z - h], [c.x - h, y, c.z - h], 0xd6f0ff);
    }
    if (slick.p.length) {
      const mat = new THREE.MeshPhongMaterial({
        vertexColors: true, transparent: true, opacity: 0.55, shininess: 120, specular: 0xffffff, depthWrite: false,
      });
      g.add(slick.mesh(mat));
      animators.push((_dt, t) => { mat.opacity = 0.5 + Math.sin(t * 2.2) * 0.07; });
    }

    // ---- jump pads: glowing disc + rising rings ----
    const padMat = new THREE.MeshBasicMaterial({ color: 0x4fd8ff, transparent: true, opacity: 0.85, depthWrite: false });
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false });
    const padGeo = new THREE.CircleGeometry(0.95, 32).rotateX(-Math.PI / 2);
    const ringGeo = new THREE.RingGeometry(0.9, 1.1, 32).rotateX(-Math.PI / 2);
    const chevGeo = new THREE.RingGeometry(0.34, 0.5, 24).rotateX(-Math.PI / 2); // launches whichever way you're going: no arrow
    const chevMat = new THREE.MeshBasicMaterial({ color: 0x0b2c45, depthWrite: false, transparent: true });
    const rings: THREE.Mesh[] = [];
    for (let i = 0; i < grid.n * grid.n; i++) {
      if (grid.haz[i] !== H.Pad) continue;
      const c = cellCenter(grid, i), y = cellSurface(grid, i);
      const pad = new THREE.Group();
      pad.position.set(c.x, y + 0.02, c.z);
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
    const bladeMat = toon({ color: 0xd9dde4 });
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
      g.add(mount);
      rotors.push(rotor);
    }
    if (world.fans.length) {
      const STREAKS = 14 * world.fans.length;
      const reach = TUNING.hazards.fanReach * CELL;
      const streakGeo = new THREE.BoxGeometry(0.03, 0.03, 0.9);
      const streakMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false });
      const streaks = new THREE.InstancedMesh(streakGeo, streakMat, STREAKS);
      streaks.frustumCulled = false;
      const seeds = Array.from({ length: STREAKS }, (_, k) => ({ f: world.fans[k % world.fans.length], o: Math.random(), s: (Math.random() - 0.5) * 2.2, h: 0.2 + Math.random() * 1.6, v: 0.8 + Math.random() * 0.5 }));
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 0, 1);
      g.add(streaks);
      animators.push((dt, t) => {
        for (const r of rotors) r.rotation.z -= dt * 22;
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
    sky: theme.sky,
    update(dt, t) { for (const a of animators) a(dt, t); tufts?.userData.tick(t); },
  };
}

export function disposeGroup(g: THREE.Object3D): void {
  const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
  g.traverse((o) => {
    const m = o as THREE.Mesh;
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
