// Match setup (shared by the solo screen and the online lobby), starting solo / online games.

import { MODE_DEFAULTS, type Mode, type MatchConfig } from '../../../shared/src/match';
import type { JoinMsg } from '../../../shared/src/protocol';
import { ARENAS, ARENA_NAMES, type ArenaPick } from '../../../shared/src/world';
import { SoloGame } from '../solo';
import { NetGame, type SocketLike } from '../net';
import { st } from './state';
import { $, fmtTime, menuStatus, session, store } from './dom';
import { KILL_STEPS, ROUND_STEPS, TIME_STEPS, step } from './lobby';
import { netOf, playerName, refreshMenu } from './menus';
import { setSource, solo, src } from './session';
import { codeEl, creator, input, nameEl } from './stage';

const saveSolo = () => store.set('faa.solo', JSON.stringify(solo));

// ---------- match setup module (shared by the solo screen and the online lobby) ----------
const MODE_INFO: Record<string, { name: string; blurb: string }> = {
  free: { name: 'FREE PLAY', blurb: 'No score, no clock, no pressure. Explore the arena, practice bunny hops and fart boosts, find the gaps in the fence. Bring bots if you want something to gas.' },
  ffa: { name: 'FREE-FOR-ALL', blurb: 'Every sphere for itself. If it moves, gas it. First to the kill limit wins, or whoever has stunk up the most when the clock runs out.' },
  tdm: { name: 'TEAMS', blurb: 'Red versus Blue. Your team\'s gas can\'t hurt you, so crop-dust in formation. First team to the kill limit takes it.' },
  lss: { name: 'LAST SPHERE STANDING', blurb: 'One life per round, no respawns. A ring of stench closes in until a single sphere is left breathing. Win the most rounds.' },
};

export const rulesText = (cfg: MatchConfig): string => (cfg.mode === 'lss' ? `best of ${cfg.rounds} · ${fmtTime(cfg.timeLimit)} rounds`
  : `${cfg.mode === 'tdm' ? 'team ' : ''}first to ${cfg.killLimit} · ${fmtTime(cfg.timeLimit)}`);

// compact (the lobby): the modes in one row, no description box
export function configHtml(cfg: MatchConfig, o: { modes: string[]; sel: string; editable: boolean; online: boolean; compact?: boolean }): string {
  const dis = o.editable ? '' : ' disabled';
  const btn = (act: string, label: string, on = false) => `<button class="${on ? 'on' : ''}" data-act="${act}"${dis}>${label}</button>`;
  const stepper = (k: string, label: string, value: string) =>
    `<div class="line"><span>${label}</span><span>${btn(`${k}:-1`, '&minus;')} <span class="num">${value}</span> ${btn(`${k}:1`, '+')}</span></div>`;
  const free = o.sel === 'free';
  const info = MODE_INFO[o.sel];
  const rules = free ? 'no limits' : rulesText(cfg);
  const line = (label: string, control: string) => `<div class="line"><span>${label}</span><span>${control}</span></div>`;
  const toggle = (k: string, label: string, on: boolean) => line(label, btn(k, on ? 'ON' : 'OFF', on));
  const blank = '<div class="line"></div>'; // free play has no limits: keep the rows' space so the panel never changes size
  const modes = `<div class="modes${o.compact ? ' inline' : ''}">${o.modes.map((m) => `<button class="${m === o.sel ? 'on' : ''}" data-act="mode:${m}"${dis}>${MODE_INFO[m].name}</button>`).join('')}</div>`;
  return `<div class="cfg">
    ${o.compact ? modes : `<div class="modepick">${modes}<div class="modeinfo"><b>${info.name}</b><p>${info.blurb}</p><small>${rules}</small></div></div>`}
    <div class="opts">
      <div>
        <div class="label">match</div>
        ${stepper('bots', 'Bots', String(cfg.bots))}
        ${line('Bot skill', ['EASY', 'NORMAL', 'HARD'].map((n, i) => btn(`diff:${i}`, n, cfg.difficulty === i)).join(' '))}
        ${o.online ? stepper('maxp', 'Max players', String(cfg.maxPlayers)) : ''}
        ${free ? blank : cfg.mode === 'lss' ? stepper('rounds', 'Best of', String(cfg.rounds)) : stepper('kills', cfg.mode === 'tdm' ? 'Team kill limit' : 'Kill limit', String(cfg.killLimit))}
        ${free ? blank : stepper('time', cfg.mode === 'lss' ? 'Round time' : 'Time limit', fmtTime(cfg.timeLimit))}
      </div>
      <div>
        <div class="label">arena</div>
        ${stepper('arena', 'Arena', ARENA_NAMES[cfg.arena ?? 'random'])}
        ${toggle('specials', 'Special attacks', cfg.specials !== false)}
        ${toggle('hazards', 'Hazards <small>fans, pads, slick</small>', cfg.hazards !== false)}
        ${toggle('lowgrav', 'Low gravity', cfg.lowGravity)}
        ${o.online && o.editable ? line('Layout', '<button data-act="newmap">NEW ARENA</button>') : ''}
      </div>
    </div>
  </div>`;
}

// a click in the module -> the config change it means (null: not a config button)
export function configPatch(cfg: MatchConfig, act: string, minBots: number): Partial<MatchConfig> | null {
  const [k, v] = act.split(':');
  const d = Number(v);
  switch (k) {
    case 'mode': return v === 'free' ? null : { mode: v as Mode, ...(v !== cfg.mode ? MODE_DEFAULTS[v as Mode] : {}) };
    case 'kills': return { killLimit: step(KILL_STEPS[cfg.mode], cfg.killLimit, d) };
    case 'time': return { timeLimit: step(TIME_STEPS, cfg.timeLimit, d) };
    case 'rounds': return { rounds: step(ROUND_STEPS, cfg.rounds, d) };
    case 'maxp': return { maxPlayers: Math.max(2, Math.min(10, cfg.maxPlayers + d)) };
    case 'bots': return { bots: Math.max(minBots, Math.min(9, cfg.bots + d)) };
    case 'diff': return { difficulty: d };
    case 'lowgrav': return { lowGravity: !cfg.lowGravity };
    case 'specials': return { specials: cfg.specials === false };
    case 'hazards': return { hazards: cfg.hazards === false };
    case 'arena': {
      const picks: ArenaPick[] = ['random', ...ARENAS];
      const k2 = picks.indexOf(cfg.arena ?? 'random');
      return { arena: picks[(k2 + d + picks.length) % picks.length] };
    }
  }
  return null;
}

// solo: free play keeps its own bot count (default 0)
const freePlay = (() => {
  try { return { on: false, bots: 0, ...JSON.parse(store.get('faa.free') ?? '{}') } as { on: boolean; bots: number }; } catch { return { on: false, bots: 0 }; }
})();

const soloCfg = (): MatchConfig => ({ ...solo, bots: freePlay.on ? freePlay.bots : Math.max(1, solo.bots) });

export function renderSolo(): void {
  $('solocfg').innerHTML = configHtml(soloCfg(), { modes: ['free', 'ffa', 'tdm', 'lss'], sel: freePlay.on ? 'free' : solo.mode, editable: true, online: false });
}
$('solocfg').addEventListener('click', (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
  if (!act) return;
  if (act.startsWith('mode:')) freePlay.on = act === 'mode:free';
  const p = configPatch(soloCfg(), act, freePlay.on ? 0 : 1);
  if (p) {
    if (freePlay.on && p.bots !== undefined) { freePlay.bots = p.bots; delete p.bots; }
    Object.assign(solo, p);
  }
  saveSolo();
  store.set('faa.free', JSON.stringify(freePlay));
  renderSolo();
});

export function startSolo(): void {
  st.seed = (Math.random() * 1e9) | 0;
  setSource(new SoloGame(st.seed, soloCfg(), playerName(), creator.face, freePlay.on));
  input.start();
}

// the tutorial: a small quiet arena, one easy bot that starts out as a practice dummy
export function startTutorial(): void {
  st.seed = (Math.random() * 1e9) | 0;
  const cfg: MatchConfig = { ...solo, mode: 'ffa', bots: 1, difficulty: 0, hazards: false, specials: true, lowGravity: false, arena: 'flat' };
  setSource(new SoloGame(st.seed, cfg, playerName(), creator.face, true, true));
  input.start();
}

export function toTitle(): void {
  st.sub = null;
  st.screen = 'titlemenu';
  setSource(null);
  input.pause();
  refreshMenu();
}
$('startsolo').addEventListener('click', startSolo);
$('restart').addEventListener('click', () => (src instanceof SoloGame && src.tutorial ? startTutorial() : startSolo()));
$('resume').addEventListener('click', () => input.start());
$('quittitle').addEventListener('click', toTitle);

function goOnline(req: JoinMsg, play: boolean): void {
  store.set('faa.name', nameEl.value);
  menuStatus.textContent = '';
  if (location.protocol !== 'http:' && location.protocol !== 'https:') {
    menuStatus.textContent = 'online play needs the game server — run it with npm start';
    return;
  }
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const connect = (): SocketLike => {
    try { return new WebSocket(url) as unknown as SocketLike; } catch {
      // CSP or bad URL: a socket that fails immediately
      const dead: SocketLike = { readyState: 3, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
      setTimeout(() => dead.onerror?.(undefined as never), 0);
      return dead;
    }
  };
  st.screen = 'multiplayer';
  setSource(new NetGame(connect, req));
  if (play) input.start();
  else refreshMenu();
}
$('quick').addEventListener('click', () => goOnline({ t: 'quick', name: playerName(), face: creator.face }, true));
$('create').addEventListener('click', () => goOnline({ t: 'create', name: playerName(), face: creator.face, bots: 0 }, false));
$('join').addEventListener('click', () => {
  const code = codeEl.value.trim().toUpperCase();
  if (code.length !== 5) { menuStatus.textContent = 'room codes are 5 letters'; return; }
  goOnline({ t: 'join', name: playerName(), face: creator.face, code }, false);
});
codeEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join').click(); });
$('rejoin').addEventListener('click', () => {
  const s = session.get();
  if (s) goOnline({ t: 'rejoin', code: s.code, token: s.token }, true);
});
$('netresume').addEventListener('click', () => input.start());
$('leave').addEventListener('click', leaveOnline);

export function leaveOnline(): void {
  const net = netOf(src);
  if (net) net.leave();
  session.clear();
  st.sub = null;
  st.screen = 'multiplayer';
  setSource(null);
  input.pause();
  refreshMenu();
}
