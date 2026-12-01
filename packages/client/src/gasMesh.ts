// Flying gas puffs as soft smoke sprites: camera-facing quads with a baked puffy texture,
// each spun by its id, growing and thinning as the puff ages. One draw call.
// (Settled gas is drawn by gasFog.ts.)
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import { puffRadius, puffStrength, type Puff, type SimPlayer } from '../../shared/src/sim';

const MAX = TUNING.fart.maxPuffs;
const BASE = new THREE.Color(0xc4dc32);  // toxic yellow-green
const OLD = new THREE.Color(0x9bb03a);
const OWN = new THREE.Color(0xe2ebaa);
const TEAM = [new THREE.Color(0xd8783a), new THREE.Color(0x4a8ae0)].map((c) => c.lerp(BASE, 0.45));
const NEAR = 1.8; // m: sprites closer than this fade out

// puffy smoke texture: a few soft lumps, baked once
function smokeTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 14; i++) {
    const a = rnd() * Math.PI * 2, d = rnd() * S * 0.2;
    const x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d, r = S * (0.18 + rnd() * 0.2);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.42)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

const VS = /* glsl */ `
attribute vec4 aPuff;   // x y z radius
attribute vec4 aColor;  // rgb alpha
attribute float aRot;
varying vec2 vUv;
varying vec4 vColor;
uniform float uNear;
void main() {
  vUv = uv;
  vec4 mv = viewMatrix * vec4(aPuff.xyz, 1.0);
  float c = cos(aRot), s = sin(aRot);
  vec2 q = vec2(c * position.x - s * position.y, s * position.x + c * position.y) * aPuff.w * 1.35;
  mv.xy += q;
  float dist = -mv.z;
  vColor = aColor;
  vColor.a *= clamp((dist - aPuff.w * 0.3) / uNear, 0.0, 1.0);
  gl_Position = projectionMatrix * mv;
}
`;
const FS = /* glsl */ `
uniform sampler2D tSmoke;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  float a = texture2D(tSmoke, vUv).a * vColor.a * 2.0;
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor.rgb, min(a, 0.9));
  #include <colorspace_fragment>
}
`;

const tint = new THREE.Color();

export class GasMesh {
  private mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private aPuff: THREE.InstancedBufferAttribute;
  private aColor: THREE.InstancedBufferAttribute;
  private aRot: THREE.InstancedBufferAttribute;

  constructor(scene: THREE.Scene) {
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setAttribute('uv', quad.getAttribute('uv'));
    const mk = (size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.aPuff = mk(4); this.aColor = mk(4); this.aRot = mk(1);
    this.geo.setAttribute('aPuff', this.aPuff);
    this.geo.setAttribute('aColor', this.aColor);
    this.geo.setAttribute('aRot', this.aRot);
    this.geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false,
      uniforms: { tSmoke: { value: smokeTexture() }, uNear: { value: NEAR } },
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
  }

  update(puffs: Puff[], players: SimPlayer[], me: number, t: number): void {
    const P = this.aPuff.array as Float32Array, C = this.aColor.array as Float32Array, R = this.aRot.array as Float32Array;
    const n = Math.min(puffs.length, MAX);
    for (let k = 0; k < n; k++) {
      const p = puffs[k];
      const s = puffStrength(p);
      P[k * 4] = p.x; P[k * 4 + 1] = p.y; P[k * 4 + 2] = p.z; P[k * 4 + 3] = puffRadius(p);
      const o = players[p.owner];
      if (o && o.team >= 0) tint.copy(TEAM[o.team] ?? BASE);
      else if (p.owner === me) tint.copy(OWN);
      else tint.copy(OLD).lerp(BASE, s);
      C[k * 4] = tint.r; C[k * 4 + 1] = tint.g; C[k * 4 + 2] = tint.b;
      C[k * 4 + 3] = (p.contactDmg > 0 ? 0.6 : 0.45) * (0.3 + 0.7 * s);
      R[k] = p.id * 2.399 + t * (p.id % 2 ? 0.6 : -0.6);
    }
    this.geo.instanceCount = n;
    this.aPuff.needsUpdate = this.aColor.needsUpdate = this.aRot.needsUpdate = true;
  }
}
