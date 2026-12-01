// Kill cam highlight reel.
// During a match: a rolling 3 s recording of what was on screen (sphere poses + gas puffs).
// Every credited kill becomes a clip (2 s before, 0.7 s after). The best ones are kept and
// play on a loop behind the results scoreboard.
import { TUNING } from '../../shared/src/tuning';
import type { Puff } from '../../shared/src/sim';

const KEEP = 3;          // s recorded
const EVERY = 1 / 30;    // record rate
const PRE = 2.0;         // s of a clip before the kill
const POST = 0.7;        // s after
const MAX_CLIPS = 6;
const SPEED = 0.8;       // playback rate (slight slow-mo)
const GAP = 0.4;         // s between clips

export interface PoseFrame { t: number; p: Float32Array; f: Float32Array; }
const PS = 6; // per player: x y z yaw visible slip
const FS = 6; // per puff: x y z r strength owner

export interface Clip {
  frames: PoseFrame[];
  killer: number;
  victim: number;
  caption: string;
  score: number;
  t: number; // match time of the kill
}

export class KillCam {
  private frames: PoseFrame[] = [];
  private acc = 0;
  private time = 0;
  private pending: { killer: number; victim: number; caption: string; score: number; t: number }[] = [];
  private clips: Clip[] = [];
  private reel: Clip[] = [];
  private idx = 0;
  private play = 0;
  private wait = 0;
  private puffPool: Puff[] = [];
  playing = false;

  // current clip (while the reel plays)
  get clip(): Clip | null { return this.playing && this.wait <= 0 ? this.reel[this.idx] ?? null : null; }
  get count(): number { return this.clips.length + this.pending.length; }

  record(dt: number, n: number, pose: (i: number, out: Float32Array, o: number) => void, puffs: Puff[], puffR: (p: Puff) => number, puffS: (p: Puff) => number): void {
    this.time += dt;
    this.acc += dt;
    if (this.acc >= EVERY) {
      this.acc = 0;
      const p = new Float32Array(n * PS);
      for (let i = 0; i < n; i++) pose(i, p, i * PS);
      const m = Math.min(puffs.length, 200);
      const f = new Float32Array(m * FS);
      for (let k = 0; k < m; k++) {
        const pf = puffs[k], o = k * FS;
        f[o] = pf.x; f[o + 1] = pf.y; f[o + 2] = pf.z; f[o + 3] = puffR(pf); f[o + 4] = puffS(pf); f[o + 5] = pf.owner;
      }
      this.frames.push({ t: this.time, p, f });
      while (this.frames.length && this.frames[0].t < this.time - KEEP) this.frames.shift();
    }
    // finish clips once their after-the-kill part is recorded
    for (let k = this.pending.length - 1; k >= 0; k--) {
      const c = this.pending[k];
      if (this.time < c.t + POST) continue;
      this.pending.splice(k, 1);
      const frames = this.frames.filter((fr) => fr.t >= c.t - PRE);
      if (frames.length < 15) continue;
      this.clips.push({ ...c, frames });
      // keep the best few (ties: the later one)
      this.clips.sort((a, b) => b.score - a.score || b.t - a.t);
      this.clips.length = Math.min(this.clips.length, MAX_CLIPS);
    }
  }

  // a credited kill happened just now
  kill(killer: number, victim: number, caption: string, score: number): void {
    this.pending.push({ killer, victim, caption, score, t: this.time });
  }

  // results screen: play the kept clips in match order, looping
  startReel(): boolean {
    if (!this.clips.length) return false;
    this.reel = [...this.clips].sort((a, b) => a.t - b.t);
    this.idx = 0;
    this.play = this.reel[0].frames[0].t;
    this.wait = 0;
    this.playing = true;
    return true;
  }

  reset(): void {
    this.frames.length = 0;
    this.pending.length = 0;
    this.clips.length = 0;
    this.reel.length = 0;
    this.playing = false;
    this.time = 0;
  }

  // advance the reel; returns the frame to show (null between clips / when not playing)
  step(dt: number): PoseFrame | null {
    if (!this.playing || !this.reel.length) return null;
    if (this.wait > 0) { this.wait -= dt; if (this.wait > 0) return null; }
    const c = this.reel[this.idx];
    this.play += dt * SPEED;
    const end = c.frames[c.frames.length - 1].t;
    if (this.play > end) {
      this.idx = (this.idx + 1) % this.reel.length;
      this.play = this.reel[this.idx].frames[0].t;
      this.wait = GAP;
      return null;
    }
    let i = c.frames.findIndex((fr) => fr.t >= this.play);
    if (i < 0) i = c.frames.length - 1;
    return c.frames[i];
  }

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
      });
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
