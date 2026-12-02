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
import { HALFTONE } from './toon';
import { TUNING } from '../../shared/src/tuning';
import type { GasField } from '../../shared/src/gasfield';
import type { SimPlayer } from '../../shared/src/sim';
import type { Quality } from './settings';

const G = TUNING.gas;
const SURF_OFS = 2, SURF_RANGE = 8; // surf packed as (surf + 2) / 8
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
uniform float uTime;
uniform float uMaxD;
uniform float uThick;
uniform int uTeams;           // 0 FFA (b = own gas), 1 TDM (b = red, a = blue)
uniform vec3 uEdge, uCore, uDeep, uOwn, uRed, uBlue;

vec4 fieldAt(vec2 xz) {
  return texture2D(tField, (xz - uFieldOrigin) / uFieldSize);
}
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
    vec4 f = fieldAt(p.xz);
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

// Final pass: ink outlines, gas, and the retro treatment (late-90s console through a CRT):
// the scene arrives at a low fixed resolution with hard pixels; here it gets a limited colour depth with
// ordered dithering, then the tube: slight bulge, colour fringing, scanlines, dark corners.
const COMPOSITE_FS = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tFog;
uniform sampler2D tDepth;
uniform vec2 uPx;      // ink line offset in uv
uniform float uInk;    // 0 = no outlines
uniform float uNear, uFar;
uniform float uRetro;  // 0 off, 1 light, 2 full
uniform vec2 uRes;     // scene target size, px
uniform float uOutH;   // output height, px
// 1/viewZ is linear across the screen on any flat surface, so its second difference is zero on
// floors and walls however steeply you look at them, and spikes only at silhouettes.
float invZ(vec2 uv) {
  float ndc = texture2D(tDepth, uv).x * 2.0 - 1.0;
  return ((uFar + uNear) - ndc * (uFar - uNear)) / (2.0 * uNear * uFar);
}
vec3 shade(vec2 uv) {
  vec4 s = texture2D(tScene, uv);
  if (uInk > 0.0) {
    float c = invZ(uv);
    float l = invZ(uv - vec2(uPx.x, 0.0)), r = invZ(uv + vec2(uPx.x, 0.0));
    float d = invZ(uv - vec2(0.0, uPx.y)), u = invZ(uv + vec2(0.0, uPx.y));
    float nearest = max(max(max(l, r), max(d, u)), c);
    float e = (abs(l + r - 2.0 * c) + abs(d + u - 2.0 * c)) / nearest;
    float ink = smoothstep(0.035, 0.09, e) * uInk * smoothstep(90.0, 45.0, 1.0 / nearest); // fade far lines
    s.rgb = mix(s.rgb, vec3(0.05, 0.04, 0.08), ink);
  }
  vec4 f = texture2D(tFog, uv);
  return s.rgb * (1.0 - f.a) + f.rgb;
}
float bayer4(vec2 p) { // 4x4 ordered dither threshold, 0..1
  vec2 q = floor(mod(p, 4.0));
  float i = q.x + q.y * 4.0;
  float v = i < 0.5 ? 0.0 : i < 1.5 ? 8.0 : i < 2.5 ? 2.0 : i < 3.5 ? 10.0 : i < 4.5 ? 12.0 : i < 5.5 ? 4.0 : i < 6.5 ? 14.0 : i < 7.5 ? 6.0
    : i < 8.5 ? 3.0 : i < 9.5 ? 11.0 : i < 10.5 ? 1.0 : i < 11.5 ? 9.0 : i < 12.5 ? 15.0 : i < 13.5 ? 7.0 : i < 14.5 ? 13.0 : 5.0;
  return (v + 0.5) / 16.0;
}
void main() {
  if (uRetro < 0.5) {
    gl_FragColor = vec4(shade(vUv), 1.0);
    #include <colorspace_fragment>
    return;
  }
  float full = step(1.5, uRetro);
  // the tube bulges: sample from a slightly pinched position, black outside the glass
  vec2 cc = vUv * 2.0 - 1.0;
  float bulge = mix(0.012, 0.035, full);
  vec2 uv = (cc * (1.0 + bulge * dot(cc.yx, cc.yx) * vec2(0.6, 1.0))) * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  // colour fringing toward the edges
  vec2 fr = cc * dot(cc, cc) * mix(0.0006, 0.0016, full);
  vec3 col = vec3(shade(uv + fr).r, shade(uv).g, shade(uv - fr).b);
  // limited colour depth, ordered dither (in display space, on the game's own pixel grid)
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  float levels = mix(48.0, 24.0, full);
  col = floor(col * levels + bayer4(uv * uRes)) / levels;
  // scanlines: one dark gap per game row (only when rows are tall enough to show it), a touch of bloom on bright rows
  float rows = uRes.y;
  float gap = 0.5 + 0.5 * cos(uv.y * rows * 6.2831853);
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  float strength = mix(0.10, 0.24, full) * smoothstep(1.6, 2.6, uOutH / rows) * (1.0 - 0.5 * lum);
  col *= 1.0 - strength * (1.0 - gap);
  col *= 1.0 + mix(0.03, 0.07, full);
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
void main() {
  vec3 w = (modelMatrix * vec4(position, 1.0)).xyz;
  vec4 f = fieldAt(w.xz);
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
  private sheet: THREE.Mesh | null = null;
  private sheetMat: THREE.ShaderMaterial;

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
        uPx: { value: new THREE.Vector2() }, uInk: { value: 1 }, uNear: { value: 0.1 }, uFar: { value: 300 },
        uRetro: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) }, uOutH: { value: 1 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fogMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.sheetMat = new THREE.ShaderMaterial({
      vertexShader: SHEET_VS, fragmentShader: SHEET_FS, uniforms: this.uniforms,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
  }

  ink = true; // cel-shading outlines (medium/high)
  retro = 2;  // 0 off, 1 light, 2 full: low fixed render resolution + CRT pass
  setQuality(q: Quality): void { this.quality = q; }

  // new arena: size the field texture + sheet to the field
  setField(f: GasField | null): void {
    this.fieldTex?.dispose();
    this.fieldTex = null;
    if (this.sheet) { this.scene.remove(this.sheet); this.sheet.geometry.dispose(); this.sheet = null; }
    if (!f) return;
    this.n = f.n;
    this.fieldData = new Uint8Array(f.n * f.n * 4);
    const tex = new THREE.DataTexture(this.fieldData, f.n, f.n, THREE.RGBAFormat);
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
    this.sheet = new THREE.Mesh(geo, this.sheetMat);
    this.sheet.frustumCulled = false;
    this.sheet.renderOrder = 3;
    this.scene.add(this.sheet);
  }

  // copy densities + owner tint into the texture
  update(f: GasField | null, players: SimPlayer[], me: number, teams: boolean, time: number): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uTeams.value = teams ? 1 : 0;
    if (!f) { this.hasGas = false; if (this.sheet) this.sheet.visible = false; return; } // e.g. highlight reel
    if (!this.fieldTex || f.n !== this.n) return;
    const data = this.fieldData, inv = 255 / G.maxDensity;
    let any = false;
    for (let i = 0; i < f.d.length; i++) {
      const o = i * 4, dd = f.solid[i] ? 0 : f.d[i];
      const d = dd < G.minDensity ? 0 : dd;
      data[o] = Math.min(255, Math.round(d * inv));
      if (d > 0) any = true;
      // walls count as floor height so gas never appears to climb onto them at cell edges
      const surf = f.solid[i] ? 0 : f.surf[i];
      data[o + 1] = Math.round(Math.min(1, Math.max(0, (surf + SURF_OFS) / SURF_RANGE)) * 255);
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
    let w = Math.max(1, size.x), h = Math.max(1, size.y);
    this.compMat.uniforms.uOutH.value = h;
    // retro: the game is drawn at a fixed low height, like the consoles it's imitating, and scaled up with hard pixels
    const rows = this.retro === 2 ? 400 : this.retro === 1 ? 600 : 0;
    const lowres = rows > 0 && h > rows;
    if (lowres) { w = Math.max(1, Math.round((w / h) * rows)); h = rows; }
    HALFTONE.value = Math.max(4, h / 70); // character shading dots keep their size on screen
    const fogScale = lowres ? 1 : 0.5; // half resolution: soft gas hides it, and the raymarch costs a quarter
    const fw = Math.max(1, Math.round(w * fogScale)), fh = Math.max(1, Math.round(h * fogScale));
    const samples = lowres && this.retro === 2 ? 0 : 4; // full retro: jaggies and all
    if (!this.sceneRT || this.sceneRT.width !== w || this.sceneRT.height !== h || this.sceneRT.samples !== samples) {
      this.sceneRT?.dispose();
      this.sceneRT = new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType,
        samples,
        depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType),
      });
    }
    const filter = lowres ? THREE.NearestFilter : THREE.LinearFilter;
    if (this.sceneRT.texture.magFilter !== filter) {
      this.sceneRT.texture.magFilter = this.sceneRT.texture.minFilter = filter;
      this.sceneRT.texture.needsUpdate = true;
    }
    if (!this.fogRT || this.fogRT.width !== fw || this.fogRT.height !== fh) {
      this.fogRT?.dispose();
      this.fogRT = new THREE.WebGLRenderTarget(fw, fh, { type: THREE.HalfFloatType, depthBuffer: false });
    }
  }

  render(cam: THREE.PerspectiveCamera): void {
    const r = this.renderer;
    if (this.sheet) this.sheet.visible = !!this.fieldTex && this.quality === 'low';
    // low graphics without the retro look: straight to the screen. (With it, the small target is cheaper still.)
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
    cu.uInk.value = this.ink ? 1 : 0;
    cu.uNear.value = cam.near; cu.uFar.value = cam.far;
    cu.uRetro.value = this.retro;
    cu.uRes.value.set(sceneRT.width, sceneRT.height);
    const thick = Math.max(1, sceneRT.height / 720) * 1.25; // line weight scales with resolution
    cu.uPx.value.set(thick / sceneRT.width, thick / sceneRT.height);
    this.quad.material = this.compMat;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);
  }
}
