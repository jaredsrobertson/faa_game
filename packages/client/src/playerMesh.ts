import { A11Y } from './a11y';
import * as THREE from 'three';
import { SHADOWS, toon, celPatch } from './toon';
import { TUNING } from '../../shared/src/tuning';
import type { World } from '../../shared/src/world';
import { groundHeightAt } from '../../shared/src/physics';
import { faceColor, type Face } from '../../shared/src/face';
import { faceTexture, facePatchGeometry } from './faceTexture';

const R = TUNING.player.radius;
const UP = new THREE.Vector3(0, 1, 0);
const CHEEK_REST_Z = 0.32; // tucked into the body; only the curve pokes out
const CHEEK_R = 0.19;
const HURT_TIME = 0.35;

// shared across all players (never disposed per player)
const BODY_GEO = new THREE.SphereGeometry(R, 40, 28); // smooth shading shows facets: more segments than before
const CHEEK_GEO = new THREE.SphereGeometry(CHEEK_R, 24, 16);
const FACE_GEO = facePatchGeometry(R * 1.006);
const SHADOW_GEO = new THREE.CircleGeometry(R, 20);
const BAR_GEO = new THREE.PlaneGeometry(0.9, 0.13);
const BAR_RIM_GEO = new THREE.PlaneGeometry(0.98, 0.21);
// no fog: far-away bars must not fade into the sky
const BAR_BG = new THREE.MeshBasicMaterial({ color: 0x3a1414, fog: false });
const BAR_RIM = new THREE.MeshBasicMaterial({ color: 0x05070a, fog: false });

// Lambert + fresnel rim so spheres pop off any background; uRim is the rim light color
function rimMaterial(rim: { value: THREE.Color }): THREE.MeshToonMaterial {
  const m = toon({}, true);
  m.onBeforeCompile = (sh) => {
    celPatch(sh);
    sh.uniforms.uRim = rim;
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uRim;')
      .replace('#include <opaque_fragment>',
        'float rimK = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 2.2);\noutgoingLight += uRim * rimK;\n#include <opaque_fragment>');
  };
  return m;
}

interface Spring { s: number; v: number; }
const spring = (): Spring => ({ s: 0, v: 0 });

function stepSpring(sp: Spring, k: number, c: number, dt: number, lo: number, hi: number): void {
  sp.v += (-k * sp.s - c * sp.v) * dt;
  sp.s += sp.v * dt;
  if (sp.s > hi) { sp.s = hi; sp.v = Math.min(sp.v, 0); }
  if (sp.s < lo) { sp.s = lo; sp.v = Math.max(sp.v, 0); }
}

function nameSprite(name: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.font = 'bold 34px ui-monospace, Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.strokeText(name, 128, 32);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(name, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, fog: false }));
  s.scale.set(1.3, 0.325, 1);
  return s;
}

const LOW_HP = 0.35; // at or under this the HP bar flashes
const LIFT = 0.04; // drawn a hair above where physics has it, so the ink outline doesn't sink into the floor

// Sphere + 2D face (front) + jiggly 3D butt (back), bounce, squash, blob shadow.
// Hierarchy: group(pos) > bob > squash(world-axis scale) > [body(roll), pivot(yaw: face + butt)]
export class PlayerMesh {
  group = new THREE.Group();
  private bob = new THREE.Group();
  private squash = new THREE.Group();
  private body: THREE.Mesh;
  private rim = { value: new THREE.Color(0.32, 0.32, 0.32) };
  private bodyMat = rimMaterial(this.rim);
  private cheekMat = rimMaterial(this.rim);
  private blink = false;
  private time = 0;
  private pivot = new THREE.Group();
  private flipT = -1; // s into a slip backflip; -1 = not flipping
  private faceGroup = new THREE.Group();
  private faceMat = toon({ transparent: true, depthWrite: false }, true);
  private faceTex: THREE.Texture | null = null;
  private hurtTex: THREE.Texture | null = null;
  private face: Face | null = null;
  private showingHurt = false;
  private cheeks: THREE.Mesh[] = [];
  private cheekSprings: Spring[] = [spring(), spring()];
  private sq = { x: spring(), y: spring(), z: spring() };
  private nextKick = 0;
  private shadow: THREE.Mesh;
  private hpBar?: { holder: THREE.Group; fg: THREE.Mesh; rim: THREE.Mesh };
  private label?: THREE.Sprite;
  private bobPhase = Math.random() * 6;
  private hopUp = false;
  private flashT = 0;
  private flashColor = new THREE.Color();
  private low = false; // HP bar alarm: nearly dead = one mega from flying off the map
  private hurtT = 0;
  private color = -1;
  private butt = 1;
  private tmpAxis = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();

  constructor(private scene: THREE.Scene, face: Face, name?: string, withShadow = true) {
    this.body = new THREE.Mesh(BODY_GEO, this.bodyMat);
    this.body.castShadow = true;
    this.squash.add(this.body);
    this.pivot.add(this.faceGroup);
    this.faceGroup.add(new THREE.Mesh(FACE_GEO, this.faceMat));
    for (const sx of [-1, 1]) {
      const cheek = new THREE.Mesh(CHEEK_GEO, this.cheekMat);
      cheek.castShadow = true;
      cheek.userData.sx = sx;
      this.cheeks.push(cheek);
      this.pivot.add(cheek);
    }
    this.pivot.rotation.order = 'YXZ'; // yaw, then lean in the facing frame
    this.squash.add(this.pivot);
    this.bob.add(this.squash);
    this.group.add(this.bob);
    this.setFace(face);

    this.shadow = new THREE.Mesh(
      SHADOW_GEO,
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.visible = false;

    if (name !== undefined) {
      const holder = new THREE.Group();
      holder.position.y = 1.0;
      const rim = new THREE.Mesh(BAR_RIM_GEO, BAR_RIM.clone());
      const bg = new THREE.Mesh(BAR_GEO, BAR_BG);
      bg.position.z = 0.004;
      const fg = new THREE.Mesh(BAR_GEO, new THREE.MeshBasicMaterial({ color: 0x6fdc5a, fog: false }));
      fg.position.z = 0.008;
      holder.add(rim, bg, fg);
      this.hpBar = { holder, fg, rim };
      this.label = nameSprite(name);
      this.label.position.y = 1.25;
      this.group.add(holder, this.label);
    }

    scene.add(this.group);
    if (withShadow) scene.add(this.shadow);
  }

  setColor(hex: number): void {
    if (hex === this.color) return;
    this.color = hex;
    this.bodyMat.color.setHex(hex);
    this.cheekMat.color.setHex(hex).multiplyScalar(0.85);
    if (this.face) this.redrawFace(); // eyelids are skin colored
  }

  private redrawFace(): void {
    const f = this.face!;
    this.faceTex?.dispose();
    this.hurtTex?.dispose();
    this.faceTex = faceTexture(f, this.color);
    this.hurtTex = faceTexture(f, this.color, true);
    this.faceMat.map = this.showingHurt ? this.hurtTex : this.faceTex;
    this.faceMat.needsUpdate = true;
  }

  // face texture + butt size from a Face
  setFace(f: Face): void {
    this.face = f;
    this.color = -1;
    this.setColor(faceColor(f));

    // ---- butt ----
    this.butt = f.butt;
    for (const c of this.cheeks) {
      c.scale.setScalar(f.butt);
      c.position.set(0.085 * f.butt * c.userData.sx, -0.17, CHEEK_REST_Z);
    }
  }

  kickButt(amount: number): void {
    if (amount >= 1) {
      for (const sp of this.cheekSprings) sp.v += amount * 12;
    } else {
      this.cheekSprings[this.nextKick].v += amount * 12;
      this.nextKick = 1 - this.nextKick;
    }
  }

  land(impact: number): void {
    this.sq.y.v += Math.max(0, impact - 2.5) * 0.7;
    this.kickButt(Math.min(1.5, impact / 10));
  }

  bump(axis: 'x' | 'z', strength: number): void {
    this.sq[axis].v += Math.max(0, strength - 3) * 0.45;
  }

  // hit flash: fart green for gas, red for everything else
  flash(gas = false): void { this.flashT = A11Y.calm ? 0.05 : 0.14; this.flashColor.setHex(gas ? 0x7dff3a : 0xff4a3a); this.hurtT = HURT_TIME; }

  // spawn protection: flicker
  setStatus(protectedNow: boolean): void {
    this.blink = protectedNow;
  }

  // a mega would hit them right now: their health bar gets an orange bracket
  private inRange = false;
  setInRange(on: boolean): void { this.inRange = on; }

  setHp(h01: number): void {
    if (!this.hpBar) return;
    const w = Math.max(0.001, h01);
    this.hpBar.fg.scale.x = w;
    this.hpBar.fg.position.x = -0.45 * (1 - w);
    this.low = h01 <= LOW_HP;
    const blinkOn = this.low && Math.floor(this.time * 7) % 2 === 0;
    (this.hpBar.fg.material as THREE.MeshBasicMaterial).color.setHex(
      blinkOn ? 0xffffff : h01 > 0.5 ? 0x6fdc5a : h01 > LOW_HP ? 0xe8c547 : 0xff2a1a,
    );
    (this.hpBar.rim.material as THREE.MeshBasicMaterial).color.setHex(this.inRange ? 0xff7a2e : this.low ? (blinkOn ? 0xff2a1a : 0x7a0c06) : 0x05070a);
    this.hpBar.rim.scale.set(this.inRange ? 1.12 : 1, this.inRange ? 1.9 : 1, 1);
  }

  update(
    x: number, y: number, z: number, yaw: number,
    vx: number, vz: number, grounded: boolean,
    dt: number, world: World | null, camPos?: THREE.Vector3, slip = 0,
  ): void {
    this.group.position.set(x, y + LIFT, z);
    this.pivot.rotation.y = yaw;
    this.time += dt;
    this.bob.visible = !this.blink || Math.floor(this.time * 14) % 2 === 0;
    // turd slip: feet out, full backflip, land on your feet (TUNING.turd.fallTime)
    if (slip && this.flipT < 0) this.flipT = 0;
    if (this.flipT >= 0) {
      this.flipT += dt;
      const k = Math.min(1, this.flipT / (TUNING.turd.fallTime * 0.85));
      const e = k * k * (3 - 2 * k);
      this.pivot.rotation.x = e * Math.PI * 2; // + = face tips up and over the back
      this.hurtT = Math.max(this.hurtT, 0.15);
      if (k >= 1 && !slip) { this.flipT = -1; this.pivot.rotation.x = 0; this.sq.y.v += 3; }
    }
    const speed = Math.hypot(vx, vz);

    // bounce: idle breathing hop + speed-scaled hop, grounded only
    this.bobPhase += dt * Math.PI * 2 * (1.4 + speed * 0.22);
    const amp = grounded ? 0.075 + Math.min(speed, 12) * 0.024 : 0;
    const hop = Math.abs(Math.sin(this.bobPhase));
    this.bob.position.y += (hop * amp - this.bob.position.y) * Math.min(1, dt * 22);
    if (grounded && hop < 0.2 && this.hopUp) { this.sq.y.v += 0.25 + amp * 7; this.hopUp = false; } // squish on every touchdown, idle too
    if (hop > 0.6) this.hopUp = true;

    if (speed > 0.05) {
      this.tmpAxis.set(vx / speed, 0, vz / speed).cross(UP).normalize();
      this.tmpQ.setFromAxisAngle(this.tmpAxis, (speed * dt) / R);
      this.body.quaternion.premultiply(this.tmpQ);
    }

    stepSpring(this.sq.x, 170, 10, dt, -0.3, 0.42);
    stepSpring(this.sq.y, 170, 10, dt, -0.32, 0.5);
    stepSpring(this.sq.z, 170, 10, dt, -0.3, 0.42);
    const sx = this.sq.x.s, sy = this.sq.y.s, sz = this.sq.z.s;
    this.squash.scale.set(1 - sx + 0.5 * (sy + sz), 1 - sy + 0.5 * (sx + sz), 1 - sz + 0.5 * (sx + sy));
    this.squash.position.y = -sy * R;

    for (let i = 0; i < 2; i++) {
      const sp = this.cheekSprings[i];
      stepSpring(sp, 140, 9, dt, -0.6, 1);
      const c = this.cheeks[i];
      const k = 1 + sp.s * 0.35;
      c.scale.set(k * this.butt, (1 / Math.sqrt(k)) * this.butt, k * this.butt);
      c.position.z = CHEEK_REST_Z + sp.s * 0.05;
    }

    // hit: flash + X_X face
    this.flashT = Math.max(0, this.flashT - dt);
    this.bodyMat.emissive.copy(this.flashColor).multiplyScalar(this.flashT > 0 ? (this.flashT / 0.14) * 0.75 : 0);
    this.hurtT = Math.max(0, this.hurtT - dt);
    const hurt = this.hurtT > 0;
    if (hurt !== this.showingHurt && this.faceTex) {
      this.showingHurt = hurt;
      this.faceMat.map = hurt ? this.hurtTex : this.faceTex;
      this.faceMat.needsUpdate = true;
    }
    this.faceGroup.rotation.z = hurt ? Math.sin(this.hurtT * 50) * 0.06 : 0;

    if (this.hpBar && camPos) {
      // far away the bar (and a little, the name) grows so it keeps a readable size on screen
      const d = Math.hypot(camPos.x - x, camPos.y - y, camPos.z - z);
      const k = Math.min(4.5, Math.max(1, d / 9)), kn = Math.min(2.6, Math.max(1, d / 16));
      this.hpBar.holder.scale.setScalar(k * (this.low ? 1.25 : 1));
      this.hpBar.holder.position.y = 1.0 + (k - 1) * 0.14;
      this.hpBar.holder.lookAt(camPos);
      if (this.label) {
        this.label.scale.set(1.3 * kn, 0.325 * kn, 1);
        this.label.position.y = this.hpBar.holder.position.y + 0.12 * k + 0.17 * kn;
      }
    }

    if (!world) return;
    const g = groundHeightAt(world, x, z, y);
    if (Number.isFinite(g) && this.group.visible) {
      this.shadow.visible = !SHADOWS.on;
      this.shadow.position.set(x, g + 0.02, z);
      const h = Math.max(0, y - R - g);
      const k = Math.max(0.3, 1 - h / 6);
      this.shadow.scale.setScalar(k);
      (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.3 * k;
    } else {
      this.shadow.visible = false;
    }
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
    if (!v) this.shadow.visible = false;
  }

  dispose(): void {
    this.scene.remove(this.group, this.shadow);
    this.bodyMat.dispose();
    this.cheekMat.dispose();
    this.faceMat.dispose();
    (this.shadow.material as THREE.Material).dispose();
    if (this.hpBar) { (this.hpBar.fg.material as THREE.Material).dispose(); (this.hpBar.rim.material as THREE.Material).dispose(); }
    if (this.label) {
      const lm = this.label.material as THREE.SpriteMaterial;
      lm.map?.dispose();
      lm.dispose();
    }
    this.faceTex?.dispose();
    this.hurtTex?.dispose();
  }
}
