// The world beyond the fence: a dead moon under open space. Everything here is scenery, made from the
// arena's seed so every arena gets its own sky (stars, a galaxy band, a far spiral galaxy, nebula, a ringed
// planet that is the key light) and its own skyline of abandoned base buildings, plus four floodlight towers.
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
  float up = d.y;
  // base: very dark purple near the horizon to near-black overhead
  vec3 col = mix(uHorizon, uZenith, smoothstep(-0.05, 0.6, up));

  // galaxy band: a dusty glowing strip along a great circle
  float bd = dot(d, uBand);
  float band = exp(-bd * bd * 18.0);
  float dust = fbm(d * 5.0);
  float lanes = smoothstep(0.42, 0.62, fbm(d * 11.0 + 4.0));    // dark dust lanes cut through it
  col += band * (0.45 + 0.6 * dust) * mix(uNeb1, uNeb2, dust) * 0.26 * (1.0 - 0.6 * lanes);

  // nebula wisps elsewhere
  float neb = smoothstep(0.6, 0.9, fbm(d * 2.4 + 20.0));
  col += neb * mix(uNeb2, uNeb3, fbm(d * 4.0)) * 0.13;

  // stars: three layers, the band holds more of them
  float s = stars(d, 260.0, 0.02 + band * 0.12, 0.42) * 0.8
          + stars(d, 140.0, 0.02 + band * 0.08, 0.36) * 1.1
          + stars(d, 60.0, 0.012, 0.30) * 1.6;
  col += vec3(0.9, 0.92, 1.0) * s * smoothstep(-0.02, 0.08, up);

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

  // below the horizon: the far ground fades into murk (the ground plane covers most of this)
  col = mix(col, uHorizon * 0.7, smoothstep(0.0, -0.06, up));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const PALETTES = [
  { horizon: 0x1c1030, zenith: 0x05030b, neb: [0x7a3fb0, 0xc0408a, 0x2f8fa0], planet: [0xd9a7ff, 0x6a4f9a], fog: 0x1a0f2c },
  { horizon: 0x16112e, zenith: 0x040410, neb: [0x4a4fc0, 0x9a3fb5, 0x3fb0a8], planet: [0xa8d8ff, 0x3f5c8a], fog: 0x15122b },
  { horizon: 0x221028, zenith: 0x07030a, neb: [0xb03f7a, 0x6a3fc0, 0xd08a5a], planet: [0xffb8a0, 0x8a4a5a], fog: 0x1d0f25 },
  { horizon: 0x101828, zenith: 0x03050b, neb: [0x3f6ac0, 0x8a3fb0, 0x40c0b0], planet: [0xc8f0ff, 0x4a6a7a], fog: 0x111626 },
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

// ground outside the arena (with a square hole for it), a skyline of dead base buildings, floodlight towers
export function buildSurroundings(seed: number, minX: number, maxX: number, minZ: number, maxZ: number): { group: THREE.Group; tick: (t: number) => void } {
  const rng = mulberry32((seed ^ 0x0b5e) >>> 0);
  const g = new THREE.Group();
  const R = 235;
  const ground = new THREE.BufferGeometry();
  const quads = [[-R, minX, -R, R], [maxX, R, -R, R], [minX, maxX, -R, minZ], [minX, maxX, maxZ, R]];
  const pos: number[] = [];
  for (const [x0, x1, z0, z1] of quads) pos.push(x0, -0.02, z1, x1, -0.02, z1, x1, -0.02, z0, x0, -0.02, z1, x1, -0.02, z0, x0, -0.02, z0);
  ground.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  ground.computeVertexNormals();
  const gm = new THREE.Mesh(ground, surface('rough', { color: 0x3a2f30 }));
  gm.receiveShadow = true;
  g.add(gm);

  // skyline: blocks with a few lit windows, tanks, domes, antenna masts with blinking lights
  const bodyMat = surface('rough', { color: 0x2a2833 });
  const metalMat = surface('metal', { color: 0x30333d });
  const winMat = new THREE.MeshBasicMaterial({ color: 0xffc070, fog: true });
  const winMat2 = new THREE.MeshBasicMaterial({ color: 0x8fd0ff, fog: true });
  const blinkers: THREE.Sprite[] = [];
  const box = new THREE.BoxGeometry(1, 1, 1), cyl = new THREE.CylinderGeometry(1, 1, 1, 18), dome = new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const winGeo = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * Math.PI * 2 + rng() * 0.15, d = 70 + rng() * 85;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    const kind = rng();
    const thing = new THREE.Group();
    thing.position.set(x, 0, z);
    thing.rotation.y = -a + Math.PI / 2 + (rng() - 0.5) * 0.4;
    if (kind < 0.45) {
      const w = 8 + rng() * 14, h = 6 + rng() * 22, dd = 6 + rng() * 12;
      const b = new THREE.Mesh(box, bodyMat); b.scale.set(w, h, dd); b.position.y = h / 2; thing.add(b);
      // windows on the face toward the arena
      const rows = Math.floor(h / 3), cols = Math.floor(w / 2.5);
      for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
        if (rng() > 0.16) continue;
        const wq = new THREE.Mesh(winGeo, rng() < 0.7 ? winMat : winMat2);
        wq.scale.set(1, 1.3, 1);
        wq.position.set(-w / 2 + 1.25 + k * 2.5, 2 + r * 3, -dd / 2 - 0.05);
        wq.rotation.y = Math.PI;
        thing.add(wq);
      }
      if (rng() < 0.4) { // a mast on the roof
        const m = new THREE.Mesh(box, metalMat); const mh = 6 + rng() * 10;
        m.scale.set(0.4, mh, 0.4); m.position.set((rng() - 0.5) * w * 0.6, h + mh / 2, 0); thing.add(m);
        const bl = glowSprite(0xff3020, 3.2); bl.position.set(m.position.x, h + mh + 0.3, 0); thing.add(bl); blinkers.push(bl);
      }
    } else if (kind < 0.7) {
      const r = 3 + rng() * 5, h = 5 + rng() * 10;
      const t = new THREE.Mesh(cyl, metalMat); t.scale.set(r, h, r); t.position.y = h / 2; thing.add(t);
      const top = new THREE.Mesh(dome, metalMat); top.scale.set(r, r * 0.5, r); top.position.y = h; thing.add(top);
    } else if (kind < 0.88) {
      const r = 9 + rng() * 14;
      const dm = new THREE.Mesh(dome, bodyMat); dm.scale.set(r, r * 0.75, r); thing.add(dm);
      if (rng() < 0.5) { const wq = new THREE.Mesh(winGeo, winMat2); wq.scale.set(r * 0.3, 1.2, 1); wq.position.set(0, r * 0.25, -r * 0.96); wq.rotation.y = Math.PI; thing.add(wq); }
    } else {
      const h = 22 + rng() * 26;
      const m = new THREE.Mesh(box, metalMat); m.scale.set(0.7, h, 0.7); m.position.y = h / 2; thing.add(m);
      const bl = glowSprite(0xff3020, 4.5); bl.position.y = h + 0.4; thing.add(bl); blinkers.push(bl);
    }
    g.add(thing);
  }

  // floodlight towers at the arena corners: a warm pool of light on the floor (no shadows: cheap)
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
    tick: (t) => { for (let i = 0; i < blinkers.length; i++) blinkers[i].visible = ((t + i * 0.37) % 1.6) < 0.5; },
  };
}
