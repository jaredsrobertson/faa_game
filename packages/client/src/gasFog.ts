// Settled gas, drawn as volumetric ground fog.
//
// The gas field (density per 1.25 m cell) is uploaded as a small texture every frame.
// medium/high: the scene renders into an offscreen target with a depth texture; a fog pass
//   raymarches the gas layer per pixel (stops at the first solid surface, so spheres inside
//   gas are correctly half-hidden), shapes it with a tileable 3D noise texture, then a
//   composite pass lays the fog over the scene.
// low: no offscreen passes; a translucent noise sheet sits on top of the gas instead.
//
// Accumulated opacity is capped so a sphere inside the thickest gas is always faintly visible.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import type { GasField } from '../../shared/src/gasfield';
import type { SimPlayer } from '../../shared/src/sim';
import type { Quality } from './settings';

const G = TUNING.gas;
const SURF_OFS = 2, SURF_RANGE = 10; // surf packed as (surf + 2) / 10 (deck layer: 0 = no deck)
const MAX_ALPHA = 0.8;              // never fully hide a sphere

// colors (linear-ish, the fog is unlit): toxic yellow-green, brighter at the surface
const EDGE = new THREE.Color(0xd8f03a);
const CORE = new THREE.Color(0x7d9c12);
const DEEP = new THREE.Color(0x4f6a0c);
const OWN = new THREE.Color(0xe6efb0);
const RED = new THREE.Color(0xe0603a);
const BLUE = new THREE.Color(0x3a82e0);

// ---- tileable 3D value noise, 32^3, baked once ----
function noiseTexture(): THREE.Data3DTexture {
  const N = 32;
  const lat = new Float32Array(8 * 8 * 8);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < lat.length; i++) lat[i] = rnd();
  const L = (x: number, y: number, z: number) => lat[((z & 7) * 8 + (y & 7)) * 8 + (x & 7)];
  const sm = (t: number) => t * t * (3 - 2 * t);
  const value = (x: number, y: number, z: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = sm(x - xi), fy = sm(y - yi), fz = sm(z - zi);
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const x00 = lerp(L(xi, yi, zi), L(xi + 1, yi, zi), fx), x10 = lerp(L(xi, yi + 1, zi), L(xi + 1, yi + 1, zi), fx);
    const x01 = lerp(L(xi, yi, zi + 1), L(xi + 1, yi, zi + 1), fx), x11 = lerp(L(xi, yi + 1, zi + 1), L(xi + 1, yi + 1, zi + 1), fx);
    return lerp(lerp(x00, x10, fy), lerp(x01, x11, fy), fz);
  };
  const data = new Uint8Array(N * N * N);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    // two octaves; lattice period 8 at 1/4 scale and 8 at 1/2 scale... both wrap at N
    const s = 8 / N;
    const v = value(x * s, y * s, z * s) * 0.65 + value(x * s * 2 + 3.1, y * s * 2 + 1.7, z * s * 2 + 5.3) * 0.35;
    data[(z * N + y) * N + x] = Math.round(v * 255);
  }
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RedFormat;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

// shared GLSL: field lookup + gas shape
const FIELD_GLSL = /* glsl */ `
uniform sampler2D tField;     // r density/maxD, g (surf+2)/8, b own|red weight, a blue weight
uniform sampler3D tNoise;
uniform vec2 uFieldOrigin;    // world x/z of the field's min corner
uniform float uFieldSize;     // world size of the field (n * cell)
uniform float uLayers;        // 1, or 2: the deck layer sits above the ground layer in the texture
uniform float uFieldN;        // cells per side
uniform float uTime;
uniform float uMaxD;
uniform float uThick;
uniform int uTeams;           // 0 FFA (b = own gas), 1 TDM (b = red, a = blue)
uniform vec3 uEdge, uCore, uDeep, uOwn, uRed, uBlue;

vec4 layerAt(vec2 xz, float layer) {
  vec2 uv = (xz - uFieldOrigin) / uFieldSize;
  uv.y = (clamp(uv.y, 0.5 / uFieldN, 1.0 - 0.5 / uFieldN) + layer) / uLayers; // never blend across the seam
  return texture2D(tField, uv);
}
// the gas at a point: the deck's if there is a deck here and the point is up on it
vec4 fieldAtY(vec2 xz, float y) {
  vec4 f = layerAt(xz, 0.0);
  if (uLayers > 1.5) {
    vec4 u = layerAt(xz, 1.0);
    if (u.g > 0.02 && y > u.g * ${SURF_RANGE.toFixed(1)} - ${SURF_OFS.toFixed(1)} - 0.35) return u;
  }
  return f;
}
vec4 fieldAt(vec2 xz) { return layerAt(xz, 0.0); }
float gasTop(vec4 f, out float surf, out float d) {
  d = f.r * uMaxD;
  surf = f.g * ${SURF_RANGE.toFixed(1)} - ${SURF_OFS.toFixed(1)};
  return surf + 0.3 + d * uThick * 1.2;
}
float swirl(vec3 p) {
  vec3 q = p * 0.33 + vec3(uTime * 0.05, -uTime * 0.02, uTime * 0.035);
  float n = texture(tNoise, q).r;
  n = n * 0.6 + texture(tNoise, p * 0.9 + vec3(-uTime * 0.11, uTime * 0.04, n * 0.6)).r * 0.4;
  return n;
}
vec3 gasColor(vec4 f, float d, float edge) {
  vec3 c = mix(uCore, uEdge, edge);
  c = mix(c, uDeep, clamp((d - 1.2) / 2.0, 0.0, 1.0) * (1.0 - edge));
  if (uTeams == 1) {
    c = mix(c, uRed * 0.9 + c * 0.25, f.b * 0.55);
    c = mix(c, uBlue * 0.9 + c * 0.25, f.a * 0.55);
  } else {
    c = mix(c, uOwn, f.b * 0.6);
  }
  return c;
}
`;

const FULLSCREEN_VS = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FOG_FS = /* glsl */ `
precision highp float;
precision highp sampler3D;
varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform mat4 uCamWorld;
uniform float uYMin, uYMax;
uniform int uSteps;
${FIELD_GLSL}

// interleaved gradient noise: stable per pixel, so a still view doesn't shimmer
float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 vp = uProjInv * ndc; vp /= vp.w;
  vec3 hitW = (uCamWorld * vec4(vp.xyz, 1.0)).xyz;
  vec3 ro = uCamWorld[3].xyz; // (cameraPosition here would be the fullscreen quad's camera)
  vec3 rd = normalize(hitW - ro);
  float tMax = depth >= 1.0 ? 1e4 : length(hitW - ro);

  // clip the ray to the gas slab (y) and the field square (x/z)
  float t0 = 0.0, t1 = tMax;
  if (abs(rd.y) < 1e-4) { if (ro.y < uYMin || ro.y > uYMax) { gl_FragColor = vec4(0.0); return; } }
  else {
    float ta = (uYMin - ro.y) / rd.y, tb = (uYMax - ro.y) / rd.y;
    t0 = max(t0, min(ta, tb)); t1 = min(t1, max(ta, tb));
  }
  vec2 lo = uFieldOrigin, hi = uFieldOrigin + vec2(uFieldSize);
  for (int k = 0; k < 2; k++) {
    float o = k == 0 ? ro.x : ro.z, r = k == 0 ? rd.x : rd.z, a = k == 0 ? lo.x : lo.y, b = k == 0 ? hi.x : hi.y;
    if (abs(r) < 1e-5) { if (o < a || o > b) { gl_FragColor = vec4(0.0); return; } }
    else { float ta = (a - o) / r, tb = (b - o) / r; t0 = max(t0, min(ta, tb)); t1 = min(t1, max(ta, tb)); }
  }
  t1 = min(t1, 70.0);
  if (t1 <= t0) { gl_FragColor = vec4(0.0); return; }

  float len = t1 - t0;
  float dt = len / float(uSteps);
  float t = t0 + dt * hash(gl_FragCoord.xy);   // jitter hides step banding
  vec3 col = vec3(0.0);
  float A = 0.0;
  for (int i = 0; i < 48; i++) {
    if (i >= uSteps || A > 0.97) break;
    vec3 p = ro + rd * t;
    vec4 f = fieldAtY(p.xz, p.y);
    if (f.r > 0.004) {
      float surf, d;
      float top = gasTop(f, surf, d);
      if (p.y < top + 0.15) {
        float n = swirl(p);
        // wispy top: the surface rises and falls with the noise
        float h = top + (n - 0.5) * 0.5;
        float inside = smoothstep(h + 0.12, h - 0.3, p.y);
        // gas right at the lens is thinned so standing in a pool tints the view without blinding you
        float k = 3.2 * pow(min(d, 3.0), 0.6) * inside * (0.45 + n * 0.9) * smoothstep(0.4, 3.0, t);
        float a = 1.0 - exp(-k * dt);
        float edge = smoothstep(h - 0.6, h, p.y);
        col += (1.0 - A) * a * gasColor(f, d, edge);
        A += (1.0 - A) * a;
      }
    }
    t += dt;
  }
  if (A > ${MAX_ALPHA.toFixed(2)}) { col *= ${MAX_ALPHA.toFixed(2)} / A; A = ${MAX_ALPHA.toFixed(2)}; }
  gl_FragColor = vec4(col, A); // premultiplied
}
`;

// Final pass: gas, and the retro treatment: the game at full sharpness, shown on an old tube TV.
// Bulging glass with a dark frame, colour fringing toward the edges, faint scanlines, and a sky that steps
// through a few bands of colour the way a limited palette would (the sky only: everything else keeps its colours).
const COMPOSITE_FS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tFog;
uniform sampler2D tDepth;
uniform float uRetro;  // 0 off, 1 light, 2 full
uniform float uOutH;   // output height, px
uniform float uGlow;   // gas halo reach (0 = off)
uniform float uAspect;
vec3 shade(vec2 uv) {
  vec4 s = texture2D(tScene, uv);
  if (uRetro > 0.5 && texture2D(tDepth, uv).x >= 1.0) { // open sky: banded
    vec3 c = pow(max(s.rgb, 0.0), vec3(1.0 / 2.2));
    s.rgb = pow(floor(c * 26.0 + 0.5) / 26.0, vec3(2.2));
  }
  vec4 f = texture2D(tFog, uv);
  // the gas glows: a soft halo of its own colour spills past its edges (cheap blur of the half-res gas layer)
  vec3 halo = vec3(0.0);
  if (uGlow > 0.0) {
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.785398;
      vec2 o = vec2(cos(a), sin(a)) * vec2(uGlow / uAspect, uGlow);
      halo += texture2D(tFog, uv + o).rgb + texture2D(tFog, uv + o * 2.2).rgb * 0.6;
    }
    halo *= 0.055;
  }
  return s.rgb * (1.0 - f.a) + f.rgb + halo;
}
void main() {
  if (uRetro < 0.5) {
    gl_FragColor = vec4(shade(vUv), 1.0);
    #include <colorspace_fragment>
    return;
  }
  float full = step(1.5, uRetro);
  // the glass bulges: sample from a pinched position; outside the glass is the frame.
  // Full: scaled so the picture reaches the screen's edges at the middle of each side (only the corners round off).
  vec2 cc = vUv * 2.0 - 1.0;
  float bulge = mix(0.012, 0.05, full);
  vec2 k = bulge * vec2(0.6, 1.0);
  vec2 uv = cc * (1.0 + k * dot(cc.yx, cc.yx)) / (1.0 + k * full * 0.85) * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  // colour fringing toward the edges
  vec2 fr = cc * dot(cc, cc) * mix(0.0004, 0.0009, full);
  vec3 col = vec3(shade(uv + fr).r, shade(uv).g, shade(uv - fr).b);
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  // faint scanlines (a fixed number of rows, so they look the same on any monitor), a little glow to pay for them
  float rows = min(360.0, uOutH / 3.0);
  float gap = 0.5 - 0.5 * cos(uv.y * rows * 6.2831853);
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  col *= 1.0 - mix(0.05, 0.10, full) * gap * (1.0 - 0.5 * lum);
  col *= 1.0 + mix(0.02, 0.04, full);
  // dark corners
  vec2 v = uv * (1.0 - uv);
  col *= mix(1.0, pow(clamp(v.x * v.y * 22.0, 0.0, 1.0), 0.16), mix(0.5, 1.0, full));
  gl_FragColor = vec4(pow(col, vec3(2.2)), 1.0);
  #include <colorspace_fragment>
}
`;

// low quality: a noisy translucent sheet resting on the gas top
const SHEET_VS = /* glsl */ `
precision highp sampler3D;
${FIELD_GLSL}
varying vec3 vW;
varying vec4 vF;
varying float vD;
uniform float uSheetLayer;
void main() {
  vec3 w = (modelMatrix * vec4(position, 1.0)).xyz;
  vec4 f = layerAt(w.xz, uSheetLayer);
  float surf, d;
  float top = gasTop(f, surf, d);
  w.y = top - 0.15;
  vW = w; vF = f; vD = d;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;
const SHEET_FS = /* glsl */ `
precision highp sampler3D;
${FIELD_GLSL}
varying vec3 vW;
varying vec4 vF;
varying float vD;
void main() {
  if (vF.r < 0.004) discard;
  float n = swirl(vW);
  float a = clamp(pow(min(vD, 3.0), 0.6) * 0.75, 0.0, ${MAX_ALPHA.toFixed(2)}) * (0.55 + n * 0.8);
  vec3 c = gasColor(vF, vD, 0.55 + (n - 0.5) * 0.6);
  gl_FragColor = vec4(c, min(a, ${MAX_ALPHA.toFixed(2)}));
  #include <colorspace_fragment>
}
`;

export class GasFog {
  private noise = noiseTexture();
  private fieldTex: THREE.DataTexture | null = null;
  private fieldData = new Uint8Array(4);
  private n = 0;
  private quality: Quality = 'high';
  private uniforms = {
    tField: { value: null as THREE.Texture | null },
    tNoise: { value: this.noise as THREE.Texture },
    uFieldOrigin: { value: new THREE.Vector2() },
    uFieldSize: { value: 1 },
    uLayers: { value: 1 },
    uFieldN: { value: 1 },
    uTime: { value: 0 },
    uMaxD: { value: G.maxDensity },
    uThick: { value: G.thickness },
    uTeams: { value: 0 },
    uEdge: { value: EDGE }, uCore: { value: CORE }, uDeep: { value: DEEP },
    uOwn: { value: OWN }, uRed: { value: RED }, uBlue: { value: BLUE },
  };

  // medium/high path
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private fogRT: THREE.WebGLRenderTarget | null = null;
  private fogMat: THREE.ShaderMaterial;
  private compMat: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private yMax = 4;
  private hasGas = false;

  // low path
  private sheets: THREE.Mesh[] = [];
  private sheetMats: THREE.ShaderMaterial[];
  private layers = 1;

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene) {
    this.fogMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VS, fragmentShader: FOG_FS, depthTest: false, depthWrite: false,
      uniforms: {
        ...this.uniforms,
        tDepth: { value: null }, uProjInv: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
        uYMin: { value: -1.6 }, uYMax: { value: 4 },
        uSteps: { value: 24 },
      },
    });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VS, fragmentShader: COMPOSITE_FS, depthTest: false, depthWrite: false,
      uniforms: {
        tScene: { value: null }, tFog: { value: null }, tDepth: { value: null },
        uRetro: { value: 0 }, uOutH: { value: 1 }, uGlow: { value: 0.012 }, uAspect: { value: 1 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fogMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.sheetMats = [0, 1].map((layer) => new THREE.ShaderMaterial({
      vertexShader: SHEET_VS, fragmentShader: SHEET_FS, uniforms: { ...this.uniforms, uSheetLayer: { value: layer } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
  }

  retro = 2;  // 0 off, 1 light, 2 full: the CRT pass
  setQuality(q: Quality): void { this.quality = q; }

  // new arena: size the field texture + sheet to the field
  setField(f: GasField | null): void {
    this.fieldTex?.dispose();
    this.fieldTex = null;
    for (const sh of this.sheets) { this.scene.remove(sh); sh.geometry.dispose(); }
    this.sheets = [];
    if (!f) return;
    this.n = f.n;
    this.layers = f.layers;
    this.uniforms.uLayers.value = f.layers;
    this.uniforms.uFieldN.value = f.n;
    this.fieldData = new Uint8Array(f.n * f.n * f.layers * 4);
    const tex = new THREE.DataTexture(this.fieldData, f.n, f.n * f.layers, THREE.RGBAFormat);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.fieldTex = tex;
    this.uniforms.tField.value = tex;
    this.uniforms.uFieldOrigin.value.set(f.origin, f.origin);
    this.uniforms.uFieldSize.value = f.n * f.cell;
    let maxSurf = 0;
    for (let i = 0; i < f.surf.length; i++) if (!f.solid[i] && f.surf[i] > maxSurf) maxSurf = f.surf[i];
    this.yMax = maxSurf + 0.6 + G.maxDensity * G.thickness * 1.2;
    const size = f.n * f.cell;
    const geo = new THREE.PlaneGeometry(size, size, f.n * 2, f.n * 2).rotateX(-Math.PI / 2);
    geo.translate(f.origin + size / 2, 0, f.origin + size / 2);
    for (let l = 0; l < f.layers; l++) {
      const sh = new THREE.Mesh(geo, this.sheetMats[l]);
      sh.frustumCulled = false;
      sh.renderOrder = 3;
      this.scene.add(sh);
      this.sheets.push(sh);
    }
  }

  // copy densities + owner tint into the texture
  update(f: GasField | null, players: SimPlayer[], me: number, teams: boolean, time: number): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uTeams.value = teams ? 1 : 0;
    if (!f) { this.hasGas = false; for (const sh of this.sheets) sh.visible = false; return; } // e.g. highlight reel
    if (!this.fieldTex || f.n !== this.n || f.layers !== this.layers) return;
    const N = f.n * f.n;
    const data = this.fieldData, inv = 255 / G.maxDensity;
    let any = false;
    for (let i = 0; i < f.d.length; i++) {
      const o = i * 4, dd = f.solid[i] ? 0 : f.d[i];
      const d = dd < G.minDensity ? 0 : dd;
      data[o] = Math.min(255, Math.round(d * inv));
      if (d > 0) any = true;
      // walls count as floor height so gas never appears to climb onto them at cell edges
      const surf = f.solid[i] ? 0 : f.surf[i];
      data[o + 1] = i >= N && f.solid[i] ? 0 : Math.round(Math.min(1, Math.max(0, (surf + SURF_OFS) / SURF_RANGE)) * 255);
      let b = 0, a = 0;
      const ow = f.owner[i];
      if (d > 0 && ow >= 0) {
        if (teams) { const tm = players[ow]?.team ?? -1; if (tm === 0) b = 255; else if (tm === 1) a = 255; }
        else if (ow === me) b = 255;
      }
      data[o + 2] = b; data[o + 3] = a;
    }
    if (any || this.hasGas) this.fieldTex.needsUpdate = true; // nothing to upload while the arena is clear
    this.hasGas = any;
  }

  private ensureTargets(): void {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(1, size.x), h = Math.max(1, size.y);
    this.compMat.uniforms.uOutH.value = h;
    this.compMat.uniforms.uAspect.value = w / h;
    const fogScale = 0.5; // half resolution: soft gas hides it, and the raymarch costs a quarter
    const fw = Math.max(1, Math.round(w * fogScale)), fh = Math.max(1, Math.round(h * fogScale));
    if (!this.sceneRT || this.sceneRT.width !== w || this.sceneRT.height !== h) {
      this.sceneRT?.dispose();
      this.sceneRT = new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType,
        samples: 4,
        depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType),
      });
    }
    if (!this.fogRT || this.fogRT.width !== fw || this.fogRT.height !== fh) {
      this.fogRT?.dispose();
      this.fogRT = new THREE.WebGLRenderTarget(fw, fh, { type: THREE.HalfFloatType, depthBuffer: false });
    }
  }

  render(cam: THREE.PerspectiveCamera): void {
    const r = this.renderer;
    for (const sh of this.sheets) sh.visible = !!this.fieldTex && this.quality === 'low';
    // low graphics without the retro look: straight to the screen
    if (this.quality === 'low' && this.retro === 0) { r.setRenderTarget(null); r.render(this.scene, cam); return; }

    this.ensureTargets();
    const sceneRT = this.sceneRT!, fogRT = this.fogRT!;
    r.setRenderTarget(sceneRT);
    r.render(this.scene, cam);

    const u = this.fogMat.uniforms;
    u.tDepth.value = sceneRT.depthTexture;
    u.uProjInv.value.copy(cam.projectionMatrixInverse);
    u.uCamWorld.value.copy(cam.matrixWorld);
    u.uYMax.value = this.yMax;
    u.uSteps.value = this.quality === 'high' ? 22 : 14;
    r.setRenderTarget(fogRT);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    if (this.fieldTex && this.hasGas && this.quality !== 'low') { // no gas anywhere: skip the raymarch entirely (low: the sheet does it)
      this.quad.material = this.fogMat;
      r.render(this.quadScene, this.quadCam);
    }

    this.compMat.uniforms.tScene.value = sceneRT.texture;
    this.compMat.uniforms.tFog.value = fogRT.texture;
    const cu = this.compMat.uniforms;
    cu.tDepth.value = sceneRT.depthTexture;
    cu.uRetro.value = this.retro;
    cu.uGlow.value = this.hasGas && this.quality !== 'low' ? 0.012 : 0;
    this.quad.material = this.compMat;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);
  }
}
