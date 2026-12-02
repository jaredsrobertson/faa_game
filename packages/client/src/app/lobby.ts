// Online lobby and the results screen.

import { MODE_NAMES, type Mode, type MatchConfig, type Results } from '../../../shared/src/match';
import { TEAM_COLORS, faceColor } from '../../../shared/src/face';
import { NetGame } from '../net';
import { st } from './state';
import { esc, hex, lobbyEl, resultsEl } from './dom';
import { netOf, refreshMenu } from './menus';
import { src } from './session';
import { configHtml, configPatch, leaveOnline, rulesText, startSolo, toTitle } from './setup';
import { input } from './stage';
import { Lineup } from '../lineup';

// ---------- lobby (private online rooms) ----------
export const KILL_STEPS: Record<Mode, number[]> = {
  ffa: [5, 10, 15, 20, 25, 30, 40, 50], tdm: [10, 20, 30, 40, 50, 60, 80, 100], lss: [0],
};

export const TIME_STEPS = [60, 90, 120, 180, 240, 300, 360, 480, 600, 900];
export const ROUND_STEPS = [1, 3, 5, 7, 9];

export const step = (list: number[], v: number, d: number) => {
  let i = list.findIndex((x) => x >= v);
  if (i < 0) i = list.length - 1;
  return list[Math.max(0, Math.min(list.length - 1, i + d))];
};

const CROWN = '<svg class="crown" viewBox="0 0 64 48" aria-label="host"><path d="M6 42 2 12l16 12L32 4l14 20 16-12-4 30z" fill="#ffd23a" stroke="#1a1026" stroke-width="5" stroke-linejoin="round"/></svg>';
let lobbyKey = '';
const lineup = new Lineup();

// the live characters over the cards: call every frame (on = the lobby is the panel showing)
export function lobbyFrame(net: NetGame | null, on: boolean, dt: number, t: number): void {
  const canvas = on && net ? document.getElementById('lineup') as HTMLCanvasElement | null : null;
  if (!canvas || !net) { lineup.clear(); st.lobbyFart = false; return; }
  const players = net.players.filter((p) => !p.gone && !p.isBot).map((p) => ({ id: p.id, face: net.faces[p.id], farting: p.id === net.me ? st.lobbyFart : p.farting && p.alive })); // (mine: straight from the mouse, no round trip)
  lineup.frame(canvas, lobbyEl.querySelectorAll<HTMLElement>('.pcard'), players, dt, t);
}

export function renderLobby(net: NetGame, force = false): void {
  const room = net.room, cfg = room.config;
  const host = room.host === net.me;
  const live = net.players.filter((p) => !p.gone);
  const key = JSON.stringify([room, live.map((p) => [p.id, p.name, p.isBot, net.dc[p.id], net.faces[p.id]]), net.me]);
  if (!force && key === lobbyKey) return;
  lobbyKey = key;
  const humans = live.filter((p) => !p.isBot);
  const readyCount = humans.filter((p) => room.ready.includes(p.id) || p.id === room.host).length;
  // the line-up: every human as their character. One row up to 5, two rows beyond that; cards shrink to fit.
  const cols = humans.length <= 5 ? humans.length : Math.ceil(humans.length / 2);
  const size = humans.length <= 5 ? 150 : 76; // the line-up's area is a fixed height: one big row or two small ones
  const cards = humans.map((p) => {
    const host = p.id === room.host;
    const ready = host || room.ready.includes(p.id);
    const mark = host ? CROWN : ready ? '<span class="chk" title="ready">&#10003;</span>' : '';
    return `<div class="pcard${p.id === net.me ? ' me' : ''}${ready ? ' rdy' : ''}${net.dc[p.id] ? ' dc' : ''}" data-id="${p.id}" title="${host ? 'host' : ready ? 'ready' : 'not ready'}">${mark}<b>${esc(p.name)}</b></div>`;
  }).join('');
  const bots = Math.max(0, Math.min(cfg.bots, cfg.maxPlayers - humans.length)); // they join when the match starts
  const cfgHtml = configHtml(cfg, { modes: ['ffa', 'tdm', 'lss'], sel: cfg.mode, editable: host, online: true, compact: true });
  const waiting = humans.length - readyCount;
  const meReady = room.ready.includes(net.me);
  lobbyEl.innerHTML = `
    <div class="row roomrow">ROOM <span id="roomcode">${esc(net.code)}</span> <button data-act="copy">COPY INVITE LINK</button></div>
    <div class="panel wide">
      <canvas id="lineup"></canvas>
      <div class="pstage" style="--cols:${cols};--ps:${size}px">${cards}</div>
      <div class="label">${humans.length} player${humans.length === 1 ? '' : 's'}${bots ? ` + ${bots} bot${bots === 1 ? '' : 's'} at the start` : ''} &middot; ${rulesText(cfg)}${host ? '' : ' &middot; the host decides'}</div>
      ${cfgHtml}
    </div>
    <div class="row actions">
      ${host ? `<button class="primary" data-act="start"${waiting ? ' disabled' : ''}>${waiting ? `WAITING FOR PLAYERS (${readyCount}/${humans.length} ready)` : 'START MATCH'}</button>`
        : `<button class="${meReady ? 'on' : 'primary'}" data-act="ready">${meReady ? 'READY ✓' : 'READY UP'}</button>`}
      <button data-act="warm">FREE PLAY</button><button data-act="settings">OPTIONS</button><button data-act="leave">LEAVE</button>
    </div>`;
}

lobbyEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
  const net = netOf(src);
  if (!b || !net || b.disabled) return;
  const act = b.dataset.act ?? '';
  const cfg = net.room.config;
  const [k] = act.split(':');
  const patch = (p: Partial<MatchConfig>) => net.send({ t: 'config', config: p });
  switch (k) {
    case 'copy': navigator.clipboard?.writeText(`${location.origin}${location.pathname}?room=${net.code}`).catch(() => { /* blocked */ }); b.textContent = 'LINK COPIED'; return;
    case 'ready': net.send({ t: 'ready', v: !net.room.ready.includes(net.me) }); return;
    case 'start': net.send({ t: 'start' }); input.start(); return;
    case 'warm': // roam the arena while waiting: counts as ready
      if (net.room.host !== net.me && !net.room.ready.includes(net.me)) net.send({ t: 'ready', v: true });
      input.start();
      return;
    case 'settings': st.sub = 'settingspanel'; refreshMenu(); return;
    case 'leave': leaveOnline(); return;
    case 'newmap': net.send({ t: 'newmap' }); return;
  }
  const p = configPatch(cfg, act, 0);
  if (p) patch(p);
});

// ---------- results ----------
let resultsKey = '';
export function renderResults(r: Results): void {
  const s = src!;
  const net = netOf(s);
  // (re)draw when the results or the rematch votes change
  const humans = net ? s.players.filter((p) => !p.isBot && !p.gone).length : 0;
  const votes = net ? net.room.ready.length : 0;
  const key = `${votes}/${humans}/${net?.room.host ?? -1}`;
  if (r === st.lastResults && key === resultsKey && resultsEl.innerHTML) return;
  st.lastResults = r;
  resultsKey = key;
  const name = (id: number) => esc(s.players[id]?.name ?? '?');
  const lss = r.mode === 'lss';
  const rows = r.rows.map((x) => `<div class="row${x.id === s.me ? ' mine' : ''}${x.team >= 0 ? ` t${x.team}` : ''}">
      <span><i style="background:${hex(x.team >= 0 ? TEAM_COLORS[x.team] : faceColor(s.faces[x.id]))}"></i>${esc(x.name)}${x.isBot ? ' <em>bot</em>' : ''}${x.id === r.mvp ? ' <b class="mvp">MVP</b>' : ''}</span>
      <span>${lss ? x.roundWins : x.kills}</span><span>${lss ? x.kills : x.deaths}</span><span>${x.dmg}</span><span>${x.bestStreak}</span></div>`).join('');
  const teamLine = r.mode === 'tdm' ? `<div class="teams"><span class="red">RED ${r.teamScore[0]}</span> &mdash; <span class="blue">${r.teamScore[1]} BLUE</span></div>` : '';
  const fun = r.fun.map((f) => `<div>${esc(f.label)}: <b>${name(f.id)}</b> (${esc(f.value)})</div>`).join('');
  let buttons: string;
  if (!net) buttons = '<button class="primary" data-res="again">PLAY AGAIN</button><button data-res="menu">QUIT TO TITLE</button>';
  else if (net.room.isPublic) buttons = '<span class="dimtext">next arena in <b id="nextin"></b></span><button data-res="leave">LEAVE</button>';
  else {
    const tally = votes > 0 ? ` <small>${votes}/${humans}</small>` : '';
    const voted = net.room.ready.includes(net.me);
    buttons = net.room.host === net.me
      ? `<button class="primary" data-res="rematch">REMATCH${tally}</button><button data-res="lobby">BACK TO LOBBY</button><button data-res="leave">LEAVE</button>`
      : `<button class="primary${voted ? ' on' : ''}" data-res="vote">${voted ? 'REMATCH ✓' : 'REMATCH'}${tally}</button><button data-res="leave">LEAVE</button>`;
  }
  resultsEl.innerHTML = `
    <h1>${esc(r.headline)}</h1>
    ${teamLine}
    <div class="board"><div class="row head"><span>${MODE_NAMES[r.mode]}</span><span>${lss ? 'RNDS' : 'K'}</span><span>${lss ? 'K' : 'D'}</span><span>DMG</span><span>STRK</span></div>${rows}</div>
    <div class="fun">${fun}</div>
    <div class="row actions">${buttons}</div>`;
}
resultsEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const act = b?.dataset.res;
  const net = netOf(src);
  if (!act) return;
  if (act === 'again') startSolo();
  else if (act === 'menu') toTitle();
  else if (act === 'leave') leaveOnline();
  else if (act === 'rematch' && net) { net.send({ t: 'rematch' }); input.start(); }
  else if (act === 'vote' && net) net.send({ t: 'ready', v: !net.room.ready.includes(net.me) }); // host starts it, or more than half voting does
  else if (act === 'lobby' && net) net.send({ t: 'lobby' });
});
