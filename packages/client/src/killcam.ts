// Kill cam: a rolling 3 s recording of what was on screen (sphere poses + gas puffs).
// When you die to someone, replay the last moments from beside your killer while you respawn.
import { TUNING } from '../../shared/src/tuning';
import type { Puff } from '../../shared/src/sim';

const KEEP = 3;          // s recorded
const EVERY = 1 / 30;    // record rate
export const REPLAY_FROM = 1.7; // s before the death
const SPEED = 0.85;      // playback rate (slightly slow-mo)

export interface PoseFrame { t: number; p: Float32Array; f: Float32Array; }
const PS = 6; // per player: x y z yaw visible slip
const FS = 6; // per puff: x y z r strength owner

export class KillCam {
  private frames: PoseFrame[] = [];
  private acc = 0;
  private time = 0;
  active = false;
  killer = -1;
  victim = -1;
  private start = 0;
  private end = 0;
  private play = 0;
  private puffPool: Puff[] = [];

  record(dt: number, n: number, pose: (i: number, out: Float32Array, o: number) => void, puffs: Puff[], puffR: (p: Puff) => number, puffS: (p: Puff) => number): void {
    this.time += dt;
    this.acc += dt;
    if (this.acc < EVERY) return;
    this.acc = 0;
    const p = new Float32Array(n * PS);
    for (let i = 0; i < n; i++) pose(i, p, i * PS);
    const m = Math.min(puffs.length, 300);
    const f = new Float32Array(m * FS);
    for (let k = 0; k < m; k++) {
      const pf = puffs[k], o = k * FS;
      f[o] = pf.x; f[o + 1] = pf.y; f[o + 2] = pf.z; f[o + 3] = puffR(pf); f[o + 4] = puffS(pf); f[o + 5] = pf.owner;
    }
    this.frames.push({ t: this.time, p, f });
    while (this.frames.length && this.frames[0].t < this.time - KEEP) this.frames.shift();
  }

  begin(killer: number, victim: number): boolean {
    if (this.frames.length < 10) return false;
    this.killer = killer;
    this.victim = victim;
    this.end = this.time;
    this.start = Math.max(this.frames[0].t, this.time - REPLAY_FROM);
    this.play = this.start;
    this.active = true;
    return true;
  }

  stop(): void { this.active = false; }

  reset(): void { this.frames.length = 0; this.active = false; }

  // advance playback; returns the frame to show (null when finished)
  step(dt: number): PoseFrame | null {
    if (!this.active) return null;
    this.play += dt * SPEED;
    if (this.play >= this.end + 0.25) { this.active = false; return null; }
    const t = Math.min(this.play, this.end);
    let i = this.frames.findIndex((fr) => fr.t >= t);
    if (i < 0) i = this.frames.length - 1;
    return this.frames[i];
  }

  // progress 0..1 (for the HUD)
  get progress(): number { return Math.min(1, (this.play - this.start) / Math.max(0.01, this.end - this.start)); }

  static pose(fr: PoseFrame, i: number): { x: number; y: number; z: number; yaw: number; visible: boolean; slip: number } | null {
    const o = i * PS;
    if (o + PS > fr.p.length) return null;
    return { x: fr.p[o], y: fr.p[o + 1], z: fr.p[o + 2], yaw: fr.p[o + 3], visible: fr.p[o + 4] > 0, slip: fr.p[o + 5] };
  }

  // the frame's puffs as Puff objects (pooled) the gas renderer understands
  puffs(fr: PoseFrame): Puff[] {
    const m = fr.f.length / FS;
    while (this.puffPool.length < m) {
      this.puffPool.push({
        id: 0, owner: -1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1,
        r0: TUNING.fart.puffR0, r1: TUNING.fart.puffR1, contactDmg: 1, mul: 1, hitMask: 0, amount: 0,
      } as Puff);
    }
    const out = this.puffPool.slice(0, m);
    for (let k = 0; k < m; k++) {
      const o = k * FS, pf = out[k];
      pf.x = fr.f[o]; pf.y = fr.f[o + 1]; pf.z = fr.f[o + 2];
      pf.r0 = pf.r1 = fr.f[o + 3];
      pf.life = 1; pf.age = 1 - fr.f[o + 4];
      pf.owner = fr.f[o + 5];
    }
    return out;
  }
}
