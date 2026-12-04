// Match rules on top of the sim: modes, phases, scoring, rounds, ring, results.
// Same code drives solo (browser) and online rooms (server).
import { TUNING } from './tuning';
import { spawnAll, resetStats, clearGas, type Sim, type SimEvent, type SimPlayer } from './sim';
import { ARENAS, CELL, type ArenaKind, type ArenaPick, type World } from './world';
import { TEAM_NAMES } from './face';

const MT = TUNING.match;
const RING = TUNING.ring;

export type Mode = 'ffa' | 'tdm' | 'lss';
export const MODES: Mode[] = ['ffa', 'tdm', 'lss'];
export const MODE_NAMES: Record<Mode, string> = {
  ffa: 'Free-for-all', tdm: 'Team deathmatch', lss: 'Last Sphere Standing',
};

export type Phase = 'warmup' | 'countdown' | 'playing' | 'sudden' | 'roundEnd' | 'results';
export const PHASES: Phase[] = ['warmup', 'countdown', 'playing', 'sudden', 'roundEnd', 'results'];

export interface MatchConfig {
  mode: Mode;
  killLimit: number;   // FFA: per player, TDM: per team
  timeLimit: number;   // s (LSS: per round)
  rounds: number;      // LSS best-of
  bots: number;
  difficulty: number;  // 0 easy, 1 normal, 2 hard
  maxPlayers: number;
  lowGravity: boolean; // mutator
  specials: boolean;   // ? boxes and special attacks
  hazards: boolean;    // fans, jump pads, slick floor (changes the arena)
  arena: ArenaPick;    // arena type, or random (changes the arena)
}

export const MODE_DEFAULTS: Record<Mode, Pick<MatchConfig, 'killLimit' | 'timeLimit' | 'rounds'>> = {
  ffa: { killLimit: 15, timeLimit: 180, rounds: 1 },
  tdm: { killLimit: 25, timeLimit: 180, rounds: 1 },
  lss: { killLimit: 0, timeLimit: 90, rounds: 5 },
};

export function defaultConfig(mode: Mode = 'ffa', bots = 5): MatchConfig {
  return { mode, ...MODE_DEFAULTS[mode], bots, difficulty: 1, maxPlayers: 10, lowGravity: false, specials: true, hazards: true, arena: 'random' };
}

const clampInt = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Math.round(typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN); // (never coerce objects: that can throw)
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};

export function sanitizeConfig(raw: unknown, base: MatchConfig): MatchConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode = MODES.includes(r.mode as Mode) ? (r.mode as Mode) : base.mode;
  const def = mode !== base.mode ? { ...base, ...MODE_DEFAULTS[mode] } : base;
  return {
    mode,
    killLimit: clampInt(r.killLimit ?? def.killLimit, 1, 100, def.killLimit),
    timeLimit: clampInt(r.timeLimit ?? def.timeLimit, 30, 1200, def.timeLimit),
    rounds: clampInt(r.rounds ?? def.rounds, 1, 9, def.rounds),
    bots: clampInt(r.bots ?? def.bots, 0, 9, def.bots),
    difficulty: clampInt(r.difficulty ?? def.difficulty, 0, 2, def.difficulty),
    maxPlayers: clampInt(r.maxPlayers ?? def.maxPlayers, 2, 10, def.maxPlayers),
    lowGravity: r.lowGravity === undefined ? !!def.lowGravity : !!r.lowGravity,
    specials: r.specials === undefined ? def.specials !== false : !!r.specials,
    hazards: r.hazards === undefined ? def.hazards !== false : !!r.hazards,
    arena: r.arena === 'random' || ARENAS.includes(r.arena as ArenaKind) ? (r.arena as ArenaPick) : def.arena ?? 'random',
  };
}

export interface Winner { kind: 'player' | 'team' | 'draw'; id: number; }

export interface ResultsRow {
  id: number; name: string; team: number; isBot: boolean;
  kills: number; deaths: number; dmg: number; bestStreak: number; pitKills: number; roundWins: number;
}

export interface Results {
  mode: Mode;
  winner: Winner;
  headline: string;
  mvp: number;
  rows: ResultsRow[];
  teamScore: number[];
  fun: { label: string; id: number; value: string }[];
}

// What a client needs to draw the HUD (sent in every snapshot online)
export interface MatchView {
  phase: Phase;
  t: number;            // seconds left in the current phase
  round: number;
  teamScore: number[];
  ring: number;
  roundWins: number[];
}

export function packMatch(m: MatchController): unknown[] {
  return [PHASES.indexOf(m.phase), Math.round(m.t * 10) / 10, m.round, m.teamScore, Math.round(m.sim.ring * 100) / 100, m.roundWins];
}

export function unpackMatch(a: unknown[], out: MatchView): void {
  out.phase = PHASES[Number(a[0])] ?? 'warmup';
  out.t = Number(a[1]);
  out.round = Number(a[2]);
  out.teamScore = (a[3] as number[]) ?? [0, 0];
  out.ring = Number(a[4]);
  out.roundWins = (a[5] as number[]) ?? [];
}

export const isLivePhase = (p: Phase): boolean => p === 'warmup' || p === 'playing' || p === 'sudden';

export const gravityScale = (cfg: MatchConfig): number => (cfg.lowGravity ? TUNING.mutators.lowGravity : 1);


export class MatchController implements MatchView {
  phase: Phase = 'warmup';
  t = 0;
  round = 0;
  teamScore = [0, 0];
  roundWins: number[] = [];
  results: Results | null = null;
  private elapsed = 0;
  private participants = new Set<number>();
  private ringAnnounced = false;

  constructor(readonly sim: Sim, public world: World, public config: MatchConfig) {
    this.applyMutators();
  }

  applyMutators(): void {
    this.sim.gscale = gravityScale(this.config);
    this.sim.specials = this.config.specials !== false;
  }

  get ring(): number { return this.sim.ring; }
  live(): boolean { return isLivePhase(this.phase); }

  private active(): SimPlayer[] { return this.sim.players.filter((p) => !p.gone); }
  private say(events: SimEvent[], text: string, key: string, n?: number, order?: number[]): void {
    events.push({ type: 'announce', id: -1, text, big: true, key, n, order });
  }

  // free play (lobby): respawns on, no scoring, no teams
  warmup(): void {
    this.phase = 'warmup';
    this.t = 0;
    this.results = null;
    this.sim.respawn = true;
    this.sim.ring = 0;
    this.applyMutators();
    for (const p of this.sim.players) { p.team = -1; resetStats(p); }
  }

  assignTeams(): void {
    const counts = [0, 0];
    const order = [...this.active().filter((p) => !p.isBot), ...this.active().filter((p) => p.isBot)];
    for (const p of order) {
      if (this.config.mode !== 'tdm') { p.team = -1; continue; }
      p.team = counts[0] <= counts[1] ? 0 : 1;
      counts[p.team]++;
    }
  }

  // late joiner: smaller team in TDM
  teamFor(p: SimPlayer): void {
    if (this.config.mode !== 'tdm' || this.phase === 'warmup') { p.team = -1; return; }
    const counts = [0, 0];
    for (const o of this.active()) if (o !== p && o.team >= 0) counts[o.team]++;
    p.team = counts[0] <= counts[1] ? 0 : 1;
  }

  start(events: SimEvent[]): void {
    const sim = this.sim;
    for (const p of sim.players) resetStats(p);
    this.assignTeams();
    sim.respawn = this.config.mode !== 'lss';
    sim.ring = 0;
    this.applyMutators();
    this.round = 1;
    this.teamScore = [0, 0];
    this.roundWins = sim.players.map(() => 0);
    this.results = null;
    this.beginRound(events);
  }

  private beginRound(events: SimEvent[]): void {
    clearGas(this.sim);
    for (const p of this.sim.players) p.turdCd = 0;
    this.sim.ring = 0;
    this.ringAnnounced = false;
    spawnAll(this.sim, this.world, events);
    this.participants = new Set(this.active().map((p) => p.id));
    this.phase = 'countdown';
    this.t = MT.countdown;
    if (this.config.mode === 'lss') { this.t += MT.roundIntro; this.say(events, `ROUND ${this.round}`, 'round', this.round); }
  }

  private roundsToWin(): number { return Math.ceil(this.config.rounds / 2); }

  update(dt: number, events: SimEvent[]): void {
    const cfg = this.config;
    // roundWins array grows with late joiners
    while (this.roundWins.length < this.sim.players.length) this.roundWins.push(0);

    switch (this.phase) {
      case 'warmup':
        return;

      case 'countdown':
        this.t -= dt;
        if (this.t <= 0) {
          this.phase = 'playing';
          this.t = cfg.timeLimit;
          this.elapsed = 0;
          this.say(events, 'FART!', 'start');
        }
        return;

      case 'playing':
      case 'sudden': {
        this.elapsed += dt;
        this.t -= dt;
        const deaths = events.filter((e): e is Extract<SimEvent, { type: 'death' }> => e.type === 'death');
        for (const e of deaths) {
          const k = e.by >= 0 ? this.sim.players[e.by] : undefined;
          const v = this.sim.players[e.id];
          if (k && k.team >= 0 && k.team !== v.team) this.teamScore[k.team]++;
        }

        if (this.phase === 'sudden') {
          const decisive = deaths.find((e) => e.by >= 0);
          if (decisive) {
            if (cfg.mode === 'tdm') return this.end(events, { kind: 'team', id: this.sim.players[decisive.by].team });
            // free-for-all: a kill only decides it once it leaves one player ahead (a kill by someone
            // who was behind doesn't hand them the match)
            const top = this.leaders((p) => p.kills);
            if (top.length === 1 || (top.length > 1 && top[0].kills > top[1].kills)) return this.end(events, { kind: 'player', id: top[0].id });
          }
          if (this.t <= 0) return this.end(events, { kind: 'draw', id: -1 });
          return;
        }

        if (cfg.mode === 'ffa') {
          const top = this.leaders((p) => p.kills);
          if (top.length && top[0].kills >= cfg.killLimit) return this.end(events, { kind: 'player', id: top[0].id });
        } else if (cfg.mode === 'tdm') {
          for (const team of [0, 1]) {
            if (this.teamScore[team] >= cfg.killLimit) return this.end(events, { kind: 'team', id: team });
          }
        } else {
          this.updateRing(events);
          const alive = this.active().filter((p) => p.alive && this.participants.has(p.id));
          if (this.participants.size >= 2 && alive.length <= 1) return this.roundOver(events, alive[0]?.id ?? -1);
        }

        if (this.t <= 0) {
          if (cfg.mode === 'lss') {
            const alive = this.active().filter((p) => p.alive && this.participants.has(p.id));
            alive.sort((a, b) => b.hp - a.hp);
            const w = alive.length && (alive.length === 1 || alive[0].hp > alive[1].hp) ? alive[0].id : -1;
            return this.roundOver(events, w);
          }
          const tied = cfg.mode === 'tdm'
            ? this.teamScore[0] === this.teamScore[1]
            : (() => { const top = this.leaders((p) => p.kills); return top.length > 1 && top[0].kills === top[1].kills; })();
          if (tied) {
            this.phase = 'sudden';
            this.t = MT.sudden;
            this.say(events, cfg.mode === 'tdm' ? 'SUDDEN DEATH — next kill wins' : 'SUDDEN DEATH — first to take the lead wins', 'sudden');
            return;
          }
          if (cfg.mode === 'tdm') return this.end(events, { kind: 'team', id: this.teamScore[0] > this.teamScore[1] ? 0 : 1 });
          return this.end(events, { kind: 'player', id: this.leaders((p) => p.kills)[0]?.id ?? -1 });
        }
        return;
      }

      case 'roundEnd':
        this.t -= dt;
        if (this.t <= 0) {
          const need = this.roundsToWin();
          const best = Math.max(0, ...this.roundWins);
          if (best >= need || this.round >= cfg.rounds) {
            const top = this.leaders((p) => this.roundWins[p.id] * 1000 + p.kills);
            return this.end(events, top.length ? { kind: 'player', id: top[0].id } : { kind: 'draw', id: -1 });
          }
          this.round++;
          this.beginRound(events);
        }
        return;

      case 'results':
        this.t = Math.max(0, this.t - dt);
        return;
    }
  }

  // a seat changed hands (a player left, someone else took the slot): the newcomer starts from nothing
  seatReset(id: number): void {
    if (id < this.roundWins.length) this.roundWins[id] = 0;
  }

  private updateRing(events: SimEvent[]): void {
    if (this.elapsed < RING.startAt) return;
    const g = this.world.grid;
    const half = g ? (g.n * CELL) / 2 : 30;
    const r0 = half * Math.SQRT2;
    const k = Math.min(1, (this.elapsed - RING.startAt) / RING.shrinkTime);
    this.sim.ring = r0 + (RING.minR - r0) * k;
    if (!this.ringAnnounced) { this.ringAnnounced = true; this.say(events, 'THE STENCH RING IS CLOSING', 'ring'); }
  }

  private roundOver(events: SimEvent[], winner: number): void {
    this.sim.ring = 0;
    if (winner >= 0) {
      this.roundWins[winner] = (this.roundWins[winner] ?? 0) + 1;
      this.say(events, `${this.sim.players[winner].name} wins round ${this.round}`, 'roundwin', winner);
    } else {
      this.say(events, `Round ${this.round}: nobody survived`, 'roundnone');
    }
    this.phase = 'roundEnd';
    this.t = MT.roundEnd;
  }

  private leaders(score: (p: SimPlayer) => number): SimPlayer[] {
    return this.active().sort((a, b) => score(b) - score(a) || b.dmgDealt - a.dmgDealt);
  }

  private end(events: SimEvent[], winner: Winner): void {
    const sim = this.sim;
    sim.ring = 0;
    const act = this.active();
    const rows: ResultsRow[] = act.map((p) => ({
      id: p.id, name: p.name, team: p.team, isBot: p.isBot,
      kills: p.kills, deaths: p.deaths, dmg: Math.round(p.dmgDealt),
      bestStreak: p.bestStreak, pitKills: p.pitKills, roundWins: this.roundWins[p.id] ?? 0,
    }));
    rows.sort((a, b) => b.roundWins - a.roundWins || b.kills - a.kills || a.deaths - b.deaths || b.dmg - a.dmg);
    const mvp = [...rows].sort((a, b) => b.kills - a.kills || b.dmg - a.dmg)[0]?.id ?? -1;

    let headline: string;
    if (winner.kind === 'draw') headline = 'DRAW';
    else if (winner.kind === 'team') headline = `${TEAM_NAMES[winner.id] ?? '?'} TEAM WINS`;
    else headline = `${sim.players[winner.id]?.name ?? '?'} WINS`;

    const fun: Results['fun'] = [];
    const best = (f: (r: ResultsRow) => number) => [...rows].sort((a, b) => f(b) - f(a))[0];
    const streak = best((r) => r.bestStreak);
    if (streak && streak.bestStreak >= 2) fun.push({ label: 'Longest crop-dust streak', id: streak.id, value: `${streak.bestStreak} kills` });
    const pit = best((r) => r.pitKills);
    if (pit && pit.pitKills > 0) fun.push({ label: 'Pusher', id: pit.id, value: `${pit.pitKills} pit / edge kill${pit.pitKills > 1 ? 's' : ''}` });
    const dmg = best((r) => r.dmg);
    if (dmg && dmg.dmg > 0) fun.push({ label: 'Most gas delivered', id: dmg.id, value: `${dmg.dmg} damage` });

    this.results = { mode: this.config.mode, winner, headline, mvp, rows, teamScore: [...this.teamScore], fun };
    this.phase = 'results';
    this.t = MT.results;
    if (winner.kind === 'player') { // final standings, winner first, so each client can call its own place
      this.say(events, headline, 'win', winner.id, [winner.id, ...rows.filter((r) => r.id !== winner.id).map((r) => r.id)]);
    } else this.say(events, headline, winner.kind === 'draw' ? 'draw' : 'teamwin', winner.id);
  }
}
