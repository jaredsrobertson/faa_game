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
  'fartattack', 'fart', 'three', 'two', 'one', 'round1', 'round2', 'round3', 'round4', 'round5', 'roundwinner',
  'suddendeath', 'stenchring', 'draw', 'redwin', 'bluewin', 'winner', 'victory', 'defeat',
  'firstwhiff', 'doubledutch', 'tripletoot', 'quadsqueaker', 'naturaldigaster', 'gassingspree', 'unstoppablestench',
  'walkingbiohazard', 'weaponofgasdestruction', 'gassedout', 'payback',
];
const COUNT = ['', 'one', 'two', 'three'];

export interface Callout { text: string; sub: string; big: boolean; }

export class Announcer {
  enabled = true;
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

  // a recorded line (says nothing if the announcer is switched off)
  say(clip: string): void {
    if (this.enabled) this.audio.clip(clip);
  }

  // countdown before a match / round
  count(n: number): void {
    if (COUNT[n]) this.say(COUNT[n]);
  }

  // returns callouts to show this frame (their lines are played)
  process(dt: number, events: SimEvent[], players: SimPlayer[], me: number, phase: Phase): Callout[] {
    this.time += dt;
    const out: (Callout & { clip: string })[] = [];
    const counting = phase === 'playing' || phase === 'sudden';
    for (const e of events) {
      if (e.type === 'announce') { // match calls: the banner is shown elsewhere
        if (e.big) this.matchCall(e.text, players, me);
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
    if (!this.enabled) return [];
    for (const c of out) if (c.big) this.say(c.clip);
    return out;
  }

  // the match's own announcements (text from match.ts) -> lines
  private matchCall(text: string, players: SimPlayer[], me: number): void {
    const t = text.toUpperCase(), my = players[me];
    const round = /^ROUND (\d+)$/.exec(t);
    if (t === 'FART!') this.say('fart');
    else if (round) { if (Number(round[1]) <= 5) this.say(`round${round[1]}`); }
    else if (/ WINS ROUND \d+$/.test(t)) this.say('roundwinner');
    else if (t.startsWith('SUDDEN DEATH')) this.say('suddendeath');
    else if (t.includes('STENCH RING')) this.say('stenchring');
    else if (t === 'DRAW') this.say('draw');
    else if (t === 'RED TEAM WINS' || t === 'BLUE TEAM WINS') {
      const team = t.startsWith('RED') ? 0 : 1;
      this.say(team ? 'bluewin' : 'redwin');
      if (my && my.team >= 0) this.say(my.team === team ? 'victory' : 'defeat');
    } else if (t.endsWith(' WINS')) {
      this.say('winner');
      if (my) this.say(t === `${my.name.toUpperCase()} WINS` ? 'victory' : 'defeat');
    }
  }
}
