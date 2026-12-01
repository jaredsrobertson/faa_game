// Title screen eye candy: a random arena under a blue sky, four random spheres standing in
// a line, idly farting, spinning and jumping. No sim, no damage — just showing off.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import { generateWorld } from '../../shared/src/mapgen';
import { C, H, cellCenter, type World } from '../../shared/src/world';
import { randomFace } from '../../shared/src/face';
import { stepPuffs, type Puff } from '../../shared/src/sim';
import { buildWorldMeshes, disposeGroup, type WorldView } from './worldMesh';
import { PlayerMesh } from './playerMesh';

const R = TUNING.player.radius;
const F = TUNING.fart;
const SKY_TOP = 0x2f7fe0, SKY_LOW = 0xbfe6ff;
const SPACING = 1.75;

type Act = 'idle' | 'fart' | 'spin' | 'jump';
interface Char {
  mesh: PlayerMesh;
  x: number; z: number; y: number; vy: number;
  yaw: number; spin: number;      // spin: radians still to turn
  act: Act; t: number; wait: number;
  farting: boolean; puffAcc: number;
}

function skyDome(): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { top: { value: new THREE.Color(SKY_TOP) }, low: { value: new THREE.Color(SKY_LOW) } },
    vertexShader: 'varying float h; void main() { h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 low; varying float h;\nvoid main() { gl_FragColor = vec4(mix(low, top, smoothstep(0.0, 0.55, h)), 1.0);\n#include <colorspace_fragment>\n}',
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(220, 24, 12), mat);
  m.renderOrder = -10;
  return m;
}

function clouds(): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  const geo = new THREE.SphereGeometry(1, 12, 8);
  for (let i = 0; i < 9; i++) {
    const cloud = new THREE.Group();
    const lumps = 3 + Math.floor(Math.random() * 3);
    for (let k = 0; k < lumps; k++) {
      const s = new THREE.Mesh(geo, mat);
      const r = 3 + Math.random() * 3;
      s.scale.set(r * 1.5, r * 0.75, r);
      s.position.set((k - lumps / 2) * 4 + Math.random() * 2, Math.random() * 1.5, Math.random() * 2);
      cloud.add(s);
    }
    const a = (i / 9) * Math.PI * 2 + Math.random() * 0.4, d = 70 + Math.random() * 50;
    cloud.position.set(Math.cos(a) * d, 26 + Math.random() * 22, Math.sin(a) * d);
    cloud.lookAt(0, cloud.position.y, 0);
    g.add(cloud);
  }
  return g;
}

// an open, hazard-free patch 3 cells wide and 4 deep; the line stands at its back, the camera at its front
function findStage(world: World): { x: number; z: number } {
  const g = world.grid;
  if (g) {
    const mid = g.n / 2;
    let best = -1, bestD = 1e9;
    for (let z = 1; z < g.n - 5; z++) for (let x = 1; x < g.n - 4; x++) {
      let ok = true;
      for (let dz = 0; dz < 4 && ok; dz++) for (let dx = 0; dx < 3; dx++) {
        const i = (z + dz) * g.n + x + dx;
        if (g.type[i] !== C.Floor || g.haz[i] !== H.None) { ok = false; break; }
      }
      const d = Math.hypot(x + 1.5 - mid, z + 2 - mid);
      if (ok && d < bestD) { bestD = d; best = z * g.n + x + 1; }
    }
    if (best >= 0) { const c = cellCenter(g, best); return { x: c.x, z: c.z }; }
  }
  return { x: 0, z: 0 };
}

export class TitleScene {
  active = false;
  readonly puffs: Puff[] = [];
  readonly farting: boolean[] = [false, false, false, false];
  private group = new THREE.Group();
  private view: WorldView | null = null;
  private world: World | null = null;
  private chars: Char[] = [];
  private stage = { x: 0, z: 0 };
  private puffId = 1;

  constructor(private scene: THREE.Scene) {}

  show(): void {
    if (this.active) return;
    this.active = true;
    this.world = generateWorld((Math.random() * 1e9) | 0, 4);
    this.view = buildWorldMeshes(this.world);
    this.group.add(this.view.group, skyDome(), clouds());
    this.scene.add(this.group);
    (this.scene.background as THREE.Color).setHex(SKY_LOW);
    (this.scene.fog as THREE.Fog).color.setHex(SKY_LOW);
    this.stage = findStage(this.world);
    for (let i = 0; i < 4; i++) {
      const mesh = new PlayerMesh(this.scene, randomFace(Math.random));
      this.chars.push({
        mesh, x: this.stage.x + (i - 1.5) * SPACING, z: this.stage.z, y: R, vy: 0,
        yaw: Math.PI + (Math.random() - 0.5) * 0.5, spin: 0,
        act: 'idle', t: 0, wait: 0.8 + i * 0.5 + Math.random(), farting: false, puffAcc: 0,
      });
    }
  }

  hide(): void {
    if (!this.active) return;
    this.active = false;
    for (const c of this.chars) c.mesh.dispose();
    this.chars.length = 0;
    this.puffs.length = 0;
    this.farting.fill(false);
    this.scene.remove(this.group);
    disposeGroup(this.group);
    this.group.clear();
    this.view = null;
    this.world = null;
  }

  // slow drifting camera in front of the line
  placeCamera(cam: THREE.PerspectiveCamera, t: number): void {
    const s = this.stage;
    cam.position.set(s.x + Math.sin(t * 0.21) * 1.1, 1.7 + Math.sin(t * 0.33) * 0.12, s.z + 6.4);
    cam.lookAt(s.x, 0.75, s.z);
  }

  private start(c: Char): void {
    const roll = Math.random();
    c.t = 0;
    if (roll < 0.36) { c.act = 'fart'; }
    else if (roll < 0.62) { c.act = 'spin'; c.spin = Math.PI * 2 * (Math.random() < 0.5 ? 1 : -1); }
    else if (roll < 0.86) { c.act = 'jump'; c.vy = 7.5; }
    else { c.act = 'jump'; c.vy = 9.5; c.farting = true; } // fart-boosted jump
  }

  update(dt: number, t: number, camPos: THREE.Vector3): void {
    if (!this.active || !this.world) return;
    this.view?.update(dt, t);
    for (let i = 0; i < this.chars.length; i++) {
      const c = this.chars[i];
      c.t += dt;
      if (c.act === 'idle') {
        c.wait -= dt;
        if (c.wait <= 0) this.start(c);
      } else if (c.act === 'fart') {
        c.farting = c.t < 0.8;
        if (c.t > 1.0) this.rest(c);
      } else if (c.act === 'spin') {
        const step = Math.sign(c.spin) * Math.min(Math.abs(c.spin), dt * 9);
        c.yaw += step; c.spin -= step;
        if (c.spin === 0) this.rest(c);
      }
      // gravity (jumps)
      if (c.y > R || c.vy > 0) {
        c.vy -= TUNING.player.gravity * (c.farting ? 0.65 : 1) * dt;
        c.y += c.vy * dt;
        if (c.y <= R) { c.y = R; c.mesh.land(Math.min(14, -c.vy)); c.vy = 0; c.farting = false; if (c.act === 'jump') this.rest(c); }
      }
      // puffs out the butt
      if (c.farting) {
        c.puffAcc += dt;
        while (c.puffAcc >= F.puffInterval) {
          c.puffAcc -= F.puffInterval;
          const bx = Math.sin(c.yaw), bz = Math.cos(c.yaw);
          this.puffs.push({
            id: this.puffId++, owner: -1,
            x: c.x + bx * F.buttOffset, y: c.y - 0.1, z: c.z + bz * F.buttOffset,
            vx: bx * F.puffSpeed + (Math.random() - 0.5) * F.puffSpread, vy: Math.random() * F.puffRise, vz: bz * F.puffSpeed + (Math.random() - 0.5) * F.puffSpread,
            age: 0, life: F.puffLife * 1.6, r0: F.puffR0, r1: F.puffR1 * 1.2, contactDmg: 1, mul: 1, amount: 0, hitMask: 0,
          });
          c.mesh.kickButt(0.6);
        }
      } else c.puffAcc = F.puffInterval;
      this.farting[i] = c.farting;
      c.mesh.setVisible(true);
      c.mesh.update(c.x, c.y, c.z, c.yaw, 0, 0, c.y <= R + 1e-3, dt, this.world, camPos, 0);
    }
    stepPuffs(this.puffs, dt, null);
    if (this.puffs.length > 200) this.puffs.splice(0, this.puffs.length - 200);
  }

  private rest(c: Char): void {
    c.act = 'idle';
    c.farting = false;
    c.wait = 1 + Math.random() * 2.8;
  }
}
