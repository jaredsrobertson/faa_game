// One-shot world effects: mega shockwave (ground ring + dome) and flung debris. Pooled.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';

const RING_GEO = new THREE.RingGeometry(0.82, 1, 48).rotateX(-Math.PI / 2);
const DOME_GEO = new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
const BIT_GEO = new THREE.IcosahedronGeometry(0.09, 0);
const BIT_MAT = new THREE.MeshLambertMaterial({ color: 0x7a8a34 });
const MAX_BITS = 160;

interface Wave { ring: THREE.Mesh; dome: THREE.Mesh; t: number; }
interface Bit { x: number; y: number; z: number; vx: number; vy: number; vz: number; t: number; }

export class Effects {
  private group = new THREE.Group();
  private waves: Wave[] = [];
  private bits: Bit[] = [];
  private bitMesh: THREE.InstancedMesh;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    this.bitMesh = new THREE.InstancedMesh(BIT_GEO, BIT_MAT, MAX_BITS);
    this.bitMesh.frustumCulled = false;
    this.bitMesh.count = 0;
    this.group.add(this.bitMesh);
  }

  mega(x: number, y: number, z: number): void {
    let w = this.waves.find((v) => v.t >= 1);
    if (!w) {
      const ring = new THREE.Mesh(RING_GEO, new THREE.MeshBasicMaterial({ color: 0xd7f06a, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      const dome = new THREE.Mesh(DOME_GEO, new THREE.MeshBasicMaterial({ color: 0xa9c94a, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      w = { ring, dome, t: 1 };
      this.group.add(ring, dome);
      this.waves.push(w);
    }
    w.t = 0;
    w.ring.position.set(x, y - TUNING.player.radius + 0.05, z);
    w.dome.position.set(x, y - TUNING.player.radius, z);
    w.ring.visible = w.dome.visible = true;
    for (let i = 0; i < 28; i++) {
      const a = Math.random() * Math.PI * 2, sp = 5 + Math.random() * 7;
      const bit = { x, y: y - 0.2, z, vx: Math.cos(a) * sp, vy: 3 + Math.random() * 6, vz: Math.sin(a) * sp, t: 0 };
      if (this.bits.length < MAX_BITS) this.bits.push(bit);
      else this.bits[(Math.random() * MAX_BITS) | 0] = bit;
    }
  }

  clear(): void {
    for (const w of this.waves) { w.t = 1; w.ring.visible = w.dome.visible = false; }
    this.bits.length = 0;
    this.bitMesh.count = 0;
  }

  update(dt: number): void {
    const R = TUNING.mega.radius;
    for (const w of this.waves) {
      if (w.t >= 1) continue;
      w.t = Math.min(1, w.t + dt / 0.55);
      const e = 1 - (1 - w.t) ** 3; // ease out
      w.ring.scale.setScalar(0.5 + e * R * 1.1);
      w.dome.scale.set(0.4 + e * R, 0.25 + e * R * 0.55, 0.4 + e * R);
      (w.ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - w.t);
      (w.dome.material as THREE.MeshBasicMaterial).opacity = 0.35 * (1 - w.t) ** 2;
      if (w.t >= 1) w.ring.visible = w.dome.visible = false;
    }
    let n = 0;
    for (let i = this.bits.length - 1; i >= 0; i--) {
      const b = this.bits[i];
      b.t += dt;
      if (b.t > 1.1) { this.bits.splice(i, 1); continue; }
      b.vy -= 22 * dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      if (b.y < 0.05) { b.y = 0.05; b.vy *= -0.3; b.vx *= 0.6; b.vz *= 0.6; }
      this.p.set(b.x, b.y, b.z);
      this.s.setScalar(1.2 * (1 - b.t / 1.1) + 0.2);
      this.m4.compose(this.p, this.q, this.s);
      this.bitMesh.setMatrixAt(n++, this.m4);
    }
    this.bitMesh.count = n;
    this.bitMesh.instanceMatrix.needsUpdate = true;
  }
}
