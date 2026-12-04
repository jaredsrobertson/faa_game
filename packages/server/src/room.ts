// One room: its sim, match, seats (humans and bots), input queues and the snapshots it sends.
// Public rooms (Quick Play): endless FFA loop. Private rooms (Create): lobby with
// warmup, host config, ready-up, start, results, rematch.
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { TUNING } from '../../shared/src/tuning';
import { generateWorld } from '../../shared/src/mapgen';
import type { ArenaPick, World } from '../../shared/src/world';
import {
  createSim, addPlayer, initPickups, resetWorld, simStep, resetSlot, removeFromPlay, clearOwned, stepOnePlayer, HOLD_INPUT,
  type Sim, type SimEvent, type SimPlayer,
} from '../../shared/src/sim';
import { packField, packFieldSync, createFieldSent, type FieldSent } from '../../shared/src/gasfield';
import { encodeShared, encodeHead } from '../../shared/src/snapshot';
import { createBrain, botInput, type Brain } from '../../shared/src/bots';
import type { PlayerInput } from '../../shared/src/physics';
import { MatchController, packMatch, type MatchConfig } from '../../shared/src/match';
import { randomFace, faceColor, type Face } from '../../shared/src/face';
import { mulberry32 } from '../../shared/src/rng';
import { MAX_PLAYERS, BOT_NAMES, packPuff, packTurd, toBase64, type RosterEntry, type RoomInfo } from '../../shared/src/protocol';

const DT = TUNING.tickDt;
const NET = TUNING.net;
const MAP_PLAYERS = MAX_PLAYERS;   // online arenas are always full size
const QUEUE_SOFT_CAP = 3;

export interface Client { ws: WebSocket; room: Room | null; slot: number; }

interface Slot {
  client: Client | null;
  brain: Brain | null;
  human: boolean;
  token: string;
  face: Face;
  joinedAt: number;
  ready: boolean;
  dcT: number;          // s since disconnect; -1 = connected
  idleT: number;        // s without real input (AFK)
  lastYaw: number;
  lastRecvTick: number; // tick the last input packet arrived (tab hidden -> no packets)
  chatTimes: number[];
  queue: { seq: number; inp: PlayerInput }[];
  last: PlayerInput;
  ack: number;
  backlog: number;
  credit: number[];     // ticks this player was held waiting for late inputs and may still make up (when each was)
  held: boolean;        // held this tick
}

const newSlot = (): Slot => ({
  client: null, brain: null, human: false, token: '', face: randomFace(Math.random),
  joinedAt: 0, ready: false, dcT: -1, idleT: 0, lastYaw: 0, lastRecvTick: 0, chatTimes: [],
  queue: [], last: { forward: 0, strafe: 0, yaw: 0, jump: false }, ack: 0, backlog: 0, credit: [], held: false,
});

let joinCounter = 0;

export class Room {
  world: World;
  readonly sim: Sim;
  readonly match: MatchController;
  readonly slots: Slot[] = [];
  seed: number;
  host = -1;
  tick = 0;
  emptyFor = 0;
  private sentResults = false;
  private snapEvents: SimEvent[] = [];
  private lastSentPuff = 1;
  private lastPickups = '';
  private lastTurds = '';                        // '' = everyone needs the whole list next
  private sentTurds = new Map<number, number>();  // id -> state flags, as last sent
  private fieldSent: FieldSent | null = null; // the gas field as clients have it (null: send it whole next)
  private hadShots = false;
  private hazards = true;
  private arena: ArenaPick = 'random';

  constructor(
    readonly code: string,
    readonly isPublic: boolean,
    config: MatchConfig,
    readonly opts: { afkKick: number; reconnectGrace: number; idleAfter: number },
    seed = (Math.random() * 1e9) | 0,
  ) {
    this.seed = seed;
    this.hazards = config.hazards !== false;
    this.arena = config.arena ?? 'random';
    this.world = generateWorld(seed, true, this.hazards, this.arena);
    this.sim = createSim(this.world, seed);
    this.match = new MatchController(this.sim, this.world, config);
    this.syncBots();
    initPickups(this.sim, this.world, MAP_PLAYERS);
    if (isPublic) this.match.start([]);
    else this.match.warmup();
  }

  get config(): MatchConfig { return this.match.config; }

  humans(): number { return this.slots.filter((s) => s.human).length; }
  connected(): number { return this.slots.filter((s) => s.client).length; }
  private seated(): number { return this.sim.players.filter((p) => !p.gone).length; }

  private freeSlot(): number {
    const gone = this.sim.players.findIndex((p) => p.gone);
    if (gone >= 0) return gone;
    return this.sim.players.length < MAX_PLAYERS ? this.sim.players.length : -1;
  }

  private occupy(id: number, name: string, isBot: boolean, face: Face): void {
    const color = faceColor(face);
    if (id === this.sim.players.length) {
      const p = addPlayer(this.sim, this.world, name, color, isBot);
      // match already running: hold them until the sim places them
      if (this.match.phase !== 'warmup') { p.alive = false; p.respawnT = 0.05; }
    } else {
      // a reused seat (someone left, or a bot yields): nothing of the last occupant carries over
      clearOwned(this.sim, id);
      this.lastTurds = '';
      this.match.seatReset(id);
      resetSlot(this.sim.players[id], name, color, isBot);
    }
    this.match.teamFor(this.sim.players[id]);
    this.slots[id] = newSlot();
    this.slots[id].face = face;
  }

  // keep bot count at min(config.bots, room for them). A private room's lobby (free play before the match)
  // has none: the bots walk in when the match starts and leave when it's back to the lobby.
  syncBots(starting = false): void {
    const lobby = !this.isPublic && this.match.phase === 'warmup' && !starting;
    const target = lobby ? 0 : Math.max(0, Math.min(this.config.bots, this.config.maxPlayers - this.humans()));
    let bots = this.slots.filter((s) => s.brain).length;
    while (bots < target) {
      const id = this.freeSlot();
      if (id < 0) break;
      const used = new Set(this.sim.players.filter((p) => !p.gone).map((p) => p.name));
      const free = BOT_NAMES.filter((n) => !used.has(n));
      const name = free[Math.floor(Math.random() * free.length)] ?? `Bot${id}`;
      this.occupy(id, name, true, randomFace(mulberry32(this.seed + id * 7919)));
      this.slots[id].brain = createBrain(this.sim.players[id].phys.yaw, this.config.difficulty);
      bots++;
    }
    while (bots > target) {
      const id = this.slots.map((s, i) => (s.brain ? i : -1)).filter((i) => i >= 0).pop()!;
      this.removeSlot(id);
      bots--;
    }
    for (const s of this.slots) if (s.brain) s.brain.diff = this.config.difficulty;
  }

  canJoin(): boolean {
    if (this.humans() >= this.config.maxPlayers) return false;
    return this.freeSlot() >= 0 || this.slots.some((s) => s.brain);
  }

  join(client: Client, name: string, face: Face): number {
    if (this.humans() >= this.config.maxPlayers) return -1;
    let id = this.freeSlot();
    if (id < 0 || this.seated() >= this.config.maxPlayers) id = this.slots.findIndex((s) => s.brain); // a bot yields
    if (id < 0) return -1;
    this.occupy(id, name, false, face);
    const s = this.slots[id];
    s.client = client;
    s.human = true;
    s.token = crypto.randomBytes(12).toString('hex');
    s.joinedAt = ++joinCounter;
    s.last = { forward: 0, strafe: 0, yaw: this.sim.players[id].phys.yaw, jump: false };
    if (!this.isPublic && this.host < 0) this.host = id;
    this.syncBots();
    return id;
  }

  rejoin(client: Client, token: string): number {
    const id = this.slots.findIndex((s) => s.human && s.token === token && token.length > 0);
    if (id < 0) return -1;
    const s = this.slots[id];
    if (s.client) { try { s.client.ws.close(); } catch { /* stale */ } s.client.room = null; }
    s.client = client;
    s.dcT = -1;
    s.idleT = 0;
    s.queue.length = 0;
    s.ack = 0;
    if (!this.isPublic && this.host < 0) this.host = id;
    return id;
  }

  disconnect(id: number): void {
    const s = this.slots[id];
    if (!s || !s.human) return;
    s.client = null;
    s.dcT = 0;
    s.queue.length = 0;
    s.last = { forward: 0, strafe: 0, yaw: s.last.yaw, jump: false };
    if (this.host === id) this.promoteHost();
  }

  private removeSlot(id: number): void {
    const p = this.sim.players[id];
    if (p) { removeFromPlay(p); clearOwned(this.sim, id); this.lastTurds = ''; }
    this.slots[id] = newSlot();
  }

  leave(id: number): void {
    this.removeSlot(id);
    if (this.host === id) this.promoteHost();
    this.syncBots();
  }

  private promoteHost(): void {
    if (this.isPublic) { this.host = -1; return; }
    const pick = (needConnected: boolean) => this.slots
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.human && (!needConnected || s.client))
      .sort((a, b) => a.s.joinedAt - b.s.joinedAt)[0];
    this.host = (pick(true) ?? pick(false))?.i ?? -1;
  }

  roster(): RosterEntry[] {
    return this.sim.players.map((p) => ({
      id: p.id, name: p.name, color: p.color, isBot: p.isBot, gone: p.gone,
      face: this.slots[p.id]?.face ?? randomFace(Math.random),
      dc: (this.slots[p.id]?.dcT ?? -1) >= 0,
    }));
  }

  info(): RoomInfo {
    return {
      host: this.host, isPublic: this.isPublic, config: this.config,
      ready: this.slots.map((s, i) => (s.human && s.ready ? i : -1)).filter((i) => i >= 0),
    };
  }

  broadcast(msg: string): void {
    for (const s of this.slots) {
      if (s.client && s.client.ws.readyState === WebSocket.OPEN) s.client.ws.send(msg);
    }
  }
  sendRoster(): void { this.broadcast(JSON.stringify({ t: 'roster', roster: this.roster() })); }
  sendInfo(): void { this.broadcast(JSON.stringify({ t: 'room', room: this.info() })); }

  welcome(id: number): unknown {
    this.lastPickups = ''; // make sure the newcomer gets full pickup + turd + gas state next snapshot
    this.lastTurds = '';
    this.fieldSent = null;
    return {
      t: 'welcome', code: this.code, you: id, token: this.slots[id].token,
      seed: this.seed, hz: this.hazards, ar: this.arena, tick: this.tick,
      roster: this.roster(), room: this.info(), match: packMatch(this.match),
      results: this.match.phase === 'results' ? this.match.results : null,
      kinds: this.sim.pickups.map((pk) => pk.kind),
      puffs: this.sim.puffs.map(packPuff),
      g: this.sim.field ? toBase64(packField(this.sim.field)) : '',
    };
  }

  configChanged(): void {
    this.match.applyMutators();
    if ((this.config.hazards !== false) !== this.hazards) this.newMap(this.seed); // same arena, with / without hazards
    else if ((this.config.arena ?? 'random') !== this.arena) this.newMap(); // another arena type
  }

  // new arena: same players, same pickup list
  newMap(seed = (Math.random() * 1e9) | 0): void {
    this.seed = seed;
    this.hazards = this.config.hazards !== false;
    this.arena = this.config.arena ?? 'random';
    this.world = generateWorld(seed, true, this.hazards, this.arena);
    this.match.world = this.world;
    resetWorld(this.sim, this.world);
    this.lastPickups = '';
    this.lastTurds = '';
    this.fieldSent = null;
    this.broadcast(JSON.stringify({ t: 'map', seed, hz: this.hazards, ar: this.arena }));
  }

  startMatch(): void {
    const ev: SimEvent[] = [];
    for (const s of this.slots) s.ready = false;
    this.sentResults = false;
    this.syncBots(true); // the bots take their seats now, in time for teams and spawns
    this.sendRoster();
    this.match.start(ev);
    this.pendingEvents.push(...ev);
    this.sendInfo();
  }

  toLobby(): void {
    for (const s of this.slots) s.ready = false;
    this.sentResults = false;
    this.match.warmup();
    this.syncBots();
    this.sendRoster();
    this.sendInfo();
  }

  private pendingEvents: SimEvent[] = [];
  // how late inputs were dealt with, in ticks (tests and tuning read these)
  readonly inputStats = { held: 0, madeUp: 0, guessed: 0, dropped: 0 };

  // The next input for a human. Inputs normally arrive one per tick. When they stop for a moment (a lost
  // packet holds up everything behind it for a few hundred ms) the player is held where they are, and the
  // ticks they missed are made up from the late inputs once those arrive: the server then ran exactly the
  // inputs the client predicted with, so the player isn't yanked back. Past NET.catchUp ticks (or with
  // nobody connected) it guesses instead, repeating the last input, and late inputs for guessed ticks are dropped.
  private consume(s: Slot, p: SimPlayer, canHold: boolean): PlayerInput {
    s.held = false;
    while (s.credit.length && this.tick - s.credit[0] > NET.catchUpWindow) s.credit.shift(); // those late inputs never came: no banking time
    if (s.queue.length === 0) {
      s.backlog = 0;
      if (canHold && s.credit.length < NET.catchUp) { s.credit.push(this.tick); s.held = true; this.inputStats.held++; return s.last; }
      if (canHold) this.inputStats.guessed++;
      // no packets for a while (tab hidden, lag spike): stop instead of repeating the last held keys
      if (this.tick - s.lastRecvTick > this.opts.idleAfter * TUNING.tickRate) {
        return { forward: 0, strafe: 0, yaw: s.last.yaw, jump: false };
      }
      return { ...s.last, mega: false, turd: false, special: false };
    }
    // make up held ticks, oldest input first (the newest one left is this tick's)
    for (let k = 0; k < NET.catchUpRate && s.credit.length > 0 && s.queue.length > 1 && canHold && p.alive; k++) {
      const e = s.queue.shift()!;
      s.ack = e.seq;
      s.credit.shift();
      this.inputStats.madeUp++;
      stepOnePlayer(this.sim, p, e.inp, this.world, DT, this.pendingEvents, false);
    }
    s.backlog = s.queue.length > 1 ? s.backlog + 1 : 0;
    const keep = (s.backlog > 6 ? 1 : QUEUE_SOFT_CAP) + s.credit.length; // (inputs still owed a tick are not surplus)
    if (s.backlog > 6) s.backlog = 0;
    let mega = false, jump = false, turd = false, special = false;
    while (s.queue.length > keep) {
      const d = s.queue.shift()!;
      this.inputStats.dropped++;
      mega ||= !!d.inp.mega;
      turd ||= !!d.inp.turd;
      special ||= !!d.inp.special;
      jump ||= d.inp.jump;
      s.ack = d.seq;
    }
    const e = s.queue.shift()!;
    s.ack = e.seq;
    const inp = { ...e.inp };
    if (mega) inp.mega = true;
    if (turd) inp.turd = true;
    if (special) inp.special = true;
    if (jump) inp.jump = true;
    s.last = inp;
    return inp;
  }

  // returns slot ids to kick (AFK)
  step(): number[] {
    const sim = this.sim, match = this.match;
    const live = match.live();
    const inputs: (PlayerInput | null)[] = [];
    const kick: number[] = [];
    const playing = match.phase === 'playing' || match.phase === 'sudden';

    for (let i = 0; i < sim.players.length; i++) {
      const p = sim.players[i], s = this.slots[i];
      if (p.gone || !s) { inputs.push(null); continue; }
      if (s.brain) { inputs.push(live ? botInput(sim, this.world, p, s.brain, DT) : null); continue; }
      const inp = this.consume(s, p, live && p.alive && s.dcT < 0);
      inputs.push(s.held ? HOLD_INPUT : inp);

      if (s.dcT >= 0) {
        s.dcT += DT;
        if (s.dcT > this.opts.reconnectGrace) kick.push(i);
      } else if (playing && p.alive) {
        const active = inp.forward !== 0 || inp.strafe !== 0 || inp.jump || inp.fart || inp.mega || inp.turd || inp.special || Math.abs(inp.yaw - s.lastYaw) > 1e-3;
        s.lastYaw = inp.yaw;
        s.idleT = active ? 0 : s.idleT + DT;
        if (s.idleT > this.opts.afkKick) kick.push(i);
      } else {
        s.idleT = 0;
      }
    }

    const events: SimEvent[] = this.pendingEvents.splice(0);
    if (live) simStep(sim, inputs, this.world, DT, events);
    // lobby farts: for show only (no thrust, no gas, no bar): the flag rides the snapshot to everyone's line-up
    if (!this.isPublic && match.phase === 'warmup') {
      for (let i = 0; i < inputs.length; i++) if (inputs[i]?.lobby && sim.players[i].alive) sim.players[i].farting = true;
    }
    const phaseBefore = match.phase;
    match.update(DT, events);
    this.tick++;
    this.snapEvents.push(...events);

    // after results: public rooms roll on to a new arena, private rooms wait for the host
    if (match.phase === 'results' && !this.sentResults) {
      this.sentResults = true;
      this.broadcast(JSON.stringify({ t: 'results', results: match.results }));
    }
    if (this.isPublic && match.phase === 'results' && match.t <= 0) {
      this.newMap();
      this.startMatch();
    }
    const phaseChanged = phaseBefore !== match.phase;
    if (phaseChanged) this.sendInfo();

    // ---- snapshot, every tick: compact binary players + new puffs; the rest only when it changed ----
    if (this.tick % NET.snapshotEvery !== 0 && !phaseChanged) return kick;
    const newPuffs = sim.puffs.filter((pf) => pf.id >= this.lastSentPuff);
    this.lastSentPuff = sim.nextPuffId;
    let extra: Record<string, unknown> | null = null;
    const add = (k: string, val: unknown) => { (extra ??= {})[k] = val; };
    // 'puff' events ride along with the puffs themselves (the client derives them)
    const ev = this.snapEvents.filter((e) => e.type !== 'puff');
    this.snapEvents = [];
    if (ev.length) add('e', ev);
    // match clock / scores: with kills and callouts, on phase changes, and a few times a second for the timer
    if (phaseChanged || this.tick % NET.matchEvery === 0 || ev.some((e) => e.type === 'death' || e.type === 'announce')) add('m', packMatch(match));
    const u: number[] = [];
    for (const pk of sim.pickups) {
      u.push(pk.active ? 1 : 0, Math.round(pk.x * 100) / 100, Math.round(pk.y * 100) / 100, Math.round(pk.z * 100) / 100);
    }
    const uStr = u.join(',');
    if (uStr !== this.lastPickups) { add('u', u); this.lastPickups = uStr; }
    // turds: the list goes out when one appears, lands or goes. Clients fly them themselves and the
    // server says when one is gone, so positions in flight and seconds left are no reason to resend it.
    const dStr = sim.turds.map((t) => t.id * 4 + (t.landed ? 1 : 0) + (t.bounced ? 2 : 0)).join(',');
    const dSig = dStr || ' '; // (an empty list is still a list: '' means "send everything")
    if (dSig !== this.lastTurds) {
      const flags = (t: { landed: boolean; bounced: boolean }) => (t.landed ? 1 : 0) + (t.bounced ? 2 : 0);
      if (this.lastTurds === '') add('d', sim.turds.map(packTurd));
      else {
        // only what changed: with 50 turds lying about, the whole list for every drop, bounce and landing was
        // most of a busy room's traffic
        const now = new Set<number>();
        const c: number[][] = [], x: number[] = [];
        for (const t of sim.turds) { now.add(t.id); if (this.sentTurds.get(t.id) !== flags(t)) c.push(packTurd(t)); }
        for (const id of this.sentTurds.keys()) if (!now.has(id)) x.push(id);
        add('dd', { c, x });
      }
      this.sentTurds.clear();
      for (const t of sim.turds) this.sentTurds.set(t.id, flags(t));
      this.lastTurds = dSig;
    }
    // thrown specials: positions every tick while any are flying (and once more when the last one lands)
    if (sim.shots.length || this.hadShots) add('h', sim.shots.map((sh) => [sh.id, sh.kind, Math.round(sh.x * 100) / 100, Math.round(sh.y * 100) / 100, Math.round(sh.z * 100) / 100]));
    this.hadShots = sim.shots.length > 0;
    let field: Uint8Array | null = null, delta = false;
    if (sim.field && this.tick % NET.fieldEvery === 0) {
      const sent = this.fieldSent && this.fieldSent.q.length === sim.field.d.length ? this.fieldSent : null;
      delta = !!sent && this.tick % NET.fieldKeyEvery !== 0;
      field = packFieldSync(sim.field, this.fieldSent = sent ?? createFieldSent(sim.field), !delta, NET.fieldMaxCells);
      if (delta && field.length === 0) field = null;
    }

    const shared = encodeShared(sim.players, newPuffs, extra ? JSON.stringify(extra) : '', field, delta);
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i], c = s.client;
      if (!c || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.ws.bufferedAmount > 1 << 20) continue;
      c.ws.send(Buffer.concat([encodeHead(shared.flags, this.tick, s.ack, sim.players[i]), shared.bytes]));
    }
    return kick;
  }
}
