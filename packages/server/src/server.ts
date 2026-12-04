// Authoritative game server: serves the client page and connects WebSocket clients to rooms (room.ts).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { TUNING } from '../../shared/src/tuning';
import { defaultConfig, sanitizeConfig } from '../../shared/src/match';
import { sanitizeFace } from '../../shared/src/face';
import { MAX_PLAYERS, unpackInput, cleanName, cleanCode, cleanChat, wireNum, wireStr } from '../../shared/src/protocol';
import { Room, type Client } from './room';
export { Room } from './room';
import { BASE_HEADERS, pageHeaders, scriptHashes } from './headers';

const DT = TUNING.tickDt;
const NET = TUNING.net;
const EMPTY_ROOM_TTL = 30;         // s a room survives with no humans
const MAX_QUEUE = 30;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O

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
  const audioCache = new Map<string, Buffer>(), audioTags = new Map<string, string>();
  let pageCache: { mtime: number; raw: Buffer; gz: Buffer; br: Buffer; etag: string; hashes: string[] } | null = null;
  const page = () => {
    try {
      const mtime = fs.statSync(opts.htmlPath!).mtimeMs;
      if (!pageCache || pageCache.mtime !== mtime) {
        const raw = fs.readFileSync(opts.htmlPath!);
        pageCache = {
          mtime, raw, gz: zlib.gzipSync(raw, { level: 9 }), br: zlib.brotliCompressSync(raw),
          etag: `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`,
          hashes: scriptHashes(raw.toString('utf8')),
        };
      }
      return pageCache;
    } catch { return null; }
  };

  const httpServer = http.createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    for (const k in BASE_HEADERS) res.setHeader(k, BASE_HEADERS[k]);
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
        audioTags.set(url, `"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`);
      }
      const head = { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=3600', etag: audioTags.get(url)! };
      if (req.headers['if-none-match'] === head.etag && !req.headers.range) { res.writeHead(304, head); res.end(); return; }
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
      const head = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', etag: p.etag, vary: 'accept-encoding', ...pageHeaders(p.hashes, req.headers.host) };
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
