// Gas rendering: flying puffs + settled gas (field cells) as soft instanced blobs.
// One draw call. Per-instance color + alpha; blobs fade out near the camera so
// standing in a pool doesn't white out the screen. TDM gas carries its team's tint,
// and your own gas reads paler so you can tell it's harmless to you.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import { TEAM_COLORS } from '../../shared/src/face';
import { puffRadius, puffStrength, type Puff, type SimPlayer } from '../../shared/src/sim';
import type { GasField } from '../../shared/src/gasfield';

const G = TUNING.gas;
const MAX = TUNING.fart.maxPuffs + 1600;
const GREEN = new THREE.Color(0x86a63c);
const PALE = new THREE.Color(0xb9c4a0);
const OWN = new THREE.Color(0xc9cf9a);
const TEAM = TEAM_COLORS.map((c) => new THREE.Color(c).lerp(GREEN, 0.55));
const NEAR = 2.6; // m: blobs closer than this to the camera fade out

const col = new THREE.Color();
const mat4 = new THREE.Matrix4();
const pos = new THREE.Vector3();
const scl = new THREE.Vector3();
const QUAT = new THREE.Quaternion();

export class GasMesh {
  private mesh: THREE.InstancedMesh;
  private alpha: THREE.InstancedBufferAttribute;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.IcosahedronGeometry(1, 2);
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    this.alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aAlpha', this.alpha);
    const mat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aAlpha;\nvarying float vAlpha;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlpha = aAlpha;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vAlpha;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse, opacity * vAlpha );');
    };
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; // instances span the arena; the default bounds would cull everything
    this.mesh.count = 0;
    this.mesh.renderOrder = 2;
    this.mesh.setColorAt(0, col.set(0xffffff)); // allocates instanceColor
    scene.add(this.mesh);
  }

  private tint(owner: number, players: SimPlayer[], me: number, out: THREE.Color, fresh: number): THREE.Color {
    const o = players[owner];
    if (o && o.team >= 0) return out.copy(PALE).lerp(TEAM[o.team], 0.4 + 0.6 * fresh);
    if (owner === me) return out.copy(PALE).lerp(OWN, fresh);
    return out.copy(PALE).lerp(GREEN, 0.35 + 0.65 * fresh);
  }

  update(puffs: Puff[], field: GasField | null, players: SimPlayer[], me: number, camPos: THREE.Vector3, t: number): void {
    let n = 0;
    const a = this.alpha.array as Float32Array;
    const fade = (x: number, y: number, z: number, r: number) => {
      const d = Math.hypot(x - camPos.x, y - camPos.y, z - camPos.z) - r * 0.6;
      return d >= NEAR ? 1 : Math.max(0, d / NEAR);
    };

    // settled gas: one squat blob per cell, gently breathing
    if (field) {
      const f = field, cell = f.cell;
      for (let i = 0; i < f.d.length && n < MAX - TUNING.fart.maxPuffs; i++) {
        const d = f.d[i];
        if (d < G.minDensity) continue;
        const x = f.origin + ((i % f.n) + 0.5) * cell, z = f.origin + (((i / f.n) | 0) + 0.5) * cell;
        const h = Math.max(0.28, Math.min(G.maxDensity, d) * G.thickness);
        const wob = Math.sin(t * 1.3 + i * 1.7) * 0.08;
        const y = f.surf[i] + h * 0.45;
        pos.set(x + Math.sin(i * 12.9) * 0.15, y + wob * h, z + Math.cos(i * 7.3) * 0.15);
        scl.set(cell * (0.95 + wob), h * 0.75 + 0.1, cell * (0.95 - wob));
        mat4.compose(pos, QUAT, scl);
        this.mesh.setMatrixAt(n, mat4);
        this.mesh.setColorAt(n, this.tint(f.owner[i], players, me, col, Math.min(1, d)));
        a[n] = Math.min(0.5, 0.08 + d * 0.32) * fade(pos.x, pos.y, pos.z, cell);
        n++;
      }
    }

    // flying puffs
    for (let k = 0; k < puffs.length && n < MAX; k++) {
      const p = puffs[k];
      const r = puffRadius(p), s = puffStrength(p);
      pos.set(p.x, p.y, p.z);
      scl.setScalar(r);
      mat4.compose(pos, QUAT, scl);
      this.mesh.setMatrixAt(n, mat4);
      this.mesh.setColorAt(n, this.tint(p.owner, players, me, col, s));
      a[n] = (p.contactDmg > 0 ? 0.55 : 0.45) * (0.35 + 0.65 * s) * fade(p.x, p.y, p.z, r);
      n++;
    }

    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }
}
