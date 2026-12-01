// Online lobby and the results screen.

import { MODE_NAMES, type Mode, type MatchConfig, type Results } from '../../../shared/src/match';
import { TEAM_COLORS, faceColor } from '../../../shared/src/face';
import { NetGame } from '../net';
import { st } from './state';
import { $, esc, hex, lobbyEl, resultsEl } from './dom';
import { netOf, refreshMenu } from './menus';
import { src } from './session';
import { configHtml, configPatch, leaveOnline, startSolo, toTitle } from './setup';
import { input, settings } from './stage';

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

let lobbyKey = '';

export function renderLobby(net: NetGame, force = false): void {
  const room = net.room, cfg = room.config;
  const host = room.host === net.me;
  const live = net.players.filter((p) => !p.gone);
  const key = JSON.stringify([room, live.map((p) => [p.id, p.name, p.isBot, net.dc[p.id]]), net.me]);
  if (!force && key === lobbyKey) return;
  lobbyKey = key;
  const humans = live.filter((p) => !p.isBot);
  const readyCount = humans.filter((p) => room.ready.includes(p.id) || p.id === room.host).length;
  const rows = live.map((p) => {
    const tags = [
      p.id === room.host ? '<span class="tag host">HOST</span>' : '',
      p.isBot ? '<span class="tag">BOT</span>' : room.ready.includes(p.id) ? '<span class="tag ready">READY</span>' : '',
      net.dc[p.id] ? '<span class="tag dc">RECONNECTING</span>' : '',
      p.id === net.me ? '<span class="tag">YOU</span>' : '',
    ].join(' ');
    return `<div class="prow"><i style="background:${hex(faceColor(net.faces[p.id]))}"></i>${esc(p.name)} ${tags}</div>`;
  }).join('');
  const cfgHtml = configHtml(cfg, { modes: ['ffa', 'tdm', 'lss'], sel: cfg.mode, editable: host, online: true });
  const waiting = humans.length - readyCount;
  const meReady = room.ready.includes(net.me);
  lobbyEl.innerHTML = `
    <div class="row">ROOM <span id="roomcode">${esc(net.code)}</span> <button class="small" data-act="copy">COPY INVITE LINK</button></div>
    <div style="opacity:.7;font-size:12px">friends open the link or type the code &middot; free play in the arena while you wait</div>
    <div class="lobbycols">
      <div><div class="label">players (${live.length}/${cfg.maxPlayers})</div><div class="plist">${rows}</div></div>
      <div><div class="label">match${host ? '' : ' (host decides)'}</div>${cfgHtml}</div>
    </div>
    <div class="row">
      ${host ? `<button class="primary" data-act="start"${waiting ? ' disabled' : ''}>${waiting ? `WAITING FOR PLAYERS (${readyCount}/${humans.length} ready)` : 'START MATCH'}</button>`
        : `<button class="${meReady ? 'on' : 'primary'}" data-act="ready">${meReady ? 'READY ✓' : 'READY UP'}</button>`}
      <button data-act="warm">FREE PLAY</button><button data-act="settings">OPTIONS</button><button data-act="leave">LEAVE</button>
    </div>
    <div style="opacity:.6;font-size:12px">press ENTER to chat</div>`;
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
export function renderResults(r: Results): void {
  if (r === st.lastResults && resultsEl.innerHTML) return;
  st.lastResults = r;
  const s = src!;
  const net = netOf(s);
  const name = (id: number) => esc(s.players[id]?.name ?? '?');
  const lss = r.mode === 'lss';
  const rows = r.rows.map((x) => `<div class="row${x.id === s.me ? ' mine' : ''}${x.team >= 0 ? ` t${x.team}` : ''}">
      <span><i style="background:${hex(x.team >= 0 ? TEAM_COLORS[x.team] : faceColor(s.faces[x.id]))}"></i>${esc(x.name)}${x.isBot ? ' <em>bot</em>' : ''}${x.id === r.mvp ? ' <b class="mvp">MVP</b>' : ''}</span>
      <span>${lss ? x.roundWins : x.kills}</span><span>${lss ? x.kills : x.deaths}</span><span>${x.dmg}</span><span>${x.bestStreak}</span></div>`).join('');
  const teamLine = r.mode === 'tdm' ? `<div style="font-size:18px"><span style="color:#ff8070">RED ${r.teamScore[0]}</span> &mdash; <span style="color:#7fb0ff">${r.teamScore[1]} BLUE</span></div>` : '';
  const fun = r.fun.map((f) => `<div>${esc(f.label)}: <b>${name(f.id)}</b> (${esc(f.value)})</div>`).join('');
  let buttons: string;
  if (!net) buttons = '<button class="primary" data-res="again">PLAY AGAIN</button><button data-res="menu">QUIT TO TITLE</button>';
  else if (net.room.isPublic) buttons = '<span style="opacity:.8">next arena in <b id="nextin"></b></span><button data-res="leave">LEAVE</button>';
  else if (net.room.host === net.me) buttons = '<button class="primary" data-res="rematch">REMATCH (new arena)</button><button data-res="lobby">BACK TO LOBBY</button><button data-res="leave">LEAVE</button>';
  else buttons = '<span style="opacity:.8">waiting for the host…</span><button data-res="leave">LEAVE</button>';
  resultsEl.innerHTML = `
    <h1 style="color:var(--gold)">${esc(r.headline)}</h1>
    ${teamLine}
    <div class="board"><div class="row head"><span>${MODE_NAMES[r.mode]}</span><span>${lss ? 'RNDS' : 'K'}</span><span>${lss ? 'K' : 'D'}</span><span>DMG</span><span>STRK</span></div>${rows}</div>
    <div class="fun">${fun}</div>
    <div class="row">${buttons}</div>
    <div style="opacity:.5;font-size:11px">arena #${s.seed}</div>`;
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
  else if (act === 'lobby' && net) net.send({ t: 'lobby' });
});
