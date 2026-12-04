// World effects, all pooled: mega shockwaves (flash, rings, dome, smoke, debris), death bursts, fire and embers,
// chunky cartoon smoke (launch contrails, landings, smouldering remains, burning players), and decals that stay
// for the whole match (scorch, burns, craters, stains): by the end the arena looks like a war happened in it.
import { A11Y } from './a11y';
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
const STREAK_LIFE = 60; // s skid marks / stains stay a good while
const MAX_BITS = 260;

interface Wave { ring: THREE.Mesh; dome: THREE.Mesh; t: number; }
interface Bit { x: number; y: number; z: number; vx: number; vy: number; vz: number; t: number; brown: boolean; color?: THREE.Color; size?: number; life?: number; }
interface Flame { x: number; y: number; z: number; vy: number; s: number; t: number; life: number; vx?: number; vz?: number; ember?: boolean; }
interface Puff { x: number; y: number; z: number; vx: number; vy: number; vz: number; s: number; t: number; life: number; dark: number; }
interface Decal { x: number; y: number; z: number; rot: number; size: number; color: THREE.Color; }
interface Smoulder { x: number; y: number; z: number; t: number; acc: number; }
interface Track { burnT: number; trailT: number; acc: number; }
const MAX_PUFFS = 320, MAX_DECALS = 220;
const PUFF_GEO = new THREE.IcosahedronGeometry(1, 1);
const SMOKE_LIGHT = new THREE.Color(0x6e6a74), SMOKE_DARK = new THREE.Color(0x2a2630);
export const DECAL = { scorch: new THREE.Color(0x0e0b0c), burn: new THREE.Color(0x24140c), crater: new THREE.Color(0x1a1614), stain: new THREE.Color(0x3a2410), gas: new THREE.Color(0x2e3a10) };
// a ragged dark blotch, alpha only (tinted per decal)
function blotchTexture(): THREE.Texture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d')!;
  const img = g.createImageData(128, 128);
  const r0 = Array.from({ length: 16 }, () => 0.62 + Math.random() * 0.3);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const dx = (x - 64) / 64, dy = (y - 64) / 64, d = Math.hypot(dx, dy);
    const a = (Math.atan2(dy, dx) / (Math.PI * 2) + 1) * 16, k = Math.floor(a) % 16, f = a - Math.floor(a);
    const edge = r0[k] * (1 - f) + r0[(k + 1) % 16] * f;
    let al = 1 - Math.min(1, Math.max(0, (d - edge * 0.55) / (edge * 0.45)));
    al *= 0.75 + 0.25 * Math.random();
    const o = (y * 128 + x) * 4;
    img.data[o] = img.data[o + 1] = img.data[o + 2] = 255; img.data[o + 3] = Math.round(al * 255);
  }
  g.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(cv);
}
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
  private puffs: Puff[] = [];
  private puffMesh: THREE.InstancedMesh;
  private decals: Decal[] = [];
  private decalMesh: THREE.InstancedMesh;
  private decalsDirty = false;
  private flashes: { m: THREE.Mesh; t: number }[] = [];
  private smoulders: Smoulder[] = [];
  private tracks = new Map<number, Track>();
  private pc = new THREE.Color();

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

    // cartoon smoke: lit grey lumps that swell then shrink away
    this.puffMesh = new THREE.InstancedMesh(PUFF_GEO, toon({ color: 0xffffff }), MAX_PUFFS);
    this.puffMesh.frustumCulled = false;
    this.puffMesh.count = 0;
    this.puffMesh.setColorAt(0, SMOKE_LIGHT);
    this.group.add(this.puffMesh);

    // decals: scorch, burns, craters, stains (they stay until the arena changes)
    this.decalMesh = new THREE.InstancedMesh(STREAK_GEO, new THREE.MeshBasicMaterial({
      color: 0xffffff, map: blotchTexture(), transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    }), MAX_DECALS);
    this.decalMesh.frustumCulled = false;
    this.decalMesh.count = 0;
    this.decalMesh.renderOrder = 1;
    this.decalMesh.setColorAt(0, DECAL.scorch);
    this.group.add(this.decalMesh);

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
        vy: 1.8 + Math.random() * 3.5, s: size * (0.7 + Math.random() * 0.6), t: -delay - Math.random() * 0.08, life: 0.5 + Math.random() * 0.35,
      });
      // embers: tiny hot sparks drifting up and away
      if (Math.random() < 0.7) {
        if (this.flames.length >= MAX_FLAMES) this.flames.shift();
        this.flames.push({
          x: x + (Math.random() - 0.5) * size, y: y + 0.3, z: z + (Math.random() - 0.5) * size,
          vy: 3 + Math.random() * 4, vx: (Math.random() - 0.5) * 3, vz: (Math.random() - 0.5) * 3,
          s: 0.06 + Math.random() * 0.05, t: -delay - Math.random() * 0.3, life: 0.9 + Math.random() * 0.9, ember: true,
        });
      }
    }
    if (Math.random() < 0.6) this.smoke(x, y + 0.8, z, 0.5 + size * 0.3, 1, 0.8);
  }

  // a puff of cartoon smoke (dark 0 = pale grey .. 1 = black)
  smoke(x: number, y: number, z: number, size: number, n = 1, dark = 0, spread = 0.6, up = 1.2): void {
    for (let i = 0; i < n; i++) {
      if (this.puffs.length >= MAX_PUFFS) this.puffs.shift();
      const a = Math.random() * Math.PI * 2, sp = Math.random() * spread;
      this.puffs.push({
        x: x + (Math.random() - 0.5) * size * 0.4, y, z: z + (Math.random() - 0.5) * size * 0.4,
        vx: Math.cos(a) * sp, vy: up * (0.6 + Math.random() * 0.6), vz: Math.sin(a) * sp,
        s: size * (0.7 + Math.random() * 0.5), t: 0, life: 0.9 + Math.random() * 0.8, dark,
      });
    }
  }

  // a mark on the floor that stays for the rest of the match
  decal(x: number, y: number, z: number, size: number, color: THREE.Color): void {
    if (this.decals.length >= MAX_DECALS) this.decals.shift();
    this.decals.push({ x, y: y + 0.015 + this.decals.length * 0.00002, z, rot: Math.random() * Math.PI * 2, size: size * (0.85 + Math.random() * 0.3), color });
    this.decalsDirty = true;
  }

  // a ring of dust kicked out along the floor (hard landings, wall hits, blasts)
  dust(x: number, y: number, z: number, strength: number): void {
    const n = Math.min(14, 4 + Math.round(strength * 0.5));
    for (let i = 0; i < n; i++) {
      if (this.puffs.length >= MAX_PUFFS) this.puffs.shift();
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4, sp = 2 + strength * 0.25 + Math.random() * 2;
      this.puffs.push({ x, y: y + 0.15, z, vx: Math.cos(a) * sp, vy: 0.4 + Math.random() * 0.8, vz: Math.sin(a) * sp, s: 0.2 + strength * 0.012 + Math.random() * 0.15, t: 0, life: 0.5 + Math.random() * 0.35, dark: 0.3 });
    }
  }

  // a sphere landed hard: dust, and past a point a crater mark
  landHard(x: number, floorY: number, z: number, impact: number): void {
    if (impact < 9) return;
    this.dust(x, floorY, z, impact);
    if (impact > 15) this.decal(x, floorY, z, 1.2 + Math.min(1.2, (impact - 15) * 0.08), DECAL.crater);
  }

  // sent flying / set on fire: the effects follow that sphere (see track())
  launched(id: number): void { this.trackOf(id).trailT = 1.4; }
  burning(id: number): void { this.trackOf(id).burnT = 1.6; }
  private trackOf(id: number): Track {
    let t = this.tracks.get(id);
    if (!t) { t = { burnT: 0, trailT: 0, acc: 0 }; this.tracks.set(id, t); }
    return t;
  }
  // every frame, for each sphere: lays its contrail while it flies, its flames while it burns
  track(id: number, x: number, y: number, z: number, grounded: boolean, alive: boolean, dt: number): void {
    const t = this.tracks.get(id);
    if (!t) return;
    if (!alive) { t.burnT = t.trailT = 0; return; }
    t.burnT = Math.max(0, t.burnT - dt);
    t.trailT = grounded ? 0 : Math.max(0, t.trailT - dt);
    if (t.burnT <= 0 && t.trailT <= 0) return;
    t.acc += dt;
    while (t.acc > 0.035) {
      t.acc -= 0.035;
      if (t.trailT > 0) this.smoke(x, y, z, 0.32 + t.trailT * 0.12, 1, 0.35, 0.2, 0.2);
      if (t.burnT > 0) { this.fire(x, y - 0.2, z, 0.5, 0, 1); }
    }
  }


  // a sphere dies: it pops into chunks of its own color (plus a few gassy ones) that bounce and shrink away
  gibs(x: number, y: number, z: number, color: number, floorY = y - TUNING.player.radius): void {
    const body = new THREE.Color(color), dark = body.clone().multiplyScalar(0.6);
    this.flash(x, y, z, 1.6);
    this.smoke(x, y, z, 0.6, 5, 0.3, 2.2, 1.5);       // the gas blast
    this.decal(x, floorY, z, 1.7, DECAL.gas);
    this.smoulders.push({ x, y: floorY + 0.15, z, t: 0, acc: 0 }); // what's left keeps smoking a while
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * Math.PI * 2, up = Math.random(), sp = 3 + Math.random() * 8;
      this.addBit({
        x: x + Math.cos(a) * 0.2, y: y + (up - 0.4) * 0.5, z: z + Math.sin(a) * 0.2,
        vx: Math.cos(a) * sp, vy: 4 + up * 10, vz: Math.sin(a) * sp, t: 0, brown: false,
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
    this.decal(x, y - 0.1, z, big ? 1.1 : 0.7, DECAL.stain);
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
    const floorY = y - TUNING.player.radius;
    this.flash(x, y, z, 2.6);
    this.decal(x, floorY, z, 3.2, DECAL.scorch);
    this.dust(x, floorY, z, 16);
    this.smoke(x, y + 0.6, z, 0.55, 4, 0.55, 2.5, 1.6);
    for (let i = 0; i < 28; i++) {
      const a = Math.random() * Math.PI * 2, sp = 5 + Math.random() * 7;
      this.addBit({ x, y: y - 0.2, z, vx: Math.cos(a) * sp, vy: 3 + Math.random() * 6, vz: Math.sin(a) * sp, t: 0, brown: false });
    }
  }

  // a white-hot blink at the centre of a blast
  flash(x: number, y: number, z: number, size: number): void {
    if (A11Y.calm) return; // (the blast still has its ring, dome and debris)
    let f = this.flashes.find((v) => v.t >= 1);
    if (!f) {
      f = { m: new THREE.Mesh(PUFF_GEO, new THREE.MeshBasicMaterial({ color: 0xfff6d8, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })), t: 1 };
      f.m.renderOrder = 5;
      this.group.add(f.m);
      this.flashes.push(f);
    }
    f.t = 0;
    f.m.position.set(x, y, z);
    f.m.userData.size = size;
    f.m.visible = true;
  }

  clear(): void {
    this.puffs.length = 0; this.puffMesh.count = 0;
    this.decals.length = 0; this.decalMesh.count = 0;
    this.smoulders.length = 0; this.tracks.clear();
    for (const f of this.flashes) { f.t = 1; f.m.visible = false; }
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
    for (const f of this.flashes) {
      if (f.t >= 1) continue;
      f.t = Math.min(1, f.t + dt / 0.16);
      f.m.scale.setScalar(f.m.userData.size * (0.4 + f.t * 0.9));
      (f.m.material as THREE.MeshBasicMaterial).opacity = 1 - f.t;
      if (f.t >= 1) f.m.visible = false;
    }
    // smouldering remains: a thin column of dark smoke for a few seconds
    for (let i = this.smoulders.length - 1; i >= 0; i--) {
      const sm = this.smoulders[i];
      sm.t += dt; sm.acc += dt;
      if (sm.t > 4) { this.smoulders.splice(i, 1); continue; }
      if (sm.acc > 0.12) { sm.acc = 0; this.smoke(sm.x, sm.y, sm.z, 0.28 * (1 - sm.t / 5), 1, 0.85, 0.15, 1.1); }
    }
    if (this.puffs.length || this.puffMesh.count) {
      let m = 0;
      for (let i = this.puffs.length - 1; i >= 0; i--) {
        const pf = this.puffs[i];
        pf.t += dt;
        if (pf.t > pf.life) { this.puffs.splice(i, 1); continue; }
        const k = pf.t / pf.life;
        const drag = Math.exp(-dt * 2.5);
        pf.vx *= drag; pf.vz *= drag;
        pf.x += pf.vx * dt; pf.y += pf.vy * dt; pf.z += pf.vz * dt;
        this.p.set(pf.x, pf.y, pf.z);
        this.s.setScalar(pf.s * Math.sin(Math.min(1, k * 2.2) * Math.PI * 0.5) * (1 - k * k));
        this.m4.compose(this.p, this.q, this.s);
        this.puffMesh.setMatrixAt(m, this.m4);
        this.puffMesh.setColorAt(m, this.pc.copy(SMOKE_LIGHT).lerp(SMOKE_DARK, pf.dark));
        m++;
      }
      this.puffMesh.count = m;
      this.puffMesh.instanceMatrix.needsUpdate = true;
      if (this.puffMesh.instanceColor) this.puffMesh.instanceColor.needsUpdate = true;
    }
    if (this.decalsDirty) {
      this.decalsDirty = false;
      for (let i = 0; i < this.decals.length; i++) {
        const d = this.decals[i];
        this.p.set(d.x, d.y, d.z);
        this.q2.setFromAxisAngle(this.yAxis, d.rot);
        this.s.set(d.size, 1, d.size);
        this.m4.compose(this.p, this.q2, this.s);
        this.decalMesh.setMatrixAt(i, this.m4);
        this.decalMesh.setColorAt(i, d.color);
      }
      this.decalMesh.count = this.decals.length;
      this.decalMesh.instanceMatrix.needsUpdate = true;
      if (this.decalMesh.instanceColor) this.decalMesh.instanceColor.needsUpdate = true;
    }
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
        this.p.set(f.x + (f.vx ?? 0) * f.t, f.y + f.vy * f.t, f.z + (f.vz ?? 0) * f.t);
        if (f.ember) this.s.setScalar(f.s * (1 - k));
        else this.s.setScalar(f.s * (0.35 + Math.sin(Math.min(1, k * 1.6) * Math.PI * 0.5) * 0.65) * (1 - k * k * 0.6));
        this.m4.compose(this.p, this.q, this.s);
        this.flameMesh.setMatrixAt(m, this.m4);
        if (f.ember) this.flameMesh.setColorAt(m, this.fc.copy(HOT).lerp(MID, k).multiplyScalar(1.4 - k));
        else this.flameMesh.setColorAt(m, k < 0.35 ? this.fc.copy(HOT).lerp(MID, k / 0.35) : this.fc.copy(MID).lerp(COOL, (k - 0.35) / 0.65).multiplyScalar(1 - (k - 0.35) * 0.9));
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
        al[i] = 0.85 * Math.min(1, (STREAK_LIFE - st.t) / 6);
      }
      this.streakMesh.count = this.streaks.length;
      this.streakMesh.instanceMatrix.needsUpdate = true;
      this.streakAlpha.needsUpdate = true;
    }
  }
}
