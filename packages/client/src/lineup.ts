// The lobby line-up: every player as their live character, standing in their card. They bob, look around,
// and fart when their player does (hold left click in the lobby): real puffs, drifting across the row.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import type { Face } from '../../shared/src/face';
import { stepPuffs, type Puff } from '../../shared/src/sim';
import { GasMesh } from './gasMesh';
import { drawScene } from './miniStage';
import { PlayerMesh } from './playerMesh';

const F = TUNING.fart;
const FILL = 0.76;        // of its card a sphere fills
const FRONT = Math.PI;    // yaw that faces the viewer
const NOBODY: never[] = [];

interface Char { mesh: PlayerMesh; key: string; yaw: number; side: number; puffAcc: number; sway: number; hopT: number; seen: boolean; }
export interface LineupPlayer { id: number; face: Face; farting: boolean; }

export class Lineup {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(0, 1, 0, -1, 0.1, 200);
  private gas = new GasMesh(this.scene);
  private puffs: Puff[] = [];
  private chars = new Map<number, Char>();
  private puffId = 1;

  constructor() {
    this.scene.add(new THREE.HemisphereLight(0xa89ed0, 0x3a2a34, 1.15));
    const sun = new THREE.DirectionalLight(0xe0d8ff, 1.9);
    sun.position.set(2, 4, 3);
    this.scene.add(sun);
    this.cam.position.set(0, 0, 60);
  }

  // canvas: laid over the cards. cards: one element per player, carrying data-id. Call every frame the lobby is up.
  frame(canvas: HTMLCanvasElement, cards: Iterable<HTMLElement>, players: LineupPlayer[], dt: number, t: number): void {
    const box = canvas.getBoundingClientRect();
    if (box.width < 2) return;
    for (const c of this.chars.values()) c.seen = false;
    let mPerPx = 0;
    for (const el of cards) {
      const id = Number(el.dataset.id);
      const p = players.find((q) => q.id === id);
      if (!p) continue;
      const r = el.getBoundingClientRect();
      if (!mPerPx) mPerPx = 1 / (r.width * FILL); // a sphere is 1 m across
      const key = JSON.stringify(p.face);
      let c = this.chars.get(id);
      if (!c || c.key !== key) {
        c?.mesh.dispose();
        c = { mesh: new PlayerMesh(this.scene, p.face, undefined, false), key, yaw: FRONT, side: this.chars.size % 2 ? -1 : 1, puffAcc: 0, sway: Math.random() * 6, hopT: 2 + Math.random() * 5, seen: true };
        this.chars.set(id, c);
      }
      c.seen = true;
      // the card's centre, in metres from the canvas's top-left corner (y up)
      const x = (r.left + r.width / 2 - box.left) * mPerPx, y = -(r.top + r.height / 2 - box.top) * mPerPx;
      // farting: turn the butt out to one side and let rip; otherwise face front, looking about a little
      const want = p.farting ? FRONT - c.side * 1.15 : FRONT + Math.sin(t * 0.7 + c.sway) * 0.22;
      c.yaw += (want - c.yaw) * Math.min(1, dt * (p.farting ? 12 : 5));
      c.hopT -= dt;
      if (c.hopT <= 0) { c.hopT = 3 + Math.random() * 6; c.mesh.land(5 + Math.random() * 4); } // an idle squish now and then
      if (p.farting) {
        c.puffAcc += dt;
        while (c.puffAcc >= F.puffInterval) {
          c.puffAcc -= F.puffInterval;
          const bx = Math.sin(c.yaw), bz = Math.cos(c.yaw);
          this.puffs.push({
            id: this.puffId++, owner: -1, x: x + bx * F.buttOffset, y: y - 0.1, z: bz * F.buttOffset,
            vx: bx * F.puffSpeed + (Math.random() - 0.5) * F.puffSpread, vy: Math.random() * F.puffRise + 0.4, vz: bz * F.puffSpeed * 0.3,
            age: 0, life: F.puffLife * 1.6, r0: F.puffR0, r1: F.puffR1 * 1.3, contactDmg: 1, mul: 1, amount: 0, hitMask: 0,
          });
          c.mesh.kickButt(0.6);
        }
      } else c.puffAcc = F.puffInterval;
      c.mesh.setVisible(true);
      c.mesh.update(x, y, 0, c.yaw, 0, 0, true, dt, null);
    }
    for (const [id, c] of this.chars) if (!c.seen) { c.mesh.dispose(); this.chars.delete(id); }
    if (!mPerPx) return;
    stepPuffs(this.puffs, dt, null);
    if (this.puffs.length > 160) this.puffs.splice(0, this.puffs.length - 160);
    this.gas.update(this.puffs, NOBODY, -2, t);
    const w = Math.round(canvas.clientWidth), h = Math.round(canvas.clientHeight);
    this.cam.right = box.width * mPerPx; this.cam.bottom = -box.height * mPerPx;
    this.cam.updateProjectionMatrix();
    drawScene(canvas, this.scene, this.cam, w, h);
  }

  // the lobby closed: drop the characters (their GPU resources) until it opens again
  clear(): void {
    for (const c of this.chars.values()) c.mesh.dispose();
    this.chars.clear();
    this.puffs.length = 0;
  }
}
