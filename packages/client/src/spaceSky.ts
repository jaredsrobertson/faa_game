// The world beyond the fence: the arena sits on an asteroid chunk drifting in open space. Everything here is
// scenery, made from the arena's seed so every arena gets its own sky (sparse stars, a faint galaxy band, a far
// spiral galaxy, a ringed planet that is the key light) and its own rock, plus four floodlight towers.
import * as THREE from 'three';
import { mulberry32 } from '../../shared/src/rng';
import { surface } from './toon';

export interface SkyLook {
  fog: number;               // fog / horizon colour
  keyDir: THREE.Vector3;     // toward the planet (the key light comes from there)
}

const SKY_VS = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// All analytic: no textures. Stars are hashed into 3D cells of the view direction and drawn as soft dots at
// least ~2 px wide (single-pixel stars shimmer through the CRT filter).
const SKY_FS = /* glsl */ `
varying vec3 vDir;
uniform float uTime;
uniform vec3 uHorizon, uZenith, uNeb1, uNeb2, uNeb3;
uniform vec3 uBand;        // galaxy band: normal of its great circle
uniform vec3 uGal;         // far spiral galaxy: direction
uniform vec3 uPlanet;      // planet: direction
uniform vec3 uPlanetCol, uPlanetCol2;
uniform float uSeed;

float h31(vec3 p) { p = fract(p * 0.3183099 + uSeed); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vn3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int k = 0; k < 5; k++) { s += a * vn3(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }

float stars(vec3 d, float scale, float density, float size) {
  vec3 p = d * scale, c = floor(p);
  float r = h31(c);
  if (r > density) return 0.0;
  vec3 at = c + 0.2 + 0.6 * vec3(h31(c + 3.1), h31(c + 7.7), h31(c + 13.3));
  float dist = length(p - at);
  float tw = 0.75 + 0.25 * sin(uTime * (1.0 + 3.0 * h31(c + 5.0)) + r * 40.0);
  return smoothstep(size, size * 0.25, dist) * tw * (0.5 + 0.5 * h31(c + 9.0));
}

// basis around a direction, for drawing a flat thing (galaxy, planet) on the sky
void basis(vec3 n, out vec3 u, out vec3 v) {
  u = normalize(cross(abs(n.y) < 0.95 ? vec3(0,1,0) : vec3(1,0,0), n));
  v = cross(n, u);
}

void main() {
  vec3 d = normalize(vDir);
  // base: black, with the faintest tint near the galaxy band (space has no horizon: stars all the way round)
  float bd0 = dot(d, uBand);
  vec3 col = mix(uZenith, uHorizon, exp(-bd0 * bd0 * 6.0));

  // galaxy band: a dusty glowing strip along a great circle
  float bd = dot(d, uBand);
  float band = exp(-bd * bd * 18.0);
  float dust = fbm(d * 5.0);
  float lanes = smoothstep(0.42, 0.62, fbm(d * 11.0 + 4.0));    // dark dust lanes cut through it
  col += band * (0.35 + 0.6 * dust) * mix(uNeb1, uNeb2, dust) * 0.12 * (1.0 - 0.6 * lanes);

  // nebula wisps elsewhere
  float neb = smoothstep(0.6, 0.9, fbm(d * 2.4 + 20.0));
  col += neb * mix(uNeb2, uNeb3, fbm(d * 4.0)) * 0.05;

  // stars: three layers, the band holds more of them
  float s = stars(d, 260.0, 0.008 + band * 0.05, 0.42) * 0.8
          + stars(d, 140.0, 0.008 + band * 0.03, 0.36) * 1.1
          + stars(d, 60.0, 0.006, 0.30) * 1.6;
  col += vec3(0.9, 0.92, 1.0) * s;

  // a far spiral galaxy: a tilted disc with a bright core and two arms
  vec3 gu, gv; basis(uGal, gu, gv);
  vec2 gp = vec2(dot(d, gu), dot(d, gv) * 2.2) / 0.075;      // tilted: squashed one way
  float gr = length(gp);
  if (dot(d, uGal) > 0.0 && gr < 1.6) {
    float ga = atan(gp.y, gp.x);
    float arms = 0.5 + 0.5 * cos(2.0 * (ga - log(gr + 0.05) * 2.6));
    float disc = exp(-gr * 2.4);
    col += (mix(uNeb3, vec3(1.0, 0.92, 0.85), exp(-gr * 6.0)) * (disc * (0.35 + 0.65 * arms) + exp(-gr * 14.0) * 1.2)) * 0.55;
  }

  // the planet: a lit disc (light from the far side, so mostly a crescent) with a ring
  vec3 pu, pv; basis(uPlanet, pu, pv);
  vec2 pp = vec2(dot(d, pu), dot(d, pv));
  float facing = dot(d, uPlanet);
  float PR = 0.16;
  float pr = length(pp) / PR;
  if (facing > 0.0) {
    // ring behind / in front: an ellipse band
    vec2 rp = vec2(pp.x * cos(0.35) + pp.y * sin(0.35), -pp.x * sin(0.35) + pp.y * cos(0.35)) / PR;
    float re = length(vec2(rp.x, rp.y * 4.2));
    float ring = smoothstep(1.45, 1.5, re) * smoothstep(2.25, 2.15, re) * (0.6 + 0.4 * sin(re * 40.0));
    bool ringFront = rp.y < 0.0;
    if (pr < 1.0) {
      float z = sqrt(1.0 - pr * pr);
      vec3 n = normalize(vec3(pp / PR, z));
      float lit = clamp(dot(n, normalize(vec3(-0.75, 0.45, 0.35))), 0.0, 1.0);
      float bands = fbm(vec3(pp.y / PR * 6.0, pp.x / PR * 0.6, uSeed * 10.0));
      vec3 surf = mix(uPlanetCol2, uPlanetCol, bands);
      col = surf * (0.05 + 1.1 * pow(lit, 0.8)) + col * 0.0;
      col += uPlanetCol * pow(1.0 - z, 3.0) * 0.4;           // thin atmosphere at the rim
      if (ringFront) col = mix(col, uPlanetCol2 * 0.9 + 0.1, ring * 0.85);
    } else {
      col += uPlanetCol * exp(-(pr - 1.0) * 14.0) * 0.25;      // haze around it
      col = mix(col, uPlanetCol2 * 0.9 + 0.1, ring * 0.75);
    }
  }

  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const PALETTES = [
  { horizon: 0x0c0814, zenith: 0x010103, neb: [0x6a3f90, 0x903f78, 0x2f7080], planet: [0xd9a7ff, 0x6a4f9a], fog: 0x07050c },
  { horizon: 0x090a16, zenith: 0x010104, neb: [0x3f45a0, 0x7a3f95, 0x3f9088], planet: [0xa8d8ff, 0x3f5c8a], fog: 0x05060c },
  { horizon: 0x0e0810, zenith: 0x020102, neb: [0x903f68, 0x5a3fa0, 0xa07050], planet: [0xffb8a0, 0x8a4a5a], fog: 0x08050a },
  { horizon: 0x070b12, zenith: 0x010203, neb: [0x3f5aa0, 0x703f90, 0x40a090], planet: [0xc8f0ff, 0x4a6a7a], fog: 0x04060a },
];

const dirFrom = (az: number, el: number) => new THREE.Vector3(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az));

export function buildSky(seed: number): { mesh: THREE.Mesh; look: SkyLook; tick: (t: number) => void } {
  const rng = mulberry32((seed ^ 0x5ca1ab1e) >>> 0);
  const pal = PALETTES[Math.floor(rng() * PALETTES.length)];
  const planet = dirFrom(rng() * Math.PI * 2, 0.5 + rng() * 0.35);
  const gal = dirFrom(rng() * Math.PI * 2, 0.35 + rng() * 0.6);
  const band = new THREE.Vector3(rng() - 0.5, 0.6 + rng(), rng() - 0.5).normalize();
  const time = { value: 0 };
  const c = (h: number) => new THREE.Color(h);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uTime: time, uSeed: { value: rng() * 10 },
      uHorizon: { value: c(pal.horizon) }, uZenith: { value: c(pal.zenith) },
      uNeb1: { value: c(pal.neb[0]) }, uNeb2: { value: c(pal.neb[1]) }, uNeb3: { value: c(pal.neb[2]) },
      uBand: { value: band }, uGal: { value: gal }, uPlanet: { value: planet },
      uPlanetCol: { value: c(pal.planet[0]) }, uPlanetCol2: { value: c(pal.planet[1]) },
    },
    vertexShader: SKY_VS, fragmentShader: SKY_FS,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(240, 48, 24), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return { mesh, look: { fog: pal.fog, keyDir: planet.clone() }, tick: (t) => { time.value = t; } };
}

// ---------- the moon around the arena ----------

let glowTex: THREE.Texture | null = null;
function glow(): THREE.Texture {
  if (glowTex) return glowTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(cv);
  return glowTex;
}
const glowSprite = (color: number, size: number, opacity = 1) => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow(), color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  s.scale.setScalar(size);
  return s;
};

// the asteroid: a low-poly rock just big enough for the arena (a few metres of ragged rim past the fence),
// tapering into a jagged underside; a handful of loose rocks drift around it. Then floodlights on the rim corners.
export function buildSurroundings(seed: number, minX: number, maxX: number, minZ: number, maxZ: number): { group: THREE.Group; tick: (t: number) => void } {
  const rng = mulberry32((seed ^ 0x0b5e) >>> 0);
  const g = new THREE.Group();
  const cx0 = (minX + maxX) / 2, cz0 = (minZ + maxZ) / 2, hx = (maxX - minX) / 2, hz = (maxZ - minZ) / 2;
  const N = 72, LEVELS = 6, DEPTH = 22 + rng() * 10;
  const wob = Array.from({ length: 6 }, () => rng() * Math.PI * 2);
  const noise = (a: number, k: number) => 0.5 + 0.25 * Math.sin(a * 3 + wob[k % 6]) + 0.25 * Math.sin(a * 7 + wob[(k + 2) % 6] + k);
  // the arena's square edge at angle a, and the rim beyond it
  const edge = (a: number) => { const c = Math.cos(a), sn = Math.sin(a); const t = Math.min(hx / Math.max(1e-6, Math.abs(c)), hz / Math.max(1e-6, Math.abs(sn))); return [cx0 + c * t, cz0 + sn * t]; };
  const rings: number[][][] = [];
  for (let l = 0; l <= LEVELS; l++) {
    const ring: number[][] = [];
    const f = l / LEVELS;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * Math.PI * 2;
      const [ex, ez] = edge(a);
      const c = Math.cos(a), sn = Math.sin(a);
      const corner = Math.abs(Math.abs(c) - Math.abs(sn)) < 0.25 ? 1.5 : 0; // room for the floodlight towers
      const rim = 3 + corner + noise(a, l) * 2.5 + (rng() - 0.5) * 0.8;
      const out = rim * (1 - 0.15 * f) - f * 0.0;
      const shrink = Math.pow(f, 1.4);                     // the underside tapers to a point
      const x = cx0 + (ex - cx0 + c * out) * (1 - shrink * 0.95) + (rng() - 0.5) * 2.2 * f;
      const z = cz0 + (ez - cz0 + sn * out) * (1 - shrink * 0.95) + (rng() - 0.5) * 2.2 * f;
      const y = l === 0 ? -0.04 : l === 1 ? -0.9 - rng() * 0.8 : -DEPTH * Math.pow(f, 0.9) + (rng() - 0.5) * 2.5;
      ring.push([x, y, z]);
    }
    rings.push(ring);
  }
  const pos: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => pos.push(...a, ...b, ...c);
  // top: from the arena's edge out to the rim (the arena floor covers the middle)
  for (let k = 0; k < N; k++) {
    const k2 = (k + 1) % N;
    const a0 = (k / N) * Math.PI * 2, a1 = (k2 / N) * Math.PI * 2;
    const [e0x, e0z] = edge(a0), [e1x, e1z] = edge(a1);
    const i0 = [e0x, -0.04, e0z], i1 = [e1x, -0.04, e1z];
    tri(i0, i1, rings[0][k2]); tri(i0, rings[0][k2], rings[0][k]);
  }
  // sides down to the tip
  for (let l = 0; l < LEVELS; l++) for (let k = 0; k < N; k++) {
    const k2 = (k + 1) % N, A = rings[l][k], B = rings[l][k2], C = rings[l + 1][k2], D = rings[l + 1][k];
    tri(A, D, C); tri(A, C, B);
  }
  const tip = [cx0 + (rng() - 0.5) * 6, -DEPTH - 6 - rng() * 6, cz0 + (rng() - 0.5) * 6];
  for (let k = 0; k < N; k++) tri(rings[LEVELS][k], tip, rings[LEVELS][(k + 1) % N]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals(); // unindexed: every face flat, a faceted rock
  const rockMat = surface('rough', { color: 0x4a4247, side: THREE.DoubleSide }); // (either winding lights right)
  const rock = new THREE.Mesh(geo, rockMat);
  rock.receiveShadow = true;
  g.add(rock);

  // loose rocks drifting nearby
  const rockGeo = new THREE.IcosahedronGeometry(1, 0);
  const drifters: { m: THREE.Mesh; s: number; ax: THREE.Vector3; r: number; a: number; y: number; w: number }[] = [];
  for (let i = 0; i < 12; i++) {
    const m = new THREE.Mesh(rockGeo, rockMat);
    const sz = 1.2 + rng() * (i < 3 ? 9 : 3.5);
    m.scale.set(sz * (0.8 + rng() * 0.5), sz * (0.7 + rng() * 0.4), sz * (0.8 + rng() * 0.5));
    const d = { m, s: sz, ax: new THREE.Vector3(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(), r: 45 + rng() * 110, a: rng() * Math.PI * 2, y: -30 + rng() * 60, w: (rng() - 0.5) * 0.02 };
    drifters.push(d);
    g.add(m);
  }

  // floodlight towers at the arena corners: a warm pool of light on the floor (no shadows: cheap)
  const box = new THREE.BoxGeometry(1, 1, 1), winGeo = new THREE.PlaneGeometry(1, 1);
  const pole = surface('metal', { color: 0x3a3c44 });
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff0d0, fog: false });
  const H = 15;
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  for (const [x, z] of [[minX - 2.5, minZ - 2.5], [maxX + 2.5, minZ - 2.5], [minX - 2.5, maxZ + 2.5], [maxX + 2.5, maxZ + 2.5]]) {
    const tower = new THREE.Group();
    const p = new THREE.Mesh(box, pole); p.scale.set(0.45, H, 0.45); p.position.set(x, H / 2, z); p.castShadow = true; tower.add(p);
    const head = new THREE.Group();
    head.position.set(x, H, z);
    head.lookAt(cx, 0, cz);
    const frame = new THREE.Mesh(box, pole); frame.scale.set(2.6, 1.4, 0.5); head.add(frame);
    for (let k = 0; k < 4; k++) {
      const l = new THREE.Mesh(winGeo, lampMat); l.scale.set(0.5, 0.5, 1); l.position.set(-0.9 + k * 0.6, 0, 0.27); head.add(l);
    }
    const halo = glowSprite(0xffd8a0, 9, 0.7); halo.position.z = 0.6; head.add(halo);
    tower.add(head);
    const light = new THREE.PointLight(0xffc890, 300, 80, 1.6);
    light.position.set(x + (cx - x) * 0.15, H - 1, z + (cz - z) * 0.15);
    tower.add(light);
    g.add(tower);
  }

  return {
    group: g,
    tick: (t) => {
      for (const d of drifters) {
        const a = d.a + t * d.w;
        d.m.position.set(cx0 + Math.cos(a) * d.r, d.y + Math.sin(t * 0.2 + d.r) * 0.6, cz0 + Math.sin(a) * d.r);
        d.m.setRotationFromAxisAngle(d.ax, t * 0.05 * (6 / (3 + d.s)));
      }
    },
  };
}
