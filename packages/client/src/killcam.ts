// Highlight reel.
// During a match: a rolling 3 s recording of what was on screen — sphere poses, gas puffs,
// turds, thrown specials, a coarse copy of the settled gas, and gas ignitions.
// Every credited kill becomes a clip (2 s before, 0.9 s after). The best few are kept and play
// behind the results scoreboard: frames blended (smooth at any speed), slow motion around the
// kill, a slowly orbiting smoothed camera, a quick fade between clips.
import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import type { Puff, Turd } from '../../shared/src/sim';
import { packField, type GasField } from '../../shared/src/gasfield';
import type { ShotView } from './game';

const KEEP = 3;          // s recorded
const EVERY = 1 / 30;    // record rate
const PRE = 2.0;         // s of a clip before the kill
const POST = 0.9;        // s after
const MAX_CLIPS = 6;
const GAS_EVERY = 6;     // frames between gas snapshots
const FADE = 0.35;       // s fade out / in between clips
const SLOW = 0.28;       // playback rate at the moment of the kill

export interface PoseFrame {
  t: number;
  p: Float32Array;            // per player: x y z yaw visible slip
  f: Float32Array;            // per puff: x y z r strength owner
  turds: Float32Array;        // x y z kind
  shots: Float32Array;        // x y z kind
  gas: Uint8Array | null;     // packField bytes (every GAS_EVERY frames)
}
const PS = 6, FS = 6;

export interface Ignition { t: number; x: number; y: number; z: number; cells: number[]; }
export interface Death { t: number; x: number; y: number; z: number; id: number; }
export interface Clip {
  frames: PoseFrame[];
  ignitions: Ignition[];
  deaths: Death[];
  killer: number;
  victim: number;
  caption: string;
  score: number;
  t: number; // recording time of the kill
}
export interface ReelView {
  clip: Clip;
  a: PoseFrame; b: PoseFrame; k: number; // blend a -> b
  speed: number;                          // playback rate right now (for animation dt)
  fade: number;                           // 0 clear .. 1 black
  ignitions: Ignition[];                  // to set off this frame
  deaths: Death[];                        // spheres that pop this frame
  gas: Uint8Array | null;                 // settled gas to show
  gasNew: boolean;                        // ...and whether it changed since the last step
}
export interface Pose { x: number; y: number; z: number; yaw: number; visible: boolean; slip: number; }

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

export class KillCam {
  private frames: PoseFrame[] = [];
  private ignitions: Ignition[] = [];
  private deaths: Death[] = [];
  private acc = 0;
  private time = 0;
  private frameNo = 0;
  private pending: { killer: number; victim: number; caption: string; score: number; t: number }[] = [];
  private clips: Clip[] = [];
  private reel: Clip[] = [];
  private idx = 0;
  private play = 0;
  private fadeT = 0;        // > 0: fading in after a cut
  private lastGas: Uint8Array | null | undefined = undefined;
  private puffPool: Puff[] = [];
  private turdPool: Turd[] = [];
  private shotPool: ShotView[] = [];
  private pose: Pose = { x: 0, y: 0, z: 0, yaw: 0, visible: false, slip: 0 };
  // camera
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private want = new THREE.Vector3();
  private look = new THREE.Vector3();
  private orbit = 0;
  private cut = true;
  playing = false;

  record(
    dt: number, n: number, pose: (i: number, out: Float32Array, o: number) => void,
    puffs: Puff[], puffR: (p: Puff) => number, puffS: (p: Puff) => number,
    turds: readonly Turd[], shots: readonly ShotView[], field: GasField | null,
  ): void {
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
      const tn = Math.min(turds.length, 60);
      const td = new Float32Array(tn * 4);
      for (let k = 0; k < tn; k++) { td[k * 4] = turds[k].x; td[k * 4 + 1] = turds[k].y; td[k * 4 + 2] = turds[k].z; td[k * 4 + 3] = turds[k].kind; }
      const sh = new Float32Array(shots.length * 4);
      shots.forEach((s, k) => { sh[k * 4] = s.x; sh[k * 4 + 1] = s.y; sh[k * 4 + 2] = s.z; sh[k * 4 + 3] = s.kind; });
      const gas = field && this.frameNo++ % GAS_EVERY === 0 ? packField(field) : null;
      this.frames.push({ t: this.time, p, f, turds: td, shots: sh, gas });
      while (this.frames.length && this.frames[0].t < this.time - KEEP) this.frames.shift();
      while (this.ignitions.length && this.ignitions[0].t < this.time - KEEP) this.ignitions.shift();
      while (this.deaths.length && this.deaths[0].t < this.time - KEEP) this.deaths.shift();
    }
    this.finish(false);
  }

  // turn kills into clips once their after-the-kill part is recorded (all: the match is over, take what there is)
  private finish(all: boolean): void {
    for (let k = this.pending.length - 1; k >= 0; k--) {
      const c = this.pending[k];
      if (!all && this.time < c.t + POST) continue;
      this.pending.splice(k, 1);
      const frames = this.frames.filter((fr) => fr.t >= c.t - PRE);
      if (frames.length < 10) continue;
      if (!frames[0].gas) { // open the clip with the gas as it was
        const prev = this.frames.filter((fr) => fr.t < frames[0].t && fr.gas).pop();
        if (prev) frames[0] = { ...frames[0], gas: prev.gas };
      }
      const from = c.t - PRE;
      this.clips.push({ ...c, frames, ignitions: this.ignitions.filter((g) => g.t >= from), deaths: this.deaths.filter((d) => d.t >= from) });
      this.clips.sort((a, b) => b.score - a.score || b.t - a.t); // keep the best few (ties: the later one)
      this.clips.length = Math.min(this.clips.length, MAX_CLIPS);
    }
  }

  kill(killer: number, victim: number, caption: string, score: number): void {
    this.pending.push({ killer, victim, caption, score, t: this.time });
  }
  death(id: number, x: number, y: number, z: number): void {
    this.deaths.push({ t: this.time, id, x, y, z });
  }
  ignition(x: number, y: number, z: number, cells: number[]): void {
    this.ignitions.push({ t: this.time, x, y, z, cells });
  }

  // results screen: play the kept clips in match order, looping
  startReel(): boolean {
    this.finish(true); // the match-winning kill has no after-roll yet: include it anyway
    if (!this.clips.length) return false;
    this.reel = [...this.clips].sort((a, b) => a.t - b.t);
    this.idx = 0;
    this.begin();
    this.playing = true;
    return true;
  }
  private begin(): void {
    this.play = this.reel[this.idx].frames[0].t;
    this.fadeT = FADE;
    this.lastGas = undefined;
    this.cut = true;
  }

  reset(): void {
    this.frames.length = 0;
    this.ignitions.length = 0;
    this.deaths.length = 0;
    this.pending.length = 0;
    this.clips.length = 0;
    this.reel.length = 0;
    this.playing = false;
    this.time = 0;
  }

  step(dt: number): ReelView | null {
    if (!this.playing || !this.reel.length) return null;
    let c = this.reel[this.idx];
    if (this.play >= c.frames[c.frames.length - 1].t) { this.idx = (this.idx + 1) % this.reel.length; this.begin(); c = this.reel[this.idx]; }
    const end = c.frames[c.frames.length - 1].t; // of the clip now playing
    // slow motion around the kill: full speed in, crawl through it, back up
    const d = this.play - c.t;
    const near = d < 0 ? Math.min(1, -d / 0.45) : Math.min(1, d / 0.55);
    const speed = SLOW + (1 - SLOW) * near * near;
    const before = this.play;
    this.play = Math.min(end, this.play + dt * speed);
    this.fadeT = Math.max(0, this.fadeT - dt);

    let i = c.frames.findIndex((fr) => fr.t > this.play);
    if (i < 0) i = c.frames.length - 1;
    const a = c.frames[Math.max(0, i - 1)], b = c.frames[i];
    const k = b.t > a.t ? Math.max(0, Math.min(1, (this.play - a.t) / (b.t - a.t))) : 0;

    // gas: the newest snapshot at or before now
    let gas: Uint8Array | null = null;
    for (let j = Math.max(0, i - 1); j >= 0; j--) if (c.frames[j].gas) { gas = c.frames[j].gas; break; }
    const gasNew = gas !== this.lastGas;
    this.lastGas = gas;

    const outT = Math.max(0, 1 - (end - this.play) / FADE);       // fading out toward the cut
    return {
      clip: c, a, b, k, speed,
      fade: Math.max(outT, this.fadeT / FADE),
      ignitions: c.ignitions.filter((g) => g.t > before && g.t <= this.play),
      deaths: c.deaths.filter((g) => g.t > before && g.t <= this.play),
      gas, gasNew,
    };
  }

  // blended pose of player i (shared object: read it before the next call)
  poseOf(v: ReelView, i: number): Pose | null {
    const o = i * PS;
    if (o + PS > v.a.p.length || o + PS > v.b.p.length) return null;
    const A = v.a.p, B = v.b.p, k = v.k, out = this.pose;
    const jump = Math.hypot(B[o] - A[o], B[o + 2] - A[o + 2]) > 4; // respawn teleport: don't sweep across the map
    const kk = jump ? 1 : k;
    out.x = lerp(A[o], B[o], kk); out.y = lerp(A[o + 1], B[o + 1], kk); out.z = lerp(A[o + 2], B[o + 2], kk);
    let dy = B[o + 3] - A[o + 3];
    dy -= Math.PI * 2 * Math.round(dy / (Math.PI * 2));
    out.yaw = A[o + 3] + dy * kk;
    out.visible = (kk < 0.5 ? A[o + 4] : B[o + 4]) > 0;
    out.slip = A[o + 5];
    return out;
  }

  // smoothed, slowly orbiting camera on the killer + victim; the action sits right of center
  // (the scoreboard is on the left)
  camera(cam: THREE.PerspectiveCamera, v: ReelView, dt: number): void {
    const kp = this.poseOf(v, v.clip.killer);
    if (!kp) return;
    const kx = kp.x, ky = kp.y, kz = kp.z;
    const vp = this.poseOf(v, v.clip.victim) ?? kp;
    const mx = (kx + vp.x) / 2, mz = (kz + vp.z) / 2, my = Math.max(0.5, (ky + vp.y) / 2);
    let ux = -mx, uz = -mz; // stand on the arena-center side: never outside the fence
    if (Math.hypot(ux, uz) < 1) { ux = kx - vp.x; uz = kz - vp.z; }
    const base = Math.atan2(ux, uz);
    if (this.cut) this.orbit = -0.45;
    this.orbit += dt * 0.22;
    const ang = base + this.orbit;
    const back = Math.max(5, Math.hypot(kx - vp.x, kz - vp.z) * 0.9 + 3.5);
    this.want.set(mx + Math.sin(ang) * back, Math.max(ky, vp.y) + 2 + back * 0.12, mz + Math.cos(ang) * back);
    const rx = Math.cos(ang), rz = -Math.sin(ang); // camera right
    const shift = back * 0.36;
    this.look.set(mx - rx * shift, my + 0.2, mz - rz * shift);
    if (this.cut) { this.camPos.copy(this.want); this.camLook.copy(this.look); this.cut = false; }
    const s = 1 - Math.exp(-dt * 3.5);
    this.camPos.lerp(this.want, s);
    this.camLook.lerp(this.look, s);
    cam.position.copy(this.camPos);
    cam.lookAt(this.camLook);
  }

  // the frame's puffs / turds / shots as the objects the renderers understand (pooled)
  puffs(v: ReelView): Puff[] {
    const fr = v.a, m = fr.f.length / FS;
    while (this.puffPool.length < m) {
      this.puffPool.push({
        id: this.puffPool.length, owner: -1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1,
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
  turds(v: ReelView): Turd[] {
    const d = v.a.turds, m = d.length / 4;
    while (this.turdPool.length < m) {
      this.turdPool.push({ id: this.turdPool.length, owner: -1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, landed: true, bounced: true, kind: 1, life: 99 });
    }
    const out = this.turdPool.slice(0, m);
    for (let k = 0; k < m; k++) { out[k].x = d[k * 4]; out[k].y = d[k * 4 + 1]; out[k].z = d[k * 4 + 2]; out[k].kind = d[k * 4 + 3]; }
    return out;
  }
  shots(v: ReelView): ShotView[] {
    const A = v.a.shots, B = v.b.shots, m = A.length / 4;
    while (this.shotPool.length < m) this.shotPool.push({ id: 900000 + this.shotPool.length, kind: 1, x: 0, y: 0, z: 0 });
    const out = this.shotPool.slice(0, m);
    for (let k = 0; k < m; k++) {
      const o = k * 4, same = B.length === A.length;
      out[k].x = same ? lerp(A[o], B[o], v.k) : A[o];
      out[k].y = same ? lerp(A[o + 1], B[o + 1], v.k) : A[o + 1];
      out[k].z = same ? lerp(A[o + 2], B[o + 2], v.k) : A[o + 2];
      out[k].kind = A[o + 3];
    }
    return out;
  }
}
