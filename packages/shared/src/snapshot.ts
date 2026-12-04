// Binary snapshot (server -> client, every tick).
//
//   head   : u8 type(1) | u8 flags | u32 tick | u32 ack            (10 bytes, per client)
//   self   : the receiving player's full state as float32          (SELF bytes, per client)
//   shared : u8 n | n x 16-byte compact players
//            u16 nPuffs | nPuffs x 16-byte new puffs
//            [u16 len | JSON]   when FLAG_JSON: rare stuff {m, e, u, d}
//            [rest: gas field]  when FLAG_FIELD: packField bytes (with FLAG_DELTA: changed cells only)
//
// Other players only need what you can see (position to the centimeter, facing, a few flags);
// your own sphere needs exact state to replay unacknowledged inputs against.
import type { SimPlayer, Puff } from './sim';
import { TUNING } from './tuning';

export const SNAP = 1;
const FLAG_JSON = 1, FLAG_FIELD = 2, FLAG_DELTA = 4; // FLAG_DELTA: the field bytes are changed cells only
const HEAD = 10;
// The receiving player's exact state: [slot in the unpackPlayer array, value]. One list for both directions,
// so the encoder and decoder can't drift apart.
const SELF_FIELDS: [number, (p: SimPlayer) => number][] = [
  [0, (p) => p.phys.x], [1, (p) => p.phys.y], [2, (p) => p.phys.z], [3, (p) => p.phys.vx], [4, (p) => p.phys.vy], [5, (p) => p.phys.vz],
  [6, (p) => p.phys.yaw], [8, (p) => p.hp], [9, (p) => p.bar], [10, (p) => p.respawnT],
  [11, (p) => p.eggT], [12, (p) => p.chiliT], [13, (p) => p.stunT], [16, (p) => p.megaReqT], [18, (p) => p.fartAcc],
  [20, (p) => p.turdCd], [21, (p) => p.slipT], [23, (p) => p.protT], [25, (p) => p.phys.hop], [26, (p) => Math.min(p.phys.groundT, 1)],
  [27, (p) => p.rocketT], [28, (p) => p.poopT], [30, (p) => p.pruneT], [31, (p) => p.freshT], [32, (p) => p.corkT],
];
const SELF_FLOATS = SELF_FIELDS.length;
const SELF = SELF_FLOATS * 4 + 4; // + lastDamager i8, special u8, pad
const PL = 16, PF = 16;
const TWO_PI = Math.PI * 2;

const i16 = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v)));
const i8 = (v: number) => Math.max(-128, Math.min(127, Math.round(v)));
const u8 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const wrap = (a: number) => a - TWO_PI * Math.floor((a + Math.PI) / TWO_PI);

// ---- server ----

// everything that is the same for every client this tick
export function encodeShared(players: SimPlayer[], puffs: Puff[], json: string, field: Uint8Array | null, delta = false): { bytes: Uint8Array; flags: number } {
  const jb = json ? new TextEncoder().encode(json) : null;
  const size = 1 + players.length * PL + 2 + puffs.length * PF + (jb ? 2 + jb.length : 0) + (field ? field.length : 0);
  const bytes = new Uint8Array(size);
  const v = new DataView(bytes.buffer);
  let o = 0;
  v.setUint8(o++, players.length);
  for (const p of players) {
    const ph = p.phys;
    v.setUint8(o, (ph.grounded ? 1 : 0) | (p.alive ? 2 : 0) | (p.farting ? 4 : 0) | (p.gone ? 8 : 0) | (p.protT > 0 ? 16 : 0) | ((p.slipKind & 3) << 5));
    v.setUint8(o + 1, (p.team + 1) | ((p.special & 7) << 2) | (p.corkT > 0 ? 32 : 0));
    v.setInt16(o + 2, i16(ph.x * 100)); v.setInt16(o + 4, i16(ph.y * 100)); v.setInt16(o + 6, i16(ph.z * 100));
    v.setInt16(o + 8, i16(wrap(ph.yaw) * 10000));
    v.setInt8(o + 10, i8(ph.vx * 4)); v.setInt8(o + 11, i8(ph.vz * 4));
    v.setUint8(o + 12, u8(Math.ceil(p.hp)));
    v.setUint8(o + 13, u8(p.kills)); v.setUint8(o + 14, u8(p.deaths)); v.setUint8(o + 15, u8(p.streak));
    o += PL;
  }
  v.setUint16(o, puffs.length); o += 2;
  for (const pf of puffs) {
    v.setUint16(o, pf.id & 0xffff);
    v.setInt8(o + 2, pf.owner);
    v.setUint8(o + 3, (pf.contactDmg > 0 ? 1 : 0) | (pf.mul > 1 ? 2 : 0));
    v.setInt16(o + 4, i16(pf.x * 100)); v.setInt16(o + 6, i16(pf.y * 100)); v.setInt16(o + 8, i16(pf.z * 100));
    v.setInt16(o + 10, i16(pf.vx * 100)); v.setInt8(o + 12, i8(pf.vy * 10)); v.setInt16(o + 13, i16(pf.vz * 100));
    v.setUint8(o + 15, u8(pf.age * 100));
    o += PF;
  }
  if (jb) { v.setUint16(o, jb.length); o += 2; bytes.set(jb, o); o += jb.length; }
  if (field) bytes.set(field, o);
  return { bytes, flags: (jb ? FLAG_JSON : 0) | (field ? FLAG_FIELD | (delta ? FLAG_DELTA : 0) : 0) };
}

// the per-client front: header + that client's own exact state
export function encodeHead(flags: number, tick: number, ack: number, me: SimPlayer | undefined): Uint8Array {
  const bytes = new Uint8Array(HEAD + SELF);
  const v = new DataView(bytes.buffer);
  v.setUint8(0, SNAP); v.setUint8(1, flags); v.setUint32(2, tick); v.setUint32(6, ack >>> 0);
  if (me) {
    for (let i = 0; i < SELF_FLOATS; i++) v.setFloat32(HEAD + i * 4, SELF_FIELDS[i][1](me));
    v.setInt8(HEAD + SELF_FLOATS * 4, me.lastDamager);
    v.setUint8(HEAD + SELF_FLOATS * 4 + 1, me.special);
  }
  return bytes;
}

// ---- client ----

export interface Snapshot {
  tick: number;
  ack: number;
  p: number[][];             // per player, in protocol.unpackPlayer's layout
  puffs: Puff[];             // new since the last snapshot
  extra: Record<string, unknown> | null; // {m, e, u, d} when present
  field: Uint8Array | null;  // packField bytes when present
  fieldDelta: boolean;       // ...and they are changed cells only (unpackFieldDelta)
}

export function decodeSnapshot(buf: ArrayBuffer, me: number): Snapshot | null {
  const v = new DataView(buf);
  if (buf.byteLength < HEAD + SELF + 3 || v.getUint8(0) !== SNAP) return null;
  const flags = v.getUint8(1);
  const snap: Snapshot = { tick: v.getUint32(2), ack: v.getUint32(6), p: [], puffs: [], extra: null, field: null, fieldDelta: false };
  let o = HEAD + SELF;
  const n = v.getUint8(o++);
  for (let i = 0; i < n; i++, o += PL) {
    const fl = v.getUint8(o);
    const a = new Array<number>(33).fill(0);
    a[0] = v.getInt16(o + 2) / 100; a[1] = v.getInt16(o + 4) / 100; a[2] = v.getInt16(o + 6) / 100;
    a[3] = v.getInt8(o + 10) / 4; a[5] = v.getInt8(o + 11) / 4;
    a[6] = v.getInt16(o + 8) / 10000;
    a[7] = fl & 15;
    a[8] = v.getUint8(o + 12);
    a[14] = v.getUint8(o + 13); a[15] = v.getUint8(o + 14);
    a[16] = -1; a[17] = -1;
    a[19] = (v.getUint8(o + 1) & 3) - 1;
    a[29] = (v.getUint8(o + 1) >> 2) & 7;
    a[32] = v.getUint8(o + 1) & 32 ? 1 : 0;
    a[22] = (fl >> 5) & 3;
    a[23] = fl & 16 ? 1 : 0;
    a[24] = v.getUint8(o + 15);
    a[26] = 1;
    if (i === me) {
      // exact values for my own sphere (kills / deaths / team / flags stay from the compact block)
      for (let k = 0; k < SELF_FLOATS; k++) a[SELF_FIELDS[k][0]] = v.getFloat32(HEAD + k * 4);
      a[17] = v.getInt8(HEAD + SELF_FLOATS * 4);
      a[29] = v.getUint8(HEAD + SELF_FLOATS * 4 + 1);
    }
    snap.p.push(a);
  }
  const np = v.getUint16(o); o += 2;
  const F = TUNING.fart, G = TUNING.gas, egg = TUNING.pickups.eggMul;
  for (let i = 0; i < np; i++, o += PF) {
    const fl = v.getUint8(o + 3), contact = (fl & 1) === 1, mul = fl & 2 ? egg : 1;
    snap.puffs.push({
      id: v.getUint16(o), owner: v.getInt8(o + 2),
      x: v.getInt16(o + 4) / 100, y: v.getInt16(o + 6) / 100, z: v.getInt16(o + 8) / 100,
      vx: v.getInt16(o + 10) / 100, vy: v.getInt8(o + 12) / 10, vz: v.getInt16(o + 13) / 100,
      age: v.getUint8(o + 15) / 100, life: F.puffLife, r0: F.puffR0, r1: F.puffR1,
      contactDmg: contact ? F.contactDmg : 0, mul, amount: (contact ? G.puffAmount : 0.08) * mul, hitMask: 0,
    });
  }
  if (flags & FLAG_JSON) {
    const len = v.getUint16(o); o += 2;
    try { snap.extra = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o, len))); } catch { /* skip */ }
    o += len;
  }
  if (flags & FLAG_FIELD) { snap.field = new Uint8Array(buf, o); snap.fieldDelta = (flags & FLAG_DELTA) !== 0; }
  return snap;
}
