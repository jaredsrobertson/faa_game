// One-shot world effects: mega shockwave (ground ring + dome) and flung debris. Pooled.
import * as THREE from 'three';
import { toon } from './toon';
import { TUNING } from '../../shared/src/tuning';

const RING_GEO = new THREE.RingGeometry(0.82, 1, 48).rotateX(-Math.PI / 2);
const DOME_GEO = new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2);
const BIT_GEO = new THREE.IcosahedronGeometry(0.09, 0);
const BIT_MAT = toon({ color: 0xffffff });
const GAS_BIT = new THREE.Color(0x9bb81e), BROWN = new THREE.Color(0x5a3414);
const STREAK_GEO = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const MAX_STREAKS = 240;
const STREAK_LIFE = 9; // s
const MAX_BITS = 260;

interface Wave { ring: THREE.Mesh; dome: THREE.Mesh; t: number; }
interface Bit { x: number; y: number; z: number; vx: number; vy: number; vz: number; t: number; brown: boolean; color?: THREE.Color; size?: number; life?: number; }
interface Flame { x: number; y: number; z: number; vy: number; s: number; t: number; life: number; }
const MAX_FLAMES = 420;
const FLAME_GEO = new THREE.IcosahedronGeometry(1, 1);
const HOT = new THREE.Color(0xfff2a0), MID = new THREE.Color(0xff8a1e), COOL = new THREE.Color(0xb3200c);
interface Streak { x: number; y: number; z: number; yaw: number; len: number; w: number; t: number; }

export class Effects {
  private group = new THREE.Group();
  private waves: Wave[] = [];
  private bits: Bit[] = [];
  private bitMesh: THREE.InstancedMesh;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private streaks: Streak[] = [];
  private streakMesh: THREE.InstancedMesh;
  private streakAlpha: THREE.InstancedBufferAttribute;
  private lastStreak = new Map<number, { x: number; z: number }>();
  private yAxis = new THREE.Vector3(0, 1, 0);
  private flames: Flame[] = [];
  private flameMesh: THREE.InstancedMesh;
  private fc = new THREE.Color();
  private q2 = new THREE.Quaternion();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    this.bitMesh = new THREE.InstancedMesh(BIT_GEO, BIT_MAT, MAX_BITS);
    this.bitMesh.frustumCulled = false;
    this.bitMesh.count = 0;
    this.bitMesh.setColorAt(0, GAS_BIT);
    this.group.add(this.bitMesh);

    this.flameMesh = new THREE.InstancedMesh(FLAME_GEO, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }), MAX_FLAMES);
    this.flameMesh.frustumCulled = false;
    this.flameMesh.count = 0;
    this.flameMesh.renderOrder = 4;
    this.flameMesh.setColorAt(0, HOT);
    this.group.add(this.flameMesh);

    // skid marks: flat brown quads on the floor, fading out
    const geo = STREAK_GEO.clone();
    this.streakAlpha = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STREAKS), 1);
    geo.setAttribute('aAlpha', this.streakAlpha);
    const mat = new THREE.MeshBasicMaterial({ color: 0x4a2a10, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aAlpha;\nvarying float vAlpha;\nvarying vec2 vSUv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvAlpha = aAlpha;\nvSUv = uv;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vAlpha;\nvarying vec2 vSUv;')
        .replace('vec4 diffuseColor = vec4( diffuse, opacity );',
          'float edge = smoothstep(0.0, 0.3, vSUv.x) * smoothstep(1.0, 0.7, vSUv.x);\nvec4 diffuseColor = vec4( diffuse, opacity * vAlpha * edge );');
    };
    this.streakMesh = new THREE.InstancedMesh(geo, mat, MAX_STREAKS);
    this.streakMesh.frustumCulled = false;
    this.streakMesh.count = 0;
    this.streakMesh.renderOrder = 1;
    this.group.add(this.streakMesh);
  }

  // burning gas: a fireball per cell (n flames each), staggered so the fire visibly spreads from the origin
  fire(x: number, y: number, z: number, size: number, delay = 0, n = 2): void {
    for (let i = 0; i < n; i++) {
      if (this.flames.length >= MAX_FLAMES) this.flames.shift();
      this.flames.push({
        x: x + (Math.random() - 0.5) * size, y: y + Math.random() * 0.4, z: z + (Math.random() - 0.5) * size,
        vy: 1.5 + Math.random() * 3, s: size * (0.55 + Math.random() * 0.5), t: -delay - Math.random() * 0.08, life: 0.45 + Math.random() * 0.3,
      });
    }
  }

  // a sphere dies: it pops into chunks of its own color (plus a few gassy ones) that bounce and shrink away
  gibs(x: number, y: number, z: number, color: number): void {
    const body = new THREE.Color(color), dark = body.clone().multiplyScalar(0.6);
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2, up = Math.random(), sp = 2.5 + Math.random() * 6;
      this.addBit({
        x: x + Math.cos(a) * 0.2, y: y + (up - 0.4) * 0.5, z: z + Math.sin(a) * 0.2,
        vx: Math.cos(a) * sp, vy: 3 + up * 8, vz: Math.sin(a) * sp, t: 0, brown: false,
        color: i % 5 === 4 ? GAS_BIT : i % 3 === 0 ? dark : body, size: 1.6 + Math.random() * 2.2, life: 1.5 + Math.random() * 0.6,
      });
    }
  }

  // brown splash: slipped on a turd
  splat(x: number, y: number, z: number, big: boolean): void {
    const n = big ? 26 : 12;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = (big ? 2 : 1.2) + Math.random() * (big ? 5 : 3);
      this.addBit({ x, y, z, vx: Math.cos(a) * sp, vy: 2.5 + Math.random() * (big ? 5 : 3), vz: Math.sin(a) * sp, t: 0, brown: true });
    }
    // a blotch where it happened
    for (let i = 0; i < (big ? 5 : 2); i++) {
      this.addStreak(x + (Math.random() - 0.5) * 0.7, y, z + (Math.random() - 0.5) * 0.7, Math.random() * 6.28, 0.5 + Math.random() * 0.5, 0.5 + Math.random() * 0.4);
    }
  }

  // call every frame for a sphere that is sliding on a turd: lays a skid mark behind it
  skid(id: number, x: number, floorY: number, z: number): void {
    const last = this.lastStreak.get(id);
    if (!last) { this.lastStreak.set(id, { x, z }); return; }
    const dx = x - last.x, dz = z - last.z, d = Math.hypot(dx, dz);
    if (d < 0.35) return;
    if (d < 3) this.addStreak((x + last.x) / 2, floorY, (z + last.z) / 2, Math.atan2(dx, dz), d * 1.15, 0.42);
    last.x = x; last.z = z;
  }
  endSkid(id: number): void { this.lastStreak.delete(id); }

  private addBit(b: Bit): void {
    if (this.bits.length < MAX_BITS) this.bits.push(b);
    else this.bits[(Math.random() * MAX_BITS) | 0] = b;
  }
  private addStreak(x: number, y: number, z: number, yaw: number, len: number, w: number): void {
    if (this.streaks.length >= MAX_STREAKS) this.streaks.shift();
    this.streaks.push({ x, y: y + 0.02, z, yaw, len, w, t: 0 });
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
      this.addBit({ x, y: y - 0.2, z, vx: Math.cos(a) * sp, vy: 3 + Math.random() * 6, vz: Math.sin(a) * sp, t: 0, brown: false });
    }
  }

  clear(): void {
    for (const w of this.waves) { w.t = 1; w.ring.visible = w.dome.visible = false; }
    this.bits.length = 0;
    this.bitMesh.count = 0;
    this.streaks.length = 0;
    this.streakMesh.count = 0;
    this.flames.length = 0;
    this.flameMesh.count = 0;
    this.lastStreak.clear();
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
      const life = b.life ?? 1.1;
      if (b.t > life) { this.bits.splice(i, 1); continue; }
      b.vy -= 22 * dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      if (b.y < 0.05) { b.y = 0.05; b.vy *= -0.3; b.vx *= 0.6; b.vz *= 0.6; }
      this.p.set(b.x, b.y, b.z);
      this.s.setScalar((b.size ?? 1) * (1.2 * (1 - b.t / life) + 0.2));
      this.m4.compose(this.p, this.q, this.s);
      this.bitMesh.setColorAt(n, b.color ?? (b.brown ? BROWN : GAS_BIT));
      this.bitMesh.setMatrixAt(n++, this.m4);
    }
    if (this.bitMesh.instanceColor) this.bitMesh.instanceColor.needsUpdate = true;
    this.bitMesh.count = n;
    this.bitMesh.instanceMatrix.needsUpdate = true;

    if (this.flames.length || this.flameMesh.count) {
      let m = 0;
      for (let i = this.flames.length - 1; i >= 0; i--) {
        const f = this.flames[i];
        f.t += dt;
        if (f.t > f.life) { this.flames.splice(i, 1); continue; }
        if (f.t < 0) continue;
        const k = f.t / f.life;
        this.p.set(f.x, f.y + f.vy * f.t, f.z);
        this.s.setScalar(f.s * (0.35 + Math.sin(Math.min(1, k * 1.6) * Math.PI * 0.5) * 0.65) * (1 - k * k * 0.6));
        this.m4.compose(this.p, this.q, this.s);
        this.flameMesh.setMatrixAt(m, this.m4);
        this.flameMesh.setColorAt(m, k < 0.35 ? this.fc.copy(HOT).lerp(MID, k / 0.35) : this.fc.copy(MID).lerp(COOL, (k - 0.35) / 0.65).multiplyScalar(1 - (k - 0.35) * 0.9));
        m++;
      }
      this.flameMesh.count = m;
      this.flameMesh.instanceMatrix.needsUpdate = true;
      if (this.flameMesh.instanceColor) this.flameMesh.instanceColor.needsUpdate = true;
    }

    if (this.streaks.length || this.streakMesh.count) {
      while (this.streaks.length && this.streaks[0].t > STREAK_LIFE) this.streaks.shift();
      const al = this.streakAlpha.array as Float32Array;
      for (let i = 0; i < this.streaks.length; i++) {
        const st = this.streaks[i];
        st.t += dt;
        this.p.set(st.x, st.y, st.z);
        this.q2.setFromAxisAngle(this.yAxis, st.yaw);
        this.s.set(st.w, 1, st.len);
        this.m4.compose(this.p, this.q2, this.s);
        this.streakMesh.setMatrixAt(i, this.m4);
        al[i] = 0.85 * Math.min(1, (STREAK_LIFE - st.t) / 3);
      }
      this.streakMesh.count = this.streaks.length;
      this.streakMesh.instanceMatrix.needsUpdate = true;
      this.streakAlpha.needsUpdate = true;
    }
  }
}
