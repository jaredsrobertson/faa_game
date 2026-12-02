// Arena announcer: first whiff, multi-kills, streaks, shutdowns, revenge, plus the match's own calls
// (rounds, sudden death, ring, winner). Tracks kills client-side from death events, shows banners and
// plays the recorded voice lines (packages/client/assets/vo).
import type { SimEvent, SimPlayer } from '../../shared/src/sim';
import type { Phase } from '../../shared/src/match';
import type { GameAudio } from './audio';

const MULTI_WINDOW = 4; // s between kills to chain a multi-kill
const MULTI: [string, string][] = [['', ''], ['', ''], ['DOUBLE DUTCH', 'doubledutch'], ['TRIPLE TOOT', 'tripletoot'],
  ['QUAD SQUEAKER', 'quadsqueaker'], ['NATURAL DIGASTER', 'naturaldigaster']];
const STREAK: [number, string, string][] = [
  [3, 'GASSING SPREE', 'gassingspree'], [5, 'UNSTOPPABLE STENCH', 'unstoppablestench'],
  [8, 'WALKING BIOHAZARD', 'walkingbiohazard'], [12, 'WEAPON OF GAS DESTRUCTION', 'weaponofgasdestruction'],
];

// every recorded line (file names in vo/)
export const VO_CLIPS = [
  'fart', 'three', 'two', 'one', 'round1', 'round2', 'round3', 'round4', 'round5', 'roundwinner',
  'suddendeath', 'stenchring', 'draw', 'redwin', 'bluewin', 'winner', 'victory', 'defeat',
  'firstwhiff', 'doubledutch', 'tripletoot', 'quadsqueaker', 'naturaldigaster', 'gassingspree', 'unstoppablestench',
  'walkingbiohazard', 'weaponofgasdestruction', 'gassedout', 'payback',
  'firstplace', 'secondplace', 'thirdplace', // "you finished first / second / third!"
];
// tutorial narration, one per step and a closer (played when recorded; the text prompts stand alone until then)
export const TUT_CLIPS = ['tut_move', 'tut_hop', 'tut_boost', 'tut_gas', 'tut_mega', 'tut_turd', 'tut_special', 'tut_fight', 'tut_done'];
const PLACE = ['firstplace', 'secondplace', 'thirdplace'];
const COUNT = ['', 'one', 'two', 'three'];

export interface Callout { text: string; sub: string; big: boolean; }

export class Announcer {
  private firstBlood = false;
  private streak: number[] = [];
  private multi: { n: number; t: number }[] = [];
  private nemesis: number[] = []; // who last killed player i
  private time = 0;

  constructor(private audio: GameAudio) {}

  reset(): void {
    this.firstBlood = false;
    this.streak = [];
    this.multi = [];
    this.nemesis = [];
  }

  // a recorded line (its volume is the announcer slider).
  // maxLate: how long it may wait for the line before it; timed lines (the countdown) are dropped instead of drifting
  has(clip: string): boolean { return this.audio.hasClip(clip); }
  say(clip: string, maxLate?: number): void {
    this.audio.clip(clip, maxLate);
  }

  // countdown before a match / round
  count(n: number): void {
    if (COUNT[n]) this.say(COUNT[n], 0.25);
  }

  // returns callouts to show this frame (their lines are played)
  process(dt: number, events: SimEvent[], players: SimPlayer[], me: number, phase: Phase): Callout[] {
    this.time += dt;
    const out: (Callout & { clip: string })[] = [];
    const counting = phase === 'playing' || phase === 'sudden';
    for (const e of events) {
      if (e.type === 'announce') { // match calls: the banner is shown elsewhere
        this.matchCall(e.key, e.n ?? -1, players, me, e.order);
        continue;
      }
      if (e.type !== 'death') continue;
      const v = e.id, k = e.by;
      const vName = players[v]?.name ?? '?';
      const victimStreak = this.streak[v] ?? 0;
      this.streak[v] = 0;
      this.multi[v] = { n: 0, t: -99 };
      if (k < 0 || k === v || !counting) continue;
      const kName = players[k]?.name ?? '?';
      const mine = k === me;

      if (!this.firstBlood) {
        this.firstBlood = true;
        out.push({ text: 'FIRST WHIFF', sub: `${kName} drew first blood`, big: true, clip: 'firstwhiff' });
      }
      if (victimStreak >= 3) out.push({ text: 'GASSED OUT', sub: `${kName} ended ${vName}'s ${victimStreak}-kill spree`, big: true, clip: 'gassedout' });
      if (this.nemesis[k] === v && (mine || v === me)) out.push({ text: 'PAYBACK', sub: mine ? `revenge on ${vName}` : `${kName} got revenge`, big: mine, clip: 'payback' });
      this.nemesis[v] = k;

      const m = this.multi[k] ?? { n: 0, t: -99 };
      m.n = this.time - m.t <= MULTI_WINDOW ? m.n + 1 : 1;
      m.t = this.time;
      this.multi[k] = m;
      if (m.n >= 2) {
        const [name, clip] = MULTI[Math.min(m.n, MULTI.length - 1)];
        out.push({ text: name, sub: mine ? '' : kName, big: mine || m.n >= 3, clip });
      }

      const s = (this.streak[k] ?? 0) + 1;
      this.streak[k] = s;
      for (const [n, name, clip] of STREAK) if (s === n) out.push({ text: name, sub: mine ? `${s} in a row` : `${kName} · ${s} in a row`, big: true, clip });
    }
    for (const c of out) if (c.big) this.say(c.clip);
    return out;
  }

  // the match's own announcements -> lines. One rule: the voice talks to YOU, so a line never contradicts the next.
  private matchCall(key: string | undefined, n: number, players: SimPlayer[], me: number, order?: number[]): void {
    const my = players[me];
    switch (key) {
      case 'start': this.say('fart', 0.3); break;
      case 'round': if (n <= 5) this.say(`round${n}`); break;
      case 'roundwin': if (n === me) this.say('roundwinner'); break; // only the round's winner hears it; the banner names them for everyone
      case 'sudden': this.say('suddendeath'); break;
      case 'ring': this.say('stenchring'); break;
      case 'draw': this.say('draw'); break;
      case 'teamwin': // your team's result if you're on one, else which team took it
        if (my && my.team >= 0) this.say(my.team === n ? 'victory' : 'defeat');
        else this.say(n ? 'bluewin' : 'redwin');
        break;
      case 'win': { // free-for-all / last sphere standing: your place on the podium, or defeat
        const place = order ? order.indexOf(me) : n === me ? 0 : -1;
        const fallback = place === 0 ? 'victory' : 'defeat';
        const duel = (order?.length ?? 2) <= 2; // one-on-one: "second place" would be a joke
        const line = !duel && place >= 0 && place < 3 && this.audio.hasClip(PLACE[place]) ? PLACE[place] : fallback;
        this.say(line);
        break;
      }
    }
  }
}
