// Authoritative game server: serves the client page + runs rooms over WebSocket.
// Public rooms (Quick Play): endless FFA loop. Private rooms (Create): lobby with
// warmup, host config, ready-up, start, results, rematch.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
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
import { MatchController, defaultConfig, sanitizeConfig, packMatch, type MatchConfig } from '../../shared/src/match';
import { sanitizeFace, randomFace, faceColor, type Face } from '../../shared/src/face';
import { mulberry32 } from '../../shared/src/rng';
import {
  MAX_PLAYERS, BOT_NAMES, packPuff, packTurd, unpackInput, cleanName, cleanCode, cleanChat, toBase64, wireNum, wireStr,
  type RosterEntry, type RoomInfo,
} from '../../shared/src/protocol';

const DT = TUNING.tickDt;
const NET = TUNING.net;
const MAP_PLAYERS = MAX_PLAYERS;   // online arenas are always full size
const EMPTY_ROOM_TTL = 30;         // s a room survives with no humans
const MAX_QUEUE = 30;
const QUEUE_SOFT_CAP = 3;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O

interface Client { ws: WebSocket; room: Room | null; slot: number; }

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
  private lastTurds = '';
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
    if (dStr !== this.lastTurds) { add('d', sim.turds.map(packTurd)); this.lastTurds = dStr; }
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

export interface ServerOptions {
  port: number;
  htmlPath?: string;
  afkKick?: number;          // s, override for tests
  reconnectGrace?: number;   // s, override for tests
}

export interface GameServer {
  port: number;
  rooms: Map<string, Room>;
  notice(text: string): void; // system chat line to every room
  close(): Promise<void>;
}

export function startServer(opts: ServerOptions): Promise<GameServer> {
  const rooms = new Map<string, Room>();
  const roomOpts = {
    afkKick: opts.afkKick ?? NET.afkKick,
    reconnectGrace: opts.reconnectGrace ?? NET.reconnectGrace,
    idleAfter: NET.idleAfter,
  };

  // per-address room creation limit (Fly puts the real client address in Fly-Client-IP)
  const creations = new Map<string, number[]>();
  const allowCreate = (ip: string): boolean => {
    const now = Date.now();
    const list = (creations.get(ip) ?? []).filter((t) => now - t < NET.roomCreateWindow * 1000);
    if (list.length >= NET.roomCreateBurst) { creations.set(ip, list); return false; }
    list.push(now);
    creations.set(ip, list);
    if (creations.size > 5000) creations.clear();
    return true;
  };
  // wrong room codes / dead rejoin tokens per address: a few typos are fine, guessing codes is not
  const misses = new Map<string, number[]>();
  const tooManyMisses = (ip: string): boolean => {
    const now = Date.now();
    const list = (misses.get(ip) ?? []).filter((t) => now - t < NET.joinMissWindow * 1000);
    list.push(now);
    misses.set(ip, list);
    if (misses.size > 5000) misses.clear();
    return list.length > NET.joinMissBurst;
  };
  const guessing = (ip: string): boolean => (misses.get(ip) ?? []).filter((t) => Date.now() - t < NET.joinMissWindow * 1000).length >= NET.joinMissBurst;
  const FULL = 'the server is full — try again in a few minutes';
  const SLOW = 'too many wrong room codes — wait a minute';

  const newCode = (): string => {
    for (;;) {
      let c = '';
      for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      if (!rooms.has(c)) return c;
    }
  };

  // the page: read once, compressed once (re-read only if the file changes)
  const audioCache = new Map<string, Buffer>();
  let pageCache: { mtime: number; raw: Buffer; gz: Buffer; br: Buffer; etag: string } | null = null;
  const page = () => {
    try {
      const mtime = fs.statSync(opts.htmlPath!).mtimeMs;
      if (!pageCache || pageCache.mtime !== mtime) {
        const raw = fs.readFileSync(opts.htmlPath!);
        pageCache = {
          mtime, raw, gz: zlib.gzipSync(raw, { level: 9 }), br: zlib.brotliCompressSync(raw),
          etag: `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`,
        };
      }
      return pageCache;
    } catch { return null; }
  };

  const httpServer = http.createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    if (url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: [...rooms.values()].reduce((a, r) => a + r.connected(), 0) }));
      return;
    }
    // audio next to the page (title music, announcer lines); Range support because Safari insists on it for media
    if ((url === '/music.mp3' || /^\/vo\/[a-z0-9]+\.mp3$/.test(url)) && opts.htmlPath) {
      let buf = audioCache.get(url);
      if (!buf) {
        try { buf = fs.readFileSync(path.join(path.dirname(opts.htmlPath), url)); } catch { res.writeHead(404); res.end(); return; }
        audioCache.set(url, buf);
      }
      const head = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=3600' };
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
      if (m && (m[1] || m[2])) {
        const start = m[1] ? Number(m[1]) : Math.max(0, buf.length - Number(m[2]));
        const end = m[1] && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
        if (start > end || start >= buf.length) { res.writeHead(416, { 'content-range': `bytes */${buf.length}` }); res.end(); return; }
        res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': end - start + 1 });
        res.end(buf.subarray(start, end + 1));
      } else { res.writeHead(200, { ...head, 'content-length': buf.length }); res.end(buf); }
      return;
    }
    if ((url === '/' || url === '/index.html') && opts.htmlPath) {
      const p = page();
      if (!p) { res.writeHead(500); res.end('client not built: run npm run build'); return; }
      const head = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', etag: p.etag, vary: 'accept-encoding' };
      if (req.headers['if-none-match'] === p.etag) { res.writeHead(304, head); res.end(); return; }
      const enc = String(req.headers['accept-encoding'] ?? '');
      if (enc.includes('br')) { res.writeHead(200, { ...head, 'content-encoding': 'br' }); res.end(p.br); }
      else if (enc.includes('gzip')) { res.writeHead(200, { ...head, 'content-encoding': 'gzip' }); res.end(p.gz); }
      else { res.writeHead(200, head); res.end(p.raw); }
      return;
    }
    res.writeHead(404); res.end('not found');
  });

  // browsers send Origin: only accept sockets opened by our own page (or extra allowed origins)
  const allowed = (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const originOk = (origin: string | undefined, host: string | undefined): boolean => {
    if (!origin) return true; // non-browser clients (tests, tools)
    try { return new URL(origin).host === host || allowed.includes(origin); } catch { return false; }
  };
  const conns = new Map<string, number>();
  const addrOf = (req: http.IncomingMessage): string => {
    const fwd = req.headers['fly-client-ip'] ?? req.headers['x-forwarded-for'];
    return (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0].trim() || req.socket.remoteAddress || '?';
  };

  const wss = new WebSocketServer({
    server: httpServer, path: '/ws', maxPayload: 4096,
    verifyClient: (info: { origin: string; req: http.IncomingMessage }) =>
      originOk(info.origin, info.req.headers.host) && (conns.get(addrOf(info.req)) ?? 0) < NET.maxConnsPerAddr,
  });

  const send = (c: Client, msg: unknown) => {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg));
  };

  const enter = (c: Client, room: Room, m: Record<string, unknown>) => {
    const id = room.join(c, cleanName(m.name), sanitizeFace(m.face));
    if (id < 0) { send(c, { t: 'err', msg: 'room is full' }); return; }
    c.room = room; c.slot = id;
    send(c, room.welcome(id));
    room.sendRoster();
    room.sendInfo();
  };

  const leaveRoom = (c: Client, graceful: boolean) => {
    const room = c.room;
    if (!room) return;
    const s = room.slots[c.slot];
    if (s?.client === c) {
      if (graceful) room.leave(c.slot);
      else room.disconnect(c.slot);
      room.sendRoster();
      room.sendInfo();
    }
    c.room = null; c.slot = -1;
  };

  wss.on('connection', (ws, req) => {
    const c: Client = { ws, room: null, slot: -1 };
    const ip = addrOf(req);
    conns.set(ip, (conns.get(ip) ?? 0) + 1);
    let alive = true, msgs = 0, msgWindow = Date.now(), gone = false;
    ws.on('pong', () => { alive = true; });
    const beat = setInterval(() => {
      if (!alive) { ws.terminate(); return; } // half-open socket: free the slot
      alive = false;
      try { ws.ping(); } catch { /* closing */ }
    }, NET.heartbeat * 1000);
    const bye = () => {
      if (gone) return;
      gone = true;
      clearInterval(beat);
      const left = (conns.get(ip) ?? 1) - 1;
      if (left <= 0) conns.delete(ip); else conns.set(ip, left);
      leaveRoom(c, false);
    };
    const onMessage = (raw: RawData): void => {
      const nowMs = Date.now();
      if (nowMs - msgWindow >= 1000) { msgWindow = nowMs; msgs = 0; }
      if (++msgs > NET.maxMsgsPerSec) { ws.terminate(); return; } // flooding
      let m: Record<string, unknown>;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return;
      const room = c.room;
      const slot = room ? room.slots[c.slot] : undefined;
      const mine = !!slot && slot.client === c;
      const isHost = !!room && mine && room.host === c.slot;

      switch (m.t) {
        case 'ping':
          send(c, { t: 'pong', n: wireNum(m.n) || 0 });
          return;
        case 'in': {
          if (!mine) return;
          const msg = unpackInput(m);
          if (!msg || msg.seq <= slot!.ack) return;
          slot!.lastRecvTick = room!.tick;
          if (slot!.queue.length < MAX_QUEUE) slot!.queue.push(msg);
          return;
        }
        case 'create': {
          if (room) return;
          if (rooms.size >= NET.maxRooms) { send(c, { t: 'err', msg: FULL }); return; }
          if (!allowCreate(ip)) { send(c, { t: 'err', msg: 'too many rooms created — try again in a minute' }); return; }
          const cfg = defaultConfig('ffa', Math.max(0, Math.min(MAX_PLAYERS - 1, wireNum(m.bots) | 0)));
          const r = new Room(newCode(), false, cfg, roomOpts);
          rooms.set(r.code, r);
          enter(c, r, m);
          return;
        }
        case 'join': {
          if (room) return;
          if (guessing(ip)) { send(c, { t: 'err', msg: SLOW }); return; }
          const r = rooms.get(cleanCode(m.code));
          if (!r) { send(c, { t: 'err', msg: tooManyMisses(ip) ? SLOW : 'no room with that code' }); return; }
          enter(c, r, m);
          return;
        }
        case 'quick': {
          if (room) return;
          let r = [...rooms.values()]
            .filter((x) => x.isPublic && x.canJoin())
            .sort((a, b) => b.humans() - a.humans())[0];
          if (!r) {
            if (rooms.size >= NET.maxRooms) { send(c, { t: 'err', msg: FULL }); return; }
            if (!allowCreate(ip)) { send(c, { t: 'err', msg: 'too many rooms created — try again in a minute' }); return; }
            r = new Room(newCode(), true, { ...defaultConfig('ffa', 5), timeLimit: TUNING.match.quickPlayTime }, roomOpts);
            rooms.set(r.code, r);
          }
          enter(c, r, m);
          return;
        }
        case 'rejoin': {
          if (room) return;
          if (guessing(ip)) { send(c, { t: 'err', msg: SLOW, rejoinFailed: true }); return; }
          const r = rooms.get(cleanCode(m.code));
          const id = r ? r.rejoin(c, wireStr(m.token)) : -1;
          if (!r || id < 0) { tooManyMisses(ip); send(c, { t: 'err', msg: 'that match is gone', rejoinFailed: true }); return; }
          c.room = r; c.slot = id;
          send(c, r.welcome(id));
          r.sendRoster();
          r.sendInfo();
          return;
        }
        case 'leave':
          leaveRoom(c, true);
          return;
        case 'chat': {
          if (!mine) return;
          const text = cleanChat(m.text, NET.chatMax);
          if (!text) return;
          const now = Date.now();
          slot!.chatTimes = slot!.chatTimes.filter((t) => now - t < NET.chatWindow * 1000);
          if (slot!.chatTimes.length >= NET.chatBurst) { send(c, { t: 'chat', id: -1, text: 'slow down — 3 messages per 5 seconds' }); return; }
          slot!.chatTimes.push(now);
          room!.broadcast(JSON.stringify({ t: 'chat', id: c.slot, text }));
          return;
        }
        case 'ready': {
          if (!mine || (room!.match.phase !== 'warmup' && room!.match.phase !== 'results')) return;
          slot!.ready = !!m.v;
          room!.sendInfo();
          // on the results screen "ready" is a rematch vote: more than half of the humans there starts it
          if (room!.match.phase === 'results' && !room!.isPublic) {
            const humans = room!.slots.filter((sl) => sl.human && sl.client);
            if (humans.filter((sl) => sl.ready).length * 2 > humans.length) { room!.newMap(); room!.startMatch(); }
          }
          return;
        }
        case 'config': {
          if (!isHost || room!.match.phase !== 'warmup') return;
          room!.match.config = sanitizeConfig(m.config, room!.config);
          room!.configChanged();
          room!.syncBots();
          room!.sendRoster();
          room!.sendInfo();
          return;
        }
        case 'newmap': {
          if (!isHost || room!.match.phase !== 'warmup') return;
          room!.newMap();
          return;
        }
        case 'start': {
          if (!isHost || room!.match.phase !== 'warmup') return;
          // everyone else has to be ready first (the host starting counts as the host being ready)
          if (room!.slots.some((sl, i) => sl.human && sl.client && i !== room!.host && !sl.ready)) return;
          room!.startMatch();
          return;
        }
        case 'rematch': {
          if (!isHost || room!.match.phase !== 'results') return;
          room!.newMap();
          room!.startMatch();
          return;
        }
        case 'lobby': {
          if (!isHost || room!.match.phase !== 'results') return;
          room!.toLobby();
          return;
        }
      }
    };
    // a message must never take the server down: whatever it does, the worst case is this one socket
    ws.on('message', (raw: RawData) => {
      try { onMessage(raw); } catch (e) {
        console.error('message handler error', e);
        try { ws.terminate(); } catch { /* closing */ }
      }
    });
    ws.on('close', bye);
    ws.on('error', bye);
  });

  let next = performance.now();
  let timer: NodeJS.Timeout | null = null;
  const loop = () => {
    const now = performance.now();
    let steps = 0;
    while (now >= next && steps < 5) {
      for (const [code, room] of rooms) {
        if (room.humans() === 0) {
          room.emptyFor += DT;
          if (room.emptyFor > EMPTY_ROOM_TTL) rooms.delete(code);
          continue;
        }
        room.emptyFor = 0;
        let kick: number[];
        try { kick = room.step(); } catch (e) {
          // a bug in one match must not end every match: this room closes, the rest play on
          console.error(`room ${code} crashed and was closed`, e);
          rooms.delete(code);
          for (const s of room.slots) {
            const cl = s.client;
            if (!cl) continue;
            cl.room = null; cl.slot = -1;
            try { cl.ws.send(JSON.stringify({ t: 'err', msg: 'this match hit a server error and was closed — sorry! Start a new one.', kicked: true })); cl.ws.close(); } catch { /* closing */ }
          }
          continue;
        }
        for (const id of kick) {
          const s = room.slots[id];
          if (s.client) {
            const msg = s.dcT >= 0 ? 'disconnected too long' : 'kicked for being AFK';
            try { s.client.ws.send(JSON.stringify({ t: 'err', msg, kicked: true })); } catch { /* closing */ }
            s.client.room = null;
            s.client.ws.close();
          }
          room.leave(id);
          room.sendRoster();
          room.sendInfo();
        }
      }
      next += DT * 1000;
      steps++;
    }
    if (now - next > 250) next = now;
    timer = setTimeout(loop, Math.max(0, next - performance.now()));
  };
  loop();

  return new Promise((resolve) => {
    httpServer.listen(opts.port, () => {
      const addr = httpServer.address();
      const port = typeof addr === 'object' && addr ? addr.port : opts.port;
      resolve({
        port, rooms,
        notice: (text: string) => { for (const r of rooms.values()) r.broadcast(JSON.stringify({ t: 'chat', id: -1, text })); },
        close: () => new Promise<void>((done) => {
          if (timer) clearTimeout(timer);
          for (const cl of wss.clients) cl.terminate();
          wss.close();
          httpServer.close(() => done());
        }),
      });
    });
  });
}
