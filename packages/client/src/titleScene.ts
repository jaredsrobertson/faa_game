// Title screen eye candy: a random arena under a blue sky, four random spheres standing in
// a line, idly farting, spinning and jumping. No sim, no damage — just showing off.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import { generateWorld } from '../../shared/src/mapgen';
import { C, H, cellCenter, type World } from '../../shared/src/world';
import { randomFace, BODY_COLORS, EYE_CHOICES, MOUTH_CHOICES, type Face } from '../../shared/src/face';
import { stepPuffs, type Puff } from '../../shared/src/sim';
import { Logo3D } from './logo3d';
import { TitleClouds } from './titleClouds';
import { buildWorldMeshes, disposeGroup, type WorldView } from './worldMesh';
import { PlayerMesh } from './playerMesh';

const R = TUNING.player.radius;
const F = TUNING.fart;
const SPACING = 1.75;
const CAM_BACK = 6.4;   // m from the line-up to the camera
const VIEW_HALF = 6;    // m: half-width of the corridor kept clear of obstacles

type Act = 'idle' | 'fart' | 'spin' | 'jump' | 'moon';
const FART_STOP_AT = 120;  // s on the title screen: after this the line-up stops farting
const FART_FADE = 30;     // s of tapering before that
const FACING = Math.PI;   // yaw that faces the camera
interface Char {
  mesh: PlayerMesh;
  x: number; z: number; y: number; vy: number;
  yaw: number; spin: number;      // spin: radians still to turn
  moonFart: boolean;              // will this moon come with a fart
  act: Act; t: number; wait: number;
  farting: boolean; puffAcc: number;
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
  private logo = new Logo3D();
  private clouds = new TitleClouds();
  private heads = new THREE.Vector3();
  active = false;
  readonly puffs: Puff[] = [];
  readonly farting: boolean[] = [false, false, false, false];
  private group = new THREE.Group();
  private view: WorldView | null = null;
  private world: World | null = null;
  private chars: Char[] = [];
  private stage = { x: 0, z: 0 };
  private puffId = 1;
  private shownT = 0;

  // look: sets fog colour + key light for a new arena (the stage owns those)
  constructor(private scene: THREE.Scene, private look: (fog: number, keyDir: THREE.Vector3) => void) {}

  show(): void {
    if (this.active) return;
    this.active = true;
    this.world = generateWorld((Math.random() * 1e9) | 0, false, false, 'flat'); // no hazards: nothing to explain on the title screen
    this.stage = findStage(this.world);
    // nothing may stand between the camera and the line-up: this arena is only scenery, so anything
    // inside the view corridor (line-up to behind the camera, plus the camera's sideways drift) is cleared away
    const s = this.stage;
    this.world.boxes = this.world.boxes.filter((b) => b.kind === 'floor'
      || b.max.x < s.x - VIEW_HALF || b.min.x > s.x + VIEW_HALF || b.max.z < s.z - 1.5 || b.min.z > s.z + CAM_BACK + 1.5);
    this.view = buildWorldMeshes(this.world);
    this.group.add(this.view.group);
    this.scene.add(this.group, this.logo.mesh, this.clouds.group);
    this.look(this.view.sky, this.view.keyDir);
    this.shownT = 0;
    // four clearly different characters: no shared color, eyes or mouth
    const shuffled = (a: number[]) => [...a].sort(() => Math.random() - 0.5);
    const colors = shuffled(BODY_COLORS.map((_, k) => k)), eyes = shuffled(EYE_CHOICES), mouths = shuffled(MOUTH_CHOICES);
    const butts = [0.85, 0.95, 1.08, 1.2].sort(() => Math.random() - 0.5);
    for (let i = 0; i < 4; i++) {
      const face: Face = { ...randomFace(Math.random), color: colors[i], eyes: eyes[i], mouth: mouths[i % mouths.length], butt: butts[i] };
      const mesh = new PlayerMesh(this.scene, face);
      this.chars.push({
        mesh, x: this.stage.x + (i - 1.5) * SPACING, z: this.stage.z, y: R, vy: 0,
        yaw: FACING + (Math.random() - 0.5) * 0.5, spin: 0, moonFart: false,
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
    this.scene.remove(this.logo.mesh, this.clouds.group);
    this.group.clear();
    this.view = null;
    this.world = null;
  }

  // the farts taper off after a while on the title screen: start that clock over (PLAY pressed)
  restartFarts(): void { this.shownT = 0; }

  // the big logo belongs to the title menu; sub-screens have their own headings
  set showLogo(v: boolean) { this.logo.mesh.visible = v; }

  // the line-up's centre at its feet (for laying out the logo and menu around it)
  get anchor(): { x: number; z: number } { return this.stage; }

  // slow drifting camera in front of the line
  placeCamera(cam: THREE.PerspectiveCamera, t: number): void {
    const s = this.stage;
    cam.position.set(s.x + Math.sin(t * 0.21) * 1.1, 1.7 + Math.sin(t * 0.33) * 0.12, s.z + CAM_BACK);
    cam.lookAt(s.x, 0.75, s.z);
    this.logo.place(cam, this.heads.set(s.x, 1.05, s.z), t);
    this.clouds.place(cam, t);
  }

  // farts: ~30% as often as the original title screen, fading out after a while
  private fartChance(base: number): number {
    const k = Math.max(0, Math.min(1, (FART_STOP_AT - this.shownT) / FART_FADE));
    return base * k;
  }

  private start(c: Char): void {
    c.t = 0;
    const roll = Math.random();
    if (roll < this.fartChance(0.06)) { c.act = 'fart'; return; }
    if (roll < 0.3) { c.act = 'spin'; c.spin = Math.PI * 2 * (Math.random() < 0.5 ? 1 : -1); }
    else if (roll < 0.62) {
      c.act = 'jump';
      c.vy = 7.5;
      if (Math.random() < this.fartChance(0.09)) { c.vy = 9.5; c.farting = true; } // fart-boosted jump
    } else {
      // turn around and show off the butt (sometimes with a fart aimed at the camera)
      c.act = 'moon';
      c.spin = wrapAngle(FACING + Math.PI - c.yaw);
      c.moonFart = Math.random() < this.fartChance(0.18);
    }
  }

  update(dt: number, t: number, camPos: THREE.Vector3): void {
    if (!this.active || !this.world) return;
    this.shownT += dt;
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
      } else if (c.act === 'moon') {
        // turn away, hold (maybe fart at the camera), wiggle, turn back
        const step = Math.sign(c.spin) * Math.min(Math.abs(c.spin), dt * 10);
        c.yaw += step; c.spin -= step;
        c.farting = c.moonFart && c.t > 0.6 && c.t < 1.5;
        if (c.t > 1.6 && c.t - dt <= 1.6) c.mesh.kickButt(1.2);
        if (c.t > 2.2 && c.t - dt <= 2.2) c.spin = wrapAngle(FACING - c.yaw);
        if (c.t > 2.2 && c.spin === 0) this.rest(c);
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
    c.moonFart = false;
    c.wait = 1 + Math.random() * 2.8;
  }
}

function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
}
