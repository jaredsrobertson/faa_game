// Online match. DOM-free so Node tests can drive it with a real socket.
// - Local player: predicted every tick with the shared sim code, reconciled to
//   each server snapshot by replaying unacknowledged inputs. Errors fade out.
// - Own gas: emitted locally the same tick (zero latency); server copies ignored.
// - Others: rendered INTERP seconds in the past, interpolated between snapshots.
// - Dropped connection: retries with the session token for the grace window.
import { TUNING } from '../../shared/src/tuning';
import { generateWorld } from '../../shared/src/mapgen';
import type { ArenaPick, World } from '../../shared/src/world';
import { decodeSnapshot, type Snapshot } from '../../shared/src/snapshot';
import { createField, deposit, unpackField, unpackFieldDelta, type GasField } from '../../shared/src/gasfield';
import {
  blankPlayer, stepOnePlayer, stepPuffs, stepTurds,
  type Sim, type SimPlayer, type Puff, type Pickup, type PickupKind, type SimEvent, type Turd,
} from '../../shared/src/sim';
import type { PlayerInput } from '../../shared/src/physics';
import { mulberry32 } from '../../shared/src/rng';
import {
  packInput, unpackPlayer, unpackPuff, unpackTurd, fromBase64, type JoinMsg, type RosterEntry, type RoomInfo, type ClientMsg,
} from '../../shared/src/protocol';
import { defaultConfig, unpackMatch, isLivePhase, gravityScale, type MatchView, type MatchConfig, type Results } from '../../shared/src/match';
import { DEFAULT_FACE, type Face } from '../../shared/src/face';
import type { GameSource, RenderPos, ShotView } from './game';

const DT = TUNING.tickDt;
const INTERP = TUNING.net.interp; // s remote players are shown in the past
const FIELD_RATE = 8;     // 1/s how fast the shown gas field eases toward the server's
const SNAP_DIST = 3;      // m: bigger corrections snap instead of fading
const ERR_DECAY = 12;     // 1/s: how fast prediction errors fade
const MAX_QUEUED = 600;   // puffs / events kept while nothing drains them (a hidden tab still receives): oldest go first
const MAX_PENDING = 120;  // inputs (4 s) kept awaiting ack
const RETRY_EVERY = 1;    // s between reconnect attempts

export interface SocketLike {
  binaryType?: string;
  send(data: string): void;
  close(): void;
  readyState: number;
  onopen: ((ev: never) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: never) => void) | null;
  onerror: ((ev: never) => void) | null;
}

export type NetStatus = 'connecting' | 'live' | 'reconnecting' | 'error' | 'closed';
export interface ChatLine { id: number; name: string; text: string; }

interface Snap { time: number; p: number[][]; }

// cosmetic events we already produced locally by predicting
const NO_EXTRA: Record<string, unknown> = {};
const PREDICTED = new Set(['puff', 'jump', 'land', 'bump', 'mega', 'turd', 'slip', 'pad']);
const PREDICTED_TURD_TTL = 1.5; // s a locally predicted turd lives before the server's copy must have arrived

export class NetGame implements GameSource {
  readonly online = true;
  ready = false;
  status: NetStatus = 'connecting';
  statusText = 'connecting…';
  code = '';
  token = '';
  seed = 0;
  world: World = null as unknown as World;
  readonly players: SimPlayer[] = [];
  readonly puffs: Puff[] = [];
  readonly pickups: Pickup[] = [];
  private readonly serverTurds: Turd[] = [];
  private seenTurds = new Set<number>();
  shots: ShotView[] = [];
  private turdQueue: { time: number; turd: Turd }[] = [];
  private consumed = new Set<number>(); // server turds I've (predictively) stepped on
  private turdWire = new Map<number, number[]>(); // the server's turd list as last told, by id
  field: GasField | null = null;        // shown gas (eased toward fieldTarget)
  private fieldTarget = new Float32Array(0);
  gscale = 1;
  readonly faces: Face[] = [];
  readonly dc: boolean[] = [];
  me = -1;
  rosterVersion = 0;
  roomVersion = 0;
  room: RoomInfo = { host: -1, isPublic: true, config: defaultConfig(), ready: [] };
  match: MatchView = { phase: 'warmup', t: 0, round: 0, teamScore: [0, 0], ring: 0, roundWins: [] };
  results: Results | null = null;
  readonly chat: ChatLine[] = [];   // drained by the UI

  rtt = 0;   // s round trip, measured with dedicated pings
  rxBytes = 0; // received so far (debug readout)
  private pingN = 0;
  private pingAt = 0;
  private pingT = 0;
  lastError = 0;

  private sock: SocketLike;
  private sim!: Sim;
  private scratch!: Sim;
  private scratchEv: SimEvent[] = [];
  private pending: { seq: number; inp: PlayerInput; sentAt: number }[] = [];
  private seq = 0;
  private acc = 0;
  private alpha = 0;
  private prevMe = { x: 0, y: 0, z: 0 };
  private err = { x: 0, y: 0, z: 0 };
  private snaps: Snap[] = [];
  private clock = 0;
  private latestServerTime = 0;
  private puffQueue: { time: number; puff: Puff }[] = [];
  private netEvents: SimEvent[] = [];
  private left = false;
  private retryT = 0;
  private lostAt = 0;

  constructor(
    private connect: () => SocketLike,
    private req: JoinMsg,
    private now: () => number = () => performance.now(),
  ) {
    this.sock = this.open(req);
  }

  get config(): MatchConfig { return this.room.config; }

  // server turds + my predicted ones (until the server's copy shows up)
  get turds(): Turd[] {
    if (!this.sim) return this.serverTurds;
    const shown = this.consumed.size ? this.serverTurds.filter((t) => !this.consumed.has(t.id)) : this.serverTurds;
    return this.sim.turds.length ? shown.concat(this.sim.turds) : shown;
  }

  private open(hello: JoinMsg): SocketLike {
    const sock = this.connect();
    const send = () => sock.send(JSON.stringify(hello));
    if (sock.readyState === 1) send();
    else sock.onopen = send;
    sock.binaryType = 'arraybuffer';
    sock.onmessage = (ev) => {
      if (sock !== this.sock) return;
      this.rxBytes += ev.data instanceof ArrayBuffer ? ev.data.byteLength : String(ev.data).length;
      if (ev.data instanceof ArrayBuffer) { // snapshots are binary; everything else is JSON
        const snap = this.me >= 0 ? decodeSnapshot(ev.data, this.me) : null;
        if (snap) this.onSnap(snap);
        return;
      }
      let m: Record<string, unknown>;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      this.handle(m);
    };
    const lost = () => {
      if (sock !== this.sock || this.left) return;
      if (this.status === 'connecting') this.fail('could not reach the game server — online play needs it running (npm start)');
      else if (this.status === 'live') this.startReconnect();
      else if (this.status === 'reconnecting') this.retryT = RETRY_EVERY;
    };
    sock.onerror = lost;
    sock.onclose = lost;
    return sock;
  }

  private startReconnect(): void {
    this.status = 'reconnecting';
    this.statusText = 'connection lost — reconnecting…';
    this.lostAt = this.now();
    this.retryT = 0;
  }

  send(msg: ClientMsg): void {
    if (this.sock.readyState === 1) this.sock.send(JSON.stringify(msg));
  }

  private fail(msg: string): void {
    this.status = 'error';
    this.statusText = msg;
  }

  private handle(m: Record<string, unknown>): void {
    switch (m.t) {
      case 'welcome': return this.onWelcome(m);
      case 'roster': return this.applyRoster(m.roster as RosterEntry[]);
      case 'room': this.room = m.room as RoomInfo; this.roomVersion++; this.applyGravity(); return;
      case 'results': this.results = m.results as Results; return;
      case 'pong': {
        if (Number(m.n) === this.pingN) { const v = (this.now() - this.pingAt) / 1000; this.rtt = this.rtt ? this.rtt + (v - this.rtt) * 0.3 : v; }
        return;
      }
      case 'map': return this.setWorld(Number(m.seed), m.hz !== false, String(m.ar ?? 'random') as ArenaPick);
      case 'chat': {
        const id = Number(m.id);
        this.chat.push({ id, name: id >= 0 ? this.players[id]?.name ?? '?' : '', text: String(m.text) });
        return;
      }
      case 'err':
        this.left = true;
        this.fail(String(m.msg));
        if (m.kicked || m.rejoinFailed) this.status = 'closed';
        this.sock.close();
        return;
    }
  }

  private hazards = true;
  private arena: ArenaPick = 'random';
  private setWorld(seed: number, hazards: boolean, arena: ArenaPick): void {
    if (this.world && this.seed === seed && this.hazards === hazards && this.arena === arena) return;
    this.seed = seed;
    this.hazards = hazards;
    this.arena = arena;
    this.world = generateWorld(seed, true, hazards, arena);
    this.puffs.length = 0;
    this.puffQueue.length = 0;
    this.snaps.length = 0;
    this.serverTurds.length = 0;
    this.turdQueue.length = 0;
    this.consumed.clear();
    this.turdWire.clear();
    this.shots = [];
    const f = createField(this.world);
    this.field = f;
    this.fieldTarget = new Float32Array(f ? f.d.length : 0);
    if (this.sim) this.sim.turds.length = 0;
  }

  private applyGravity(): void {
    this.gscale = gravityScale(this.room.config);
    if (this.sim) this.sim.gscale = this.scratch.gscale = this.gscale;
  }

  private applyField(bytes: Uint8Array): void {
    if (this.field) unpackField(bytes, this.fieldTarget, this.field.owner);
  }

  private onWelcome(m: Record<string, unknown>): void {
    this.setWorld(Number(m.seed), m.hz !== false, String(m.ar ?? 'random') as ArenaPick);
    this.me = Number(m.you);
    this.code = String(m.code);
    this.token = String(m.token);
    this.req = { t: 'rejoin', code: this.code, token: this.token };
    this.applyRoster(m.roster as RosterEntry[]);
    this.room = m.room as RoomInfo;
    this.roomVersion++;
    unpackMatch(m.match as unknown[], this.match);
    this.results = (m.results as Results | null) ?? null;
    this.pickups.length = 0;
    (m.kinds as PickupKind[]).forEach((kind, id) => {
      this.pickups.push({ id, kind, x: 0, y: -100, z: 0, active: false, t: 0 });
    });
    this.puffs.length = 0;
    for (const a of m.puffs as number[][]) this.puffs.push(unpackPuff(a));
    this.puffQueue.length = 0;
    this.snaps.length = 0;
    this.pending.length = 0;
    this.seq = 0;
    this.clock = this.latestServerTime = Number(m.tick) * DT;
    const mk = (puffs: Puff[]): Sim => ({
      players: this.players, puffs, pickups: [], turds: [],
      shots: [], nextShotId: 1, nextTurdId: -1_000_000_000, nextPuffId: 1_000_000_000, time: 0, rng: mulberry32(1), pickupCells: [],
      respawn: true, ring: 0, gscale: 1, field: null,
    });
    this.serverTurds.length = 0;
    this.seenTurds.clear();
    this.turdQueue.length = 0;
    this.consumed.clear();
    this.sim = mk(this.puffs);
    this.sim.hazardTurds = this.serverTurds;
    this.sim.consumedTurds = this.consumed;
    this.scratch = mk([]);
    this.scratch.hazardTurds = this.serverTurds;
    this.scratch.consumedTurds = new Set(); // replays must not mark anything
    this.applyField(fromBase64(String(m.g ?? '')));
    if (this.field) this.field.d.set(this.fieldTarget);
    this.applyGravity();
    this.ready = false; // until first snapshot gives our real spawn
    this.status = 'live';
    this.statusText = '';
  }

  private applyRoster(roster: RosterEntry[]): void {
    for (const r of roster) {
      let p = this.players[r.id];
      if (!p) { p = blankPlayer(r.id, r.name, r.color, r.isBot); p.alive = false; this.players[r.id] = p; }
      p.name = r.name; p.color = r.color; p.isBot = r.isBot; p.gone = r.gone;
      this.faces[r.id] = r.face ?? DEFAULT_FACE;
      this.dc[r.id] = !!r.dc;
    }
    this.rosterVersion++;
  }

  private onSnap(snap: Snapshot): void {
    if (this.status !== 'live' || !this.sim) return;
    const time = snap.tick * DT;
    const ps = snap.p;
    const m = snap.extra ?? NO_EXTRA;
    this.latestServerTime = time;
    this.snaps.push({ time, p: ps });
    while (this.snaps.length > 40) this.snaps.shift();

    const wasPhase = this.match.phase;
    if (m.m) unpackMatch(m.m as unknown[], this.match);
    this.sim.ring = this.match.ring;
    if (this.match.phase !== 'results' && wasPhase === 'results') this.results = null;

    for (let i = 0; i < ps.length; i++) {
      if (!this.players[i]) { this.players[i] = blankPlayer(i, '…', 0x888888, false); this.faces[i] = DEFAULT_FACE; this.rosterVersion++; }
      if (i === this.me) this.reconcile(ps[i], snap.ack);
      else unpackPlayer(ps[i], this.players[i]);
    }

    const u = m.u as number[] | undefined;
    if (u) {
      for (let k = 0; k < this.pickups.length; k++) {
        const pk = this.pickups[k];
        pk.active = u[k * 4] === 1;
        pk.x = u[k * 4 + 1]; pk.y = u[k * 4 + 2]; pk.z = u[k * 4 + 3];
      }
    }

    for (const puff of snap.puffs) {
      if (puff.owner === this.me) continue;
      this.puffQueue.push({ time, puff });
      if (puff.contactDmg > 0) this.netEvents.push({ type: 'puff', id: puff.owner }); // butt kick
    }

    // turds (sent only when changed): mine replace my predicted copies at once; others' appear
    // on the remote timeline like their puffs
    // (the whole list after joining or a new arena, otherwise only the turds that changed and the ids that went)
    const whole = m.d as number[][] | undefined, part = m.dd as { c: number[][]; x: number[] } | undefined;
    if (whole) { this.turdWire.clear(); for (const a of whole) this.turdWire.set(a[0], a); }
    if (part) { for (const id of part.x) this.turdWire.delete(id); for (const a of part.c) this.turdWire.set(a[0], a); }
    if (whole || part) {
      const list = [...this.turdWire.values()].map(unpackTurd);
      const ids = new Set(list.map((t) => t.id));
      for (let k = this.serverTurds.length - 1; k >= 0; k--) if (!ids.has(this.serverTurds[k].id)) this.serverTurds.splice(k, 1);
      for (const t of list) {
        const have = this.serverTurds.find((x) => x.id === t.id);
        if (have) { Object.assign(have, t); continue; }
        if (this.seenTurds.has(t.id)) continue;
        this.seenTurds.add(t.id);
        if (t.owner === this.me) {
          if (this.sim.turds.length) this.sim.turds.shift();
          this.serverTurds.push(t);
        } else {
          this.turdQueue.push({ time, turd: t });
        }
      }
      this.turdQueue = this.turdQueue.filter((q) => ids.has(q.turd.id));
      for (const id of this.consumed) if (!ids.has(id)) this.consumed.delete(id);
      if (this.seenTurds.size > 200) this.seenTurds = new Set(list.map((t) => t.id));
    }

    // a hidden tab gets snapshots but no frames: don't let what waits for the next frame grow without end
    if (this.puffQueue.length > MAX_QUEUED) this.puffQueue.splice(0, this.puffQueue.length - MAX_QUEUED);
    if (this.netEvents.length > MAX_QUEUED) this.netEvents.splice(0, this.netEvents.length - MAX_QUEUED);
    if (snap.field && this.field) {
      if (snap.fieldDelta) unpackFieldDelta(snap.field, this.fieldTarget, this.field.owner);
      else this.applyField(snap.field);
    }
    if (m.h) this.shots = (m.h as number[][]).map((a) => ({ id: a[0], kind: a[1], x: a[2], y: a[3], z: a[4] }));

    for (const e of (m.e as SimEvent[] | undefined) ?? []) {
      if (e.id === this.me && PREDICTED.has(e.type)) continue;
      if (e.type === 'respawn' && e.id !== this.me) {
        // drop interpolation history for a teleported sphere
        for (const s of this.snaps) if (s !== this.snaps[this.snaps.length - 1]) s.p[e.id] = ps[e.id];
      }
      this.netEvents.push(e);
    }

    if (!this.ready) {
      const me = this.players[this.me];
      this.prevMe = { x: me.phys.x, y: me.phys.y, z: me.phys.z };
      this.clock = time;
      this.ready = true;
    }
  }

  private reconcile(a: number[], ack: number): void {
    const p = this.players[this.me];
    const bx = p.phys.x, by = p.phys.y, bz = p.phys.z;
    const wasAlive = p.alive;


    unpackPlayer(a, p);
    this.pending = this.pending.filter((e) => e.seq > ack);
    if (p.alive && isLivePhase(this.match.phase)) {
      for (const e of this.pending) stepOnePlayer(this.scratch, p, e.inp, this.world, DT, this.scratchEv, true);
      this.scratch.puffs.length = 0;
      this.scratch.turds.length = 0;
      this.scratchEv.length = 0;
    }

    const dx = bx - p.phys.x, dy = by - p.phys.y, dz = bz - p.phys.z;
    const d = Math.hypot(dx, dy, dz);
    this.lastError = d;
    if (wasAlive && p.alive && d < SNAP_DIST) {
      this.err.x += dx; this.err.y += dy; this.err.z += dz;
      this.prevMe.x -= dx; this.prevMe.y -= dy; this.prevMe.z -= dz;
    } else {
      this.err.x = this.err.y = this.err.z = 0;
      this.prevMe = { x: p.phys.x, y: p.phys.y, z: p.phys.z };
    }
  }

  update(dt: number, _active: boolean, sample: () => PlayerInput, events: SimEvent[]): void {
    if (this.status === 'reconnecting') {
      if ((this.now() - this.lostAt) / 1000 > TUNING.net.reconnectGrace) {
        this.status = 'closed';
        this.statusText = 'could not reconnect';
        return;
      }
      this.retryT -= dt;
      if (this.retryT <= 0) {
        this.retryT = RETRY_EVERY;
        try { this.sock.close(); } catch { /* already dead */ }
        this.sock = this.open(this.req);
      }
      return;
    }
    if (!this.ready || this.status !== 'live' || this.sock.readyState !== 1) return;

    this.pingT -= dt;
    if (this.pingT <= 0) { this.pingT = 1; this.pingAt = this.now(); this.send({ t: 'ping', n: ++this.pingN }); }

    this.clock += dt;
    const drift = this.latestServerTime - this.clock;
    if (Math.abs(drift) > 0.5) this.clock = this.latestServerTime;
    else this.clock += drift * Math.min(1, dt * 3);

    const k = Math.exp(-ERR_DECAY * dt);
    this.err.x *= k; this.err.y *= k; this.err.z *= k;

    const me = this.players[this.me];
    const live = isLivePhase(this.match.phase);
    this.acc += dt;
    while (this.acc >= DT) {
      this.acc -= DT;
      const inp = sample();
      this.seq++;
      this.sock.send(JSON.stringify(packInput(this.seq, inp)));
      this.prevMe = { x: me.phys.x, y: me.phys.y, z: me.phys.z };
      if (me.alive && live) {
        this.pending.push({ seq: this.seq, inp: { ...inp }, sentAt: this.now() });
        if (this.pending.length > MAX_PENDING) this.pending.shift();
        stepOnePlayer(this.sim, me, inp, this.world, DT, events, true);
      }
      if (live) {
        const f = this.field;
        stepPuffs(this.puffs, DT, this.world, f ? (pf) => deposit(f, pf.x, pf.y, pf.z, pf.amount, pf.owner) : undefined);
      }
      stepTurds(this.sim.turds, this.world, DT, this.gscale);
      for (const t of this.serverTurds) if (!t.landed) stepTurds([t], this.world, DT, this.gscale);
      for (let k = this.sim.turds.length - 1; k >= 0; k--) {
        if (this.sim.turds[k].life < TUNING.turd.life - PREDICTED_TURD_TTL) this.sim.turds.splice(k, 1);
      }
    }
    this.alpha = this.acc / DT;

    if (this.field) {
      const fd = this.field.d, tg = this.fieldTarget, kf = 1 - Math.exp(-FIELD_RATE * dt);
      for (let i = 0; i < fd.length; i++) if (fd[i] !== tg[i]) fd[i] += (tg[i] - fd[i]) * kf;
    }

    const rt = this.clock - INTERP;
    while (this.turdQueue.length && this.turdQueue[0].time <= rt) this.serverTurds.push(this.turdQueue.shift()!.turd);
    while (this.puffQueue.length && this.puffQueue[0].time <= rt) {
      const q = this.puffQueue.shift()!;
      const lag = rt - q.time;
      if (lag > 0) stepPuffs([q.puff], Math.min(lag, 0.5), this.world);
      this.puffs.push(q.puff);
    }
    if (this.puffs.length > TUNING.fart.maxPuffs) this.puffs.splice(0, this.puffs.length - TUNING.fart.maxPuffs);
    if (this.match.phase === 'countdown') this.puffs.length = 0;

    for (const e of this.netEvents) events.push(e);
    this.netEvents.length = 0;
  }

  pos(i: number, out: RenderPos): void {
    const p = this.players[i];
    if (i === this.me) {
      const a = this.alpha, ph = p.phys, pr = this.prevMe;
      out.x = pr.x + (ph.x - pr.x) * a + this.err.x;
      out.y = pr.y + (ph.y - pr.y) * a + this.err.y;
      out.z = pr.z + (ph.z - pr.z) * a + this.err.z;
      out.yaw = ph.yaw;
      return;
    }
    const rt = this.clock - INTERP;
    const s = this.snaps;
    let b = s.length - 1;
    while (b > 0 && s[b - 1].time > rt) b--;
    const A = s[Math.max(0, b - 1)], B = s[b];
    const pa = A?.p[i], pb = B?.p[i];
    if (!pa || !pb) {
      out.x = p.phys.x; out.y = p.phys.y; out.z = p.phys.z; out.yaw = p.phys.yaw;
      return;
    }
    const span = B.time - A.time;
    let t = span > 0 ? (rt - A.time) / span : 1;
    t = Math.max(0, Math.min(1, t));
    if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]) > SNAP_DIST) t = 1;
    out.x = pa[0] + (pb[0] - pa[0]) * t;
    out.y = pa[1] + (pb[1] - pa[1]) * t;
    out.z = pa[2] + (pb[2] - pa[2]) * t;
    let dy = pb[6] - pa[6];
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    out.yaw = pa[6] + dy * t;
  }

  // test hook: simulate a dropped connection
  dropConnection(): void {
    try { this.sock.close(); } catch { /* noop */ }
  }

  leave(): void {
    this.left = true;
    try { if (this.sock.readyState === 1) this.sock.send(JSON.stringify({ t: 'leave' })); } catch { /* closing anyway */ }
    this.sock.close();
    this.status = 'closed';
  }

  dispose(): void {
    if (!this.left) this.leave();
    this.sock.onmessage = this.sock.onclose = this.sock.onerror = this.sock.onopen = null;
  }
}
