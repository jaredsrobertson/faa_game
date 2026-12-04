// Wire format shared by server and client. JSON for v1; compact arrays for hot data.
import type { SimPlayer, Puff, Turd } from './sim';
import type { PlayerInput } from './physics';
import type { Face } from './face';
import type { MatchConfig } from './match';
import { TUNING } from './tuning';

export const MAX_PLAYERS = 10;
export const BOT_NAMES = ['Dusty', 'Gusty', 'Musty', 'Tooty', 'Rusty', 'Crusty', 'Fruity', 'Rooty', 'Pooty', 'Fumes', 'Whiffy', 'Stinky', 'Breezy', 'Puffy'];
export const NAME_MAX = 20;

export interface RosterEntry {
  id: number; name: string; color: number; isBot: boolean; gone: boolean;
  face: Face; dc: boolean; // dc: disconnected, inside the reconnect grace window
}

// lobby / room state (sent on change)
export interface RoomInfo {
  host: number;            // slot id of the host, -1 for public rooms
  isPublic: boolean;
  config: MatchConfig;
  ready: number[];         // slot ids that are ready
}

export type JoinMsg =
  | { t: 'quick'; name: string; face: Face }
  | { t: 'create'; name: string; face: Face; bots: number }
  | { t: 'join'; name: string; face: Face; code: string }
  | { t: 'rejoin'; code: string; token: string };

export type ClientMsg =
  | JoinMsg
  | { t: 'leave' }
  | { t: 'ping'; n: number }
  | { t: 'chat'; text: string }
  | { t: 'ready'; v: boolean }
  | { t: 'config'; config: Partial<MatchConfig> }
  | { t: 'start' } | { t: 'rematch' } | { t: 'lobby' } | { t: 'newmap' }
  | InputMsg;

export interface InputMsg { t: 'in'; s: number; f: number; st: number; y: number; b: number; p?: number; tg?: number; }

// Anything off the wire is untrusted JSON. String() / Number() on an object can THROW (e.g. {"toString":1}),
// so only strings and numbers are ever coerced; everything else reads as empty / NaN.
export const wireStr = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
export const wireNum = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

const r = (v: number) => Math.round(v * 1000) / 1000;

const r2 = (v: number) => Math.round(v * 100) / 100;

// player array layout (built by snapshot.ts decodeSnapshot):
// [x,y,z,vx,vy,vz,yaw,flags,hp,bar,respawnT,eggT,chiliT,stunT,kills,deaths,megaReqT,lastDamager,fartAcc,team,turdCd,slipT,slipKind,protT,streak,hop,groundT,rocketT,poopT,special]
export function unpackPlayer(a: number[], p: SimPlayer): void {
  const ph = p.phys;
  ph.x = a[0]; ph.y = a[1]; ph.z = a[2];
  ph.vx = a[3]; ph.vy = a[4]; ph.vz = a[5];
  ph.yaw = a[6];
  const fl = a[7];
  ph.grounded = !!(fl & 1);
  p.alive = !!(fl & 2);
  p.farting = !!(fl & 4);
  p.gone = !!(fl & 8);
  p.hp = a[8]; p.bar = a[9]; p.respawnT = a[10];
  p.eggT = a[11]; p.chiliT = a[12]; p.stunT = a[13];
  p.kills = a[14]; p.deaths = a[15];
  p.megaReqT = a[16]; p.lastDamager = a[17]; p.fartAcc = a[18];
  p.team = a[19];
  p.turdCd = a[20]; p.slipT = a[21]; p.slipKind = a[22];
  p.protT = a[23]; p.streak = a[24];
  ph.hop = a[25] ?? 0; ph.groundT = a[26] ?? 1;
  p.rocketT = a[27] ?? 0; p.poopT = a[28] ?? 0; p.special = a[29] ?? 0;
  p.pruneT = a[30] ?? 0; p.freshT = a[31] ?? 0; p.corkT = a[32] ?? 0;
}

export function packTurd(t: Turd): number[] {
  return [t.id, t.owner, r(t.x), r(t.y), r(t.z), r2(t.vx), r2(t.vy), r2(t.vz), (t.landed ? 1 : 0) | (t.bounced ? 2 : 0), Math.round(t.life), t.kind];
}

export function unpackTurd(a: number[]): Turd {
  return {
    id: a[0], owner: a[1], x: a[2], y: a[3], z: a[4], vx: a[5], vy: a[6], vz: a[7],
    landed: (a[8] & 1) === 1, bounced: (a[8] & 2) === 2, life: a[9], kind: a[10],
  };
}

// puffs are always born with the current tuning, so only spawn state crosses the wire
export function packPuff(pf: Puff): number[] {
  return [pf.id, pf.owner, r(pf.x), r(pf.y), r(pf.z), r2(pf.vx), r2(pf.vy), r2(pf.vz), r2(pf.age), pf.contactDmg, pf.mul, pf.amount];
}

export function unpackPuff(a: number[]): Puff {
  return {
    id: a[0], owner: a[1], x: a[2], y: a[3], z: a[4], vx: a[5], vy: a[6], vz: a[7],
    age: a[8], life: TUNING.fart.puffLife, r0: TUNING.fart.puffR0, r1: TUNING.fart.puffR1,
    contactDmg: a[9], mul: a[10], amount: a[11], hitMask: 0,
  };
}

// base64 for binary payloads (gas field) — works in browsers and Node
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function packInput(seq: number, inp: PlayerInput): InputMsg {
  return {
    t: 'in', s: seq, f: inp.forward, st: inp.strafe, y: inp.yaw,
    b: (inp.jump ? 1 : 0) | (inp.fart ? 2 : 0) | (inp.mega ? 4 : 0) | (inp.turd ? 8 : 0) | (inp.special ? 16 : 0) | (inp.lobby ? 32 : 0),
    p: inp.special ? Math.round((inp.pitch ?? 0) * 100) / 100 : undefined,
    tg: inp.special && (inp.target ?? -1) >= 0 ? inp.target : undefined,
  };
}

const clampAxis = (v: number) => Math.max(-1, Math.min(1, Math.round(v)));

export function unpackInput(m: Record<string, unknown>): { seq: number; inp: PlayerInput } | null {
  const s = wireNum(m.s), f = wireNum(m.f), st = wireNum(m.st), y = wireNum(m.y), b = wireNum(m.b) | 0;
  if (![f, st, y].every(Number.isFinite) || !Number.isSafeInteger(s) || s < 1) return null; // (sequence numbers count up from 1)
  return {
    seq: s,
    inp: {
      forward: clampAxis(f), strafe: clampAxis(st), yaw: Math.max(-1e4, Math.min(1e4, y)),
      jump: !!(b & 1), fart: !!(b & 2), mega: !!(b & 4), turd: !!(b & 8), special: !!(b & 16), lobby: !!(b & 32),
      pitch: Math.max(-1.5, Math.min(1.5, wireNum(m.p) || 0)),
      target: Number.isInteger(m.tg) ? Number(m.tg) : -1,
    },
  };
}

// Light blocklist for names only (chat is unfiltered for friends lobbies, per spec).
const BLOCKED = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'fag', 'retard', 'whore', 'slut', 'nazi', 'hitler'];

export function cleanName(raw: unknown): string {
  const n = wireStr(raw)
    .replace(/[^\p{L}\p{N} _\-.!?']/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX);
  const flat = n.toLowerCase().replace(/[^a-z]/g, '').replace(/0/g, 'o');
  if (BLOCKED.some((w) => flat.includes(w))) return 'Player';
  return n || 'Player';
}

export function cleanChat(raw: unknown, max: number): string {
  return wireStr(raw).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

export function cleanCode(raw: unknown): string {
  return wireStr(raw).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5);
}
