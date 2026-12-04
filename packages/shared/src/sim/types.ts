// Sim data: what a match is made of (players, puffs, turds, pickups, shots) and the events it emits.

import { TUNING } from '../tuning';
import type { PlayerState } from '../physics';
import type { GasField } from '../gasfield';

export interface Puff {
  id: number;
  owner: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number;
  life: number;
  r0: number; r1: number;
  contactDmg: number; // 0 for mega-cloud puffs (blast already hit)
  mul: number;        // damage multiplier at emission (egg buff)
  amount: number;     // gas density it leaves in the field when it settles
  hitMask: number;    // players already contact-hit by this puff
}

export const puffRadius = (p: Puff): number => p.r0 + (p.r1 - p.r0) * Math.min(1, p.age / p.life);
export const puffStrength = (p: Puff): number => Math.max(0, 1 - p.age / p.life);

export interface Turd {
  id: number;
  owner: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  landed: boolean;
  bounced: boolean;
  kind: number;       // what it does to the next enemy who steps on it (SLIP_SLIDE / SLIP_FALL)
  life: number;
  free?: boolean;     // from a poop curse: doesn't count toward the owner's turd limit (server only)
}

export type PickupKind = 'pill' | 'egg' | 'chili' | 'prune' | 'fresh' | 'box';

export const PICKUP_KINDS: PickupKind[] = ['pill', 'egg', 'chili', 'prune', 'fresh', 'box'];

// special attacks (from the ? box)
export const SPECIAL_NONE = 0, SPECIAL_MATCH = 1, SPECIAL_POOP = 2, SPECIAL_ROCKET = 3, SPECIAL_PLUNGER = 4, SPECIAL_CORK = 5, SPECIAL_CUSHION = 6;
export const SPECIAL_COUNT = 6;
export const SPECIAL_NAMES = ['', 'MATCH', 'POOP STORM', 'ROCKET BUTT', 'PLUNGER', 'CORK', 'WHOOPEE CUSHION'];

// a thrown special: flies straight, then homes on the nearest enemy
export interface Shot {
  id: number;
  owner: number;
  kind: number;       // SPECIAL_*
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  travelled: number;
  target: number;     // locked-on player (-1: home on the nearest enemy)
  life: number;
}

export interface Pickup {
  id: number;
  kind: PickupKind;
  x: number; y: number; z: number;
  active: boolean;
  t: number; // respawn countdown while inactive
}

export type DamageCause = 'gas' | 'mega' | 'fire';

export type DeathCause = DamageCause | 'pit' | 'edge' | 'ring' | 'turd';

export const SLIP_NONE = 0, SLIP_SLIDE = 1, SLIP_FALL = 2;
export const TURD_CUSHION = 3; // a turd-slot entity that isn't a turd: a whoopee cushion lying in wait

export interface SimPlayer {
  id: number;
  name: string;
  color: number;
  isBot: boolean;
  gone: boolean;      // empty slot (player left)
  team: number;       // -1 none, 0 red, 1 blue
  phys: PlayerState;
  hp: number;
  bar: number;        // 0..100
  alive: boolean;
  respawnT: number;
  protT: number;      // spawn protection left
  farting: boolean;   // emitting this tick
  fartAcc: number;
  megaReqT: number;   // s since mega requested; -1 = none
  stunT: number;      // no move control while > 0
  contactTokens: number;
  eggT: number;       // buff time left
  chiliT: number;
  pruneT: number;     // prune juice: running faster
  freshT: number;     // air freshener: gas and fire can't touch you
  corkT: number;      // corked: can't fart or mega
  lastDamager: number;
  lastDamageT: number;
  lastCause: DamageCause;
  kills: number;
  deaths: number;
  dmgDealt: number;
  streak: number;
  bestStreak: number;
  pitKills: number;
  turdCd: number;     // s until the next turd
  slipT: number;      // s left slipping
  slipKind: number;   // SLIP_NONE / SLIP_SLIDE / SLIP_FALL
  lastSlipT: number;  // sim time of the last slip (pit kill attribution)
  hitEvT: number;     // sim time of the last 'hit' event from standing in gas (throttle)
  hitAcc: number;     // damage taken since that event (so events carry the whole amount)
  special: number;    // held special attack (SPECIAL_*)
  rocketT: number;    // s left of uncontrollable triple-thrust farting
  poopT: number;      // s left of uncontrollable pooping
  poopAcc: number;
  curseBy: number;    // who threw the curse (kill credit, turd ownership)
}

export type SimEvent =
  | { type: 'puff'; id: number }
  | { type: 'mega'; id: number; x: number; y: number; z: number }
  | { type: 'hit'; id: number; by: number; cause: DamageCause; dmg: number }
  | { type: 'launch'; id: number; by: number } // sent flying by someone's mega / body-check
  | { type: 'death'; id: number; by: number; cause: DeathCause }
  | { type: 'respawn'; id: number }
  | { type: 'jump'; id: number }
  | { type: 'land'; id: number; impact: number }
  | { type: 'cushion'; id: number; by: number }                                     // id rolled onto a whoopee cushion
  | { type: 'combo'; id: number; victim: number; kind: 'airmail' | 'slipnblast' | 'flambe' } // id = who pulled it off
  | { type: 'bump'; id: number; axis: 'x' | 'z'; strength: number }
  | { type: 'check'; id: number; by: number; strength: number }
  | { type: 'pad'; id: number }
  | { type: 'pickup'; id: number; kind: PickupKind; special?: number }
  | { type: 'special'; id: number; kind: number }                                   // thrown
  | { type: 'curse'; id: number; by: number; kind: number }                         // poop / rocket landed on id
  | { type: 'ignite'; id: number; x: number; y: number; z: number; cells: number[] } // id = who lit it
  | { type: 'turd'; id: number }
  | { type: 'slip'; id: number; kind: number; by: number }
  // key: which call it is (start, round, roundwin, roundnone, sudden, ring, draw, teamwin, win); n: round / team / winner id;
  // order: on 'win', everyone's id from first place to last
  | { type: 'announce'; id: -1; text: string; big: boolean; key?: string; n?: number; order?: number[] };

export interface Sim {
  players: SimPlayer[];
  puffs: Puff[];
  pickups: Pickup[];
  turds: Turd[];
  shots: Shot[];
  nextShotId: number;
  nextTurdId: number;
  nextPuffId: number;
  time: number;
  rng: () => number;
  pickupCells: number[]; // grid cells eligible for pickups
  respawn: boolean;      // false in Last Sphere Standing rounds
  ring: number;          // stench ring safe radius; <= 0 = no ring
  gscale: number;        // gravity multiplier (low gravity mutator)
  specials?: boolean;    // false: ? boxes stay away (host toggle)
  field: GasField | null;
  // client prediction only: turds to collide with (server's), and ones we already stepped on
  hazardTurds?: Turd[];
  consumedTurds?: Set<number>;
}

// how much farther a hurt player flies
// may this player fart this tick, if they ask? Starting one takes a bit of bar; one already going runs to empty.
export const canFart = (p: SimPlayer): boolean => (p.farting ? p.bar > 0 : p.bar >= TUNING.fart.minStart);
export const launchMul = (p: SimPlayer): number => 1 + TUNING.launch.perMissing * (1 - Math.max(0, p.hp) / TUNING.hp.max);

export const sameTeam = (a: SimPlayer, b: SimPlayer): boolean => a.team >= 0 && a.team === b.team;
