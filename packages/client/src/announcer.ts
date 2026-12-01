// Arena announcer: first blood, multi-kills, streaks, shutdowns, revenge — with fart puns.
// Tracks everything client-side from death events, shows a banner and speaks it (Web Speech).
import type { SimEvent, SimPlayer } from '../../shared/src/sim';
import type { Phase } from '../../shared/src/match';

const MULTI_WINDOW = 4; // s between kills to chain a multi-kill
const MULTI = ['', '', 'DOUBLE DUTCH', 'TRIPLE TOOT', 'QUAD SQUEAKER', 'GASTASTROPHE'];
const STREAK: [number, string][] = [
  [3, 'GASSING SPREE'], [5, 'UNSTOPPABLE STENCH'], [8, 'WALKING BIOHAZARD'], [12, 'WEAPON OF MASS DIGESTION'],
];

export interface Callout { text: string; sub: string; big: boolean; }

export class Announcer {
  enabled = true;
  voice = true;
  private firstBlood = false;
  private streak: number[] = [];
  private multi: { n: number; t: number }[] = [];
  private nemesis: number[] = []; // who last killed player i
  private time = 0;
  private voiceObj: SpeechSynthesisVoice | null = null;
  private voicesLoaded = false;

  reset(): void {
    this.firstBlood = false;
    this.streak = [];
    this.multi = [];
    this.nemesis = [];
  }

  // returns callouts to show this frame (also spoken)
  process(dt: number, events: SimEvent[], players: SimPlayer[], me: number, phase: Phase): Callout[] {
    this.time += dt;
    const out: Callout[] = [];
    const counting = phase === 'playing' || phase === 'sudden';
    for (const e of events) {
      if (e.type === 'announce') {
        if (e.big) this.say(e.text); // match callouts (bounty, rounds, winner) show as banners elsewhere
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
        out.push({ text: 'FIRST WHIFF', sub: `${kName} drew first blood`, big: true });
      }
      if (victimStreak >= 3) out.push({ text: 'AIRED OUT', sub: `${kName} ended ${vName}'s ${victimStreak}-kill spree`, big: true });
      if (this.nemesis[k] === v && (mine || v === me)) out.push({ text: 'PAYBACK', sub: mine ? `revenge on ${vName}` : `${kName} got revenge`, big: mine });
      this.nemesis[v] = k;

      const m = this.multi[k] ?? { n: 0, t: -99 };
      m.n = this.time - m.t <= MULTI_WINDOW ? m.n + 1 : 1;
      m.t = this.time;
      this.multi[k] = m;
      if (m.n >= 2) {
        const name = MULTI[Math.min(m.n, MULTI.length - 1)];
        out.push({ text: name, sub: mine ? '' : kName, big: mine || m.n >= 3 });
      }

      const s = (this.streak[k] ?? 0) + 1;
      this.streak[k] = s;
      for (const [n, name] of STREAK) if (s === n) out.push({ text: name, sub: mine ? `${s} in a row` : `${kName} · ${s} in a row`, big: true });
    }
    if (!this.enabled) return [];
    for (const c of out) if (c.big) this.say(c.text);
    return out;
  }

  private pickVoice(): void {
    if (this.voicesLoaded || typeof speechSynthesis === 'undefined') return;
    const vs = speechSynthesis.getVoices();
    if (!vs.length) return;
    this.voicesLoaded = true;
    const en = vs.filter((v) => v.lang.startsWith('en'));
    this.voiceObj = en.find((v) => /male|daniel|fred|david|george|alex/i.test(v.name)) ?? en[0] ?? null;
  }

  say(text: string): void {
    if (!this.enabled || !this.voice || typeof speechSynthesis === 'undefined') return;
    this.pickVoice();
    try {
      if (speechSynthesis.pending) speechSynthesis.cancel(); // never fall behind the action
      const u = new SpeechSynthesisUtterance(text.toLowerCase());
      if (this.voiceObj) u.voice = this.voiceObj;
      u.rate = 1.05;
      u.pitch = 0.55;
      u.volume = 0.9;
      speechSynthesis.speak(u);
    } catch { /* speech unavailable */ }
  }
}
