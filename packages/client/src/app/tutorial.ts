// The tutorial: one move at a time, learned by doing it. Runs on a solo free-play arena with one easy bot,
// which stands still as a practice dummy until the last step, then fights back.
import { TUNING } from '../../../shared/src/tuning';
import { C, H, cellAt } from '../../../shared/src/world';
import { SPECIAL_CORK, SPECIAL_CUSHION, SPECIAL_MATCH, SPECIAL_NONE, SPECIAL_PLUNGER, SPECIAL_POOP, SPECIAL_ROCKET, type PickupKind, type SimEvent, type SimPlayer } from '../../../shared/src/sim';
import { iconUrl, type IconName } from '../icons';
import type { GameSource } from '../game';
import { SoloGame } from '../solo';
import { $, store } from './dom';
import { banner } from './hud';
import { toTitle } from './setup';
import { announcer, audio } from './stage';

const R = TUNING.player.radius;
const DUMMY = 1;         // the bot's slot
const DUMMY_FLOOR = 60;  // the dummy's health stops here while you learn on it: hurt enough to fly far, not so hurt a mega just kills it
const WINS = 3;
const DONE_KEY = 'faa.tutorial';

interface Ctx { g: SoloGame; me: SimPlayer; bot: SimPlayer; ev: SimEvent[]; dt: number; }
interface Step {
  text: string | ((c: Ctx) => string);
  sub?: string;
  enter?: (c: Ctx) => void;
  linger?: number;   // s the finished step stays up before the next one (default: a beat)
  done: (c: Ctx) => boolean;
}

let rolled = 0, airT = 0, wins = 0, lastX = 0, lastZ = 0;

// stand the dummy a few metres in front of the player, on open floor
function placeDummy(c: Ctx): void {
  const g = c.g.world.grid, me = c.me.phys, b = c.bot.phys;
  if (!g || !c.bot.alive) return;
  for (const d of [5, 4, 6, 3]) for (const a of [0, 0.5, -0.5, 1.1, -1.1, 1.9, -1.9, Math.PI]) {
    const x = me.x - Math.sin(me.yaw + a) * d, z = me.z - Math.cos(me.yaw + a) * d;
    const i = cellAt(g, x, z);
    if (i < 0 || g.type[i] !== C.Floor || g.haz[i] !== H.None) continue;
    b.x = x; b.z = z; b.y = R + 0.3; b.vx = b.vy = b.vz = 0;
    b.yaw = Math.atan2(x - me.x, z - me.z); // facing the player
    return;
  }
}
// someone respawned, or the player wandered off: the dummy comes to them
const openFloor = (c: Ctx, x: number, z: number): boolean => {
  const g = c.g.world.grid;
  if (!g) return false;
  const i = cellAt(g, x, z);
  return i >= 0 && g.type[i] === C.Floor && g.haz[i] === H.None;
};

// lay one pickup of each wanted kind in a row across the player's path (the arena's own pickups, moved)
function layPickups(c: Ctx, kinds: PickupKind[]): void {
  const me = c.me.phys, pks = c.g.sim.pickups;
  const floorY = Math.min(...pks.map((p) => p.y));
  const fx = -Math.sin(me.yaw), fz = -Math.cos(me.yaw);
  let slot = 0;
  for (let k = 0; k < kinds.length; k++) {
    const pk = pks.find((p) => p.kind === kinds[k]);
    if (!pk) continue;
    const side = (k - (kinds.length - 1) / 2) * 2.2;
    for (; slot < 12; slot++) { // nearest row with room, then further out / closer in
      const d = [5, 6.5, 3.5, 8][slot % 4], a = [0, 0.9, -0.9][(slot / 4) | 0];
      const dx = -Math.sin(me.yaw + a), dz = -Math.cos(me.yaw + a);
      const x = me.x + dx * d - dz * side, z = me.z + dz * d + dx * side;
      if (!openFloor(c, x, z)) continue;
      pk.x = x; pk.z = z; pk.y = floorY; pk.active = true; pk.t = 0;
      break;
    }
    if (slot >= 12) { slot = 0; pk.x = me.x + fx * 4; pk.z = me.z + fz * 4; pk.y = floorY; pk.active = true; pk.t = 0; } // boxed in: right ahead
  }
}
const respawned = (c: Ctx) => c.ev.some((e) => e.type === 'respawn' && e.id === c.g.me);

// a row of icon cards: what each thing is, in three words
const card = (icon: IconName, name: string, what: string, got = false) =>
  `<span class="tcard${got ? ' got' : ''}"><img src="${iconUrl(icon)}" alt=""><b>${name}</b><i>${what}</i></span>`;
const cards = (html: string) => `<span class="tcards">${html}</span>`;

const GOODS: [PickupKind, string, string][] = [
  ['pill', 'FIRST AID', 'heals you'], ['egg', 'EGG', 'your gas hurts more'], ['chili', 'CHILI', 'your farts push harder'],
  ['prune', 'PRUNE JUICE', 'you run faster'], ['fresh', 'AIR FRESHENER', 'gas and fire can\'t hurt you'],
];
const got = new Set<PickupKind>();
// one special per step, thrown at the dummy. The step is done when it lands (so you see what it does), then lingers
const special = (kind: number, icon: IconName, name: string, what: string, sub: string): Step => ({
  text: () => `<kbd>E</kbd> throw it at the dummy${cards(card(icon, name, what))}`, sub, linger: 2.6,
  enter: (c) => { c.me.special = kind; placeDummy(c); },
  done: (c) => {
    const mine = c.g.me;
    if (c.ev.some((e) => (e.type === 'ignite' && e.id === mine) || ((e.type === 'curse' || e.type === 'cushion') && e.by === mine))) return true;
    if (c.ev.some((e) => e.type === 'respawn' && (e.id === mine || e.id === DUMMY))) placeDummy(c);
    // thrown and missed, or lost by dying: here's another
    if (c.me.alive && c.me.special !== kind && !c.g.sim.shots.some((sh) => sh.owner === mine)) c.me.special = kind;
    return false;
  },
});

const lostDummy = (c: Ctx) => c.ev.some((e) => e.type === 'respawn' && (e.id === c.g.me || e.id === DUMMY))
  || (c.me.alive && c.me.phys.grounded && Math.hypot(c.me.phys.x - c.bot.phys.x, c.me.phys.z - c.bot.phys.z) > 16);

const STEPS: Step[] = [
  {
    text: '<kbd>W A S D</kbd> roll &nbsp; <kbd>MOUSE</kbd> look',
    enter: (c) => { rolled = 0; lastX = c.me.phys.x; lastZ = c.me.phys.z; },
    done: (c) => {
      const p = c.me.phys;
      rolled += Math.min(1, Math.hypot(p.x - lastX, p.z - lastZ)); // (a respawn isn't rolling)
      lastX = p.x; lastZ = p.z;
      return rolled > 10;
    },
  },
  {
    text: 'Hold <kbd>SPACE</kbd> while rolling: BUNNY HOP', sub: 'every hop is faster. chain 3',
    done: (c) => c.me.phys.hop >= 3.5,
  },
  {
    text: 'Hold <kbd>LEFT CLICK</kbd> in the air: FART BOOST', sub: 'gas shoots out behind you and pushes you forward',
    enter: () => { airT = 0; },
    done: (c) => {
      airT = c.me.farting && !c.me.phys.grounded ? airT + c.dt : 0;
      return airT > 0.5;
    },
  },
  {
    text: 'Turn your BUTT to the dummy and gas it: <kbd>LEFT CLICK</kbd>', sub: 'farts come out the back, not the face',
    enter: (c) => { c.bot.hp = TUNING.hp.max; placeDummy(c); },
    done: (c) => { if (lostDummy(c)) placeDummy(c); return c.bot.alive && c.bot.hp <= DUMMY_FLOOR; },
  },
  {
    text: 'Bar full. Get close: <kbd>RIGHT CLICK</kbd> MEGA FART', sub: 'the more hurt they are, the farther they fly',
    enter: (c) => { c.me.bar = 100; },
    done: (c) => {
      if (lostDummy(c)) placeDummy(c);
      if (c.me.bar < 100 && c.me.megaReqT < 0) c.me.bar = Math.min(100, c.me.bar + 50 * c.dt); // a miss costs a moment, not a wait
      return c.ev.some((e) => (e.type === 'launch' || e.type === 'death') && e.id === DUMMY && e.by === c.g.me);
    },
  },
  {
    text: () => `Roll over all five pickups${cards(GOODS.map(([k, n, w]) => card(k, n, w, got.has(k))).join(''))}`,
    enter: (c) => { got.clear(); c.me.hp = 50; layPickups(c, GOODS.map((g) => g[0])); },
    done: (c) => {
      for (const e of c.ev) if (e.type === 'pickup' && e.id === c.g.me) got.add(e.kind);
      // the kit only works on someone who needs it: stay hurt until it's taken
      if (!got.has('pill') && c.me.alive) c.me.hp = Math.min(c.me.hp, 50);
      if (respawned(c)) { layPickups(c, GOODS.map((g) => g[0]).filter((k) => !got.has(k))); }
      return GOODS.every(([k]) => got.has(k));
    },
  },
  {
    text: '<kbd>Q</kbd> drop a turd', sub: 'whoever steps on it slips',
    done: (c) => c.ev.some((e) => e.type === 'turd' && e.id === c.g.me),
  },
  {
    text: () => `Grab the box${cards(card('box', '? BOX', 'a random special attack'))}`, sub: 'you carry one at a time',
    enter: (c) => { c.me.special = SPECIAL_NONE; layPickups(c, ['box']); },
    done: (c) => {
      if (respawned(c)) { c.me.special = SPECIAL_NONE; layPickups(c, ['box']); }
      return c.ev.some((e) => e.type === 'pickup' && e.id === c.g.me && e.kind === 'box');
    },
  },
  special(SPECIAL_MATCH, 'match', 'MATCH', 'sets gas on fire', 'gas the dummy first: the fire spreads through the whole cloud'),
  special(SPECIAL_POOP, 'poop', 'POOP STORM', 'they poop everywhere', 'out of control, and their turds are yours'),
  special(SPECIAL_ROCKET, 'rocket', 'ROCKET BUTT', 'they blast off', 'full thrust, no brakes: usually over the fence'),
  special(SPECIAL_PLUNGER, 'plunger', 'PLUNGER', 'yanks them to you', 'then MEGA them while they\'re close'),
  special(SPECIAL_CORK, 'cork', 'CORK', 'plugs their butt', 'no farts, no mega for a few seconds'),
  special(SPECIAL_CUSHION, 'cushion', 'WHOOPEE CUSHION', 'a trap that launches', 'it\'s lobbed: miss and it waits on the floor'),
  {
    text: () => `Now it fights back. Beat it: ${wins}/${WINS}`, sub: 'gas it, then MEGA it over the fence',
    enter: (c) => { wins = 0; c.g.frozenBots = false; c.bot.hp = TUNING.hp.max; },
    done: (c) => {
      for (const e of c.ev) if (e.type === 'death' && e.id === DUMMY && e.by === c.g.me) wins++;
      return wins >= WINS;
    },
  },
];

const el = $('coach');
let cur: GameSource | null = null;
let step = 0, shown = '', tick = 0, bye = 0;

function hide(): void { el.classList.add('hidden'); shown = ''; }

// call every frame; s = the running game (or null), active = in control
export function updateTutorial(s: GameSource | null, events: SimEvent[], dt: number, active: boolean): void {
  if (s !== cur) { cur = s; step = 0; tick = 0.8; bye = 0; hide(); }
  if (!(s instanceof SoloGame) || !s.tutorial) return;
  const c: Ctx = { g: s, me: s.sim.players[s.me], bot: s.sim.players[DUMMY], ev: events, dt };
  if (bye > 0) { // finished: a moment to enjoy it, then back to the title
    bye -= dt;
    if (bye <= 0) toTitle();
    return;
  }
  if (step < STEPS.length - 1 && c.bot.alive) { // still a dummy: it takes the gas, but it doesn't die of it
    c.bot.protT = 0;
    if (c.bot.hp < DUMMY_FLOOR) c.bot.hp = DUMMY_FLOOR;
  }
  if (!active) { hide(); return; }
  if (tick > 0) { // a beat on the tick before the next step
    tick -= dt;
    if (tick > 0) return;
    hide();
    STEPS[step].enter?.(c);
  }
  const st = STEPS[step];
  const text = typeof st.text === 'function' ? st.text(c) : st.text;
  if (shown !== text) {
    shown = text;
    el.innerHTML = `<b>${step + 1}/${STEPS.length}</b> ${text}${st.sub ? `<small>${st.sub}</small>` : ''}`;
    el.classList.remove('hidden', 'ok');
  }
  if (!st.done(c)) return;
  audio.beep(true);
  el.classList.add('ok');
  tick = st.linger ?? 0.9;
  step++;
  if (step >= STEPS.length) {
    store.set(DONE_KEY, '1');
    hide();
    banner('TUTORIAL COMPLETE', 3.4, 'go stink up an arena');
    announcer.say('victory');
    step = STEPS.length - 1; tick = 0; bye = 3.6;
  }
}
