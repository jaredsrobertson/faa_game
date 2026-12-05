// In-match HUD: bars, feed, banner, scoreboard, hit feedback.

import type { DeathCause, PickupKind } from '../../../shared/src/sim';
import { MODE_NAMES } from '../../../shared/src/match';
import { TEAM_COLORS, TEAM_NAMES, faceColor } from '../../../shared/src/face';
import { iconUrl, SPECIAL_ICON, type IconName } from '../icons';
import type { GameSource } from '../game';
import { TUNING } from '../../../shared/src/tuning';
import { $, bannerEl, boardEl, buffsEl, deathEl, dmgDir, esc, fartBar, fartFill, feedEl, fmtTime, hex, hitEl, hpFill, lobbyBtn, matchBar, popsEl, put, ringWarn, roomEl, scoreEl, specIcon, specSlot, turdCd, turdSlot, width } from './dom';
import type { RenderPos } from '../game';
import { netOf } from './common';
import { st } from './state';

const rp2: RenderPos = { x: 0, y: 0, z: 0, yaw: 0 };
import { announcer, audio, input } from './stage';

lobbyBtn.addEventListener('click', () => input.pause());

($('turdicon') as HTMLImageElement).src = iconUrl('turd');

let shownSpecial = 0;

const PUNS: Record<DeathCause, string[]> = {
  gas: ['{k} crop-dusted {v}', '{k} gassed {v}', '{v} inhaled {k}\'s finest', '{k} dutch-ovened {v}', '{v} choked on {k}\'s cloud'],
  mega: ['{k} mega-blasted {v}', '{v} got thunderclapped by {k}', '{k} detonated on {v}'],
  pit: ['{k} sent {v} down the hole', '{v} took the plunge, courtesy of {k}'],
  fire: ['{k} lit {v} up', '{k} flambéed {v}', '{v} went up in {k}\'s flames', '{k} struck a match near {v}'],
  edge: ['{k} shoved {v} off the edge', '{k} showed {v} the door', '{v} got bounced out by {k}'],
  ring: ['{v} got trapped in the stench, thanks to {k}', '{k} herded {v} into the ring'],
  turd: ['{v} slipped on {k}\'s turd and fell in', '{k}\'s turd sent {v} down the hole', '{v} rode {k}\'s turd into the pit'],
};

const SOLO: Record<DeathCause, string[]> = {
  gas: ['{v} succumbed to the fumes'], mega: ['{v} blew up'],
  pit: ['{v} took the pit plunge', '{v} fell in. classic.'],
  fire: ['{v} played with matches', '{v} lit their own fart'],
  edge: ['{v} left the arena. permanently.', '{v} fell off the edge'],
  ring: ['{v} lingered in the stench ring', '{v} was out-smelled by the ring'],
  turd: ['{v} slipped into the pit'],
};

export const PICKUP_POP: Record<PickupKind, [IconName, string, string]> = {
  pill: ['pill', '+HP', '#c6f25a'], egg: ['egg', '+DMG', '#ff7a2e'], chili: ['chili', '+PWR', '#ff7a2e'],
  prune: ['prune', '+SPEED', '#c07aff'], fresh: ['fresh', 'GAS-PROOF', '#7affb0'], box: ['box', '?', '#fff1c4'],
};

export const SPECIAL_HELP = ['', 'MATCH — E to throw: ignites gas', 'POOP STORM — E to throw: they poop everywhere', 'ROCKET BUTT — E to throw: they fart out of control',
  'PLUNGER — E to throw: yanks them to you', 'CORK — E to throw: plugs their butt', 'WHOOPEE CUSHION — E to lob: a trap that launches'];

export const pun = (cause: DeathCause, k: string | null, v: string, roll: number) => {
  const list = k ? PUNS[cause] : SOLO[cause];
  return list[Math.floor(roll * list.length)].replace('{k}', k ?? '').replace('{v}', v);
};

// kill feed icons: a skull and what did it
const svg = (body: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${body}</svg>`;
const SKULL = svg('<path d="M12 2C6.5 2 3 5.6 3 10.3c0 2.7 1.3 4.6 3 5.7V20h3v-2h2v2h2v-2h2v2h3v-4c1.7-1.1 3-3 3-5.7C21 5.6 17.5 2 12 2z" fill="#fff1c4" stroke="#1a1026" stroke-width="1.6"/><circle cx="8.6" cy="10.5" r="2.3" fill="#1a1026"/><circle cx="15.4" cy="10.5" r="2.3" fill="#1a1026"/><path d="M12 13l-1.3 2.4h2.6z" fill="#1a1026"/>');
export const DEATH_ICON: Record<string, string> = {
  gas: SKULL + svg('<circle cx="8" cy="14" r="5" fill="#8fd628"/><circle cx="14" cy="10" r="6" fill="#a8e63c"/><circle cx="17" cy="16" r="4.5" fill="#8fd628"/>'),
  mega: SKULL + svg('<path d="M12 1l2.6 6.4L21 5l-3 6 5 3-6.6 1.4L17 22l-5-4.5L7 22l.6-6.6L1 14l5-3-3-6 6.4 2.4z" fill="#ff7a2e" stroke="#1a1026" stroke-width="1.2"/>'),
  fire: SKULL + svg('<path d="M12 2c1 4 6 6 6 12a6 6 0 01-12 0c0-3 2-5 2-5 0 2 1 3 2 3 0-4 2-7 2-10z" fill="#ff5a2e" stroke="#1a1026" stroke-width="1.2"/>'),
  turd: SKULL + svg('<path d="M5 20h14c2 0 2-3 0-3h-1c1.5 0 1.5-3 0-3h-1c1 0 1-3-1-3h-1c1-2 0-5-3-6 1 2-1 3-2 3H8c-2 0-2 3 0 3H7c-1.5 0-1.5 3 0 3H5c-2 0-2 3 0 3z" fill="#8a5a2a" stroke="#1a1026" stroke-width="1.2"/>'),
  pit: SKULL + svg('<path d="M12 22l-7-8h4V3h6v11h4z" fill="#7fb4ff" stroke="#1a1026" stroke-width="1.2"/>'),
  edge: SKULL + svg('<path d="M12 22l-7-8h4V3h6v11h4z" fill="#7fb4ff" stroke="#1a1026" stroke-width="1.2"/>'),
  ring: SKULL + svg('<circle cx="12" cy="12" r="8" fill="none" stroke="#8fd628" stroke-width="3"/>'),
};

export function feed(text: string, mine: boolean, icon = ''): void {
  const el = document.createElement('div');
  el.className = mine ? 'entry mine' : 'entry';
  if (icon) { el.innerHTML = `<span class="ico">${icon}</span>`; el.append(text); }
  else el.textContent = text;
  feedEl.prepend(el);
  while (feedEl.children.length > 6) feedEl.lastChild!.remove();
  setTimeout(() => el.classList.add('fade'), 4500);
  setTimeout(() => el.remove(), 5200);
}

// the big slammed word when you die (GASSED, SPACED, TOASTED...)
const stampEl = document.getElementById('stamp')!;
let stampTimer = 0;
export function stamp(text: string): void {
  stampEl.textContent = text;
  stampEl.classList.remove('on');
  void stampEl.offsetWidth; // restart the animation
  stampEl.classList.add('on');
  clearTimeout(stampTimer);
  stampTimer = window.setTimeout(() => stampEl.classList.remove('on'), 1700);
}

// banners queue up so multi-callouts (FIRST WHIFF + DOUBLE DUTCH) each get their moment
let bannerT = 0;
export const bannerQueue: { text: string; sub: string; secs: number }[] = [];

function showBanner(text: string, sub: string, secs: number): void {
  bannerEl.innerHTML = `${esc(text)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
  bannerEl.classList.add('on');
  bannerT = secs;
}

export function banner(text: string, secs = 2.2, sub = '', queue = false): void {
  if (queue && bannerT > 0.4) { if (bannerQueue.length < 4) bannerQueue.push({ text, sub, secs }); return; }
  showBanner(text, sub, secs);
}

let hitT = 0;

export function hitMarker(kill: boolean): void {
  hitEl.classList.toggle('kill', kill);
  hitEl.style.opacity = '1';
  hitEl.style.transform = `scale(${kill ? 1.5 : 1})`;
  hitT = kill ? 0.35 : 0.12;
}

export function pop(text: string, big = false): void {
  const el = document.createElement('div');
  el.className = big ? 'pop big' : 'pop';
  el.textContent = text;
  popsEl.append(el);
  setTimeout(() => el.remove(), 950);
}

let dmgTimer: ReturnType<typeof setTimeout> | null = null;

export function showDamageDir(s: GameSource): void {
  const me = s.players[s.me];
  const by = me.lastDamager;
  if (by < 0 || by === s.me || !s.players[by]) return;
  s.pos(by, rp2);
  const bearing = Math.atan2(rp2.x - me.phys.x, rp2.z - me.phys.z);
  const facing = Math.atan2(-Math.sin(input.yaw), -Math.cos(input.yaw));
  const rel = bearing - facing;
  dmgDir.style.transform = `rotate(${-rel}rad)`;
  dmgDir.classList.add('on');
  if (dmgTimer) clearTimeout(dmgTimer);
  dmgTimer = setTimeout(() => dmgDir.classList.remove('on'), 150);
}

let lastCount = -1;

export function updateHud(s: GameSource, dt: number): void {
  const me = s.players[s.me];
  const m = s.match, cfg = s.config;
  width(hpFill, me.hp);
  width(fartFill, me.bar);
  fartBar.classList.toggle('ready', me.bar >= 100);
  fartBar.classList.toggle('low', !me.farting && me.bar < TUNING.fart.minStart); // not enough to start one: let go and let it fill
  put(scoreEl, m.phase === 'warmup' ? '' : cfg.mode === 'lss' ? `ROUNDS ${m.roundWins[s.me] ?? 0} · KILLS ${me.kills}` : `KILLS ${me.kills} · DEATHS ${me.deaths}`);
  const net = netOf(s);
  if (net) {
    let humans = 0;
    for (const p of s.players) if (!p.gone && !p.isBot) humans++;
    put(roomEl, `room ${net.code} · ${humans} human${humans === 1 ? '' : 's'} · ${Math.round(net.rtt * 1000)} ms`);
  } else put(roomEl, '');

  // match bar
  const live = s.players.filter((p) => !p.gone);
  let bar = '';
  lobbyBtn.classList.toggle('hidden', !(net && !net.room.isPublic && m.phase === 'warmup' && input.active));
  if (m.phase === 'warmup') bar = net ? (net.room.isPublic ? '' : 'FREE PLAY · waiting for the host to start') : (s as { tutorial?: boolean }).tutorial ? 'TUTORIAL' : 'FREE PLAY';
  else if (m.phase === 'sudden') bar = `SUDDEN DEATH · ${fmtTime(m.t)}`;
  else if (m.phase === 'playing' || m.phase === 'countdown' || m.phase === 'roundEnd') {
    if (cfg.mode === 'tdm') {
      const mine = me.team >= 0 ? ` · you: <span class="${me.team ? 'blue' : 'red'}">${TEAM_NAMES[me.team]}</span>` : '';
      bar = `<span class="red">RED ${m.teamScore[0]}</span> — <span class="blue">${m.teamScore[1]} BLUE</span> · ${fmtTime(m.t)} · to ${cfg.killLimit}${mine}`;
    } else if (cfg.mode === 'lss') {
      const alive = live.filter((p) => p.alive).length;
      const last = m.round >= cfg.rounds || Math.max(0, ...m.roundWins) >= Math.ceil(cfg.rounds / 2); // (the match itself decides; this only words the wait)
      bar = m.phase === 'roundEnd' ? `ROUND ${m.round}/${cfg.rounds} OVER${last ? '' : ` · next round in ${Math.ceil(m.t)}`}`
        : `ROUND ${m.round}/${cfg.rounds} · ${fmtTime(m.phase === 'playing' ? m.t : cfg.timeLimit)} · ${alive} alive${m.ring > 0 ? ' · RING CLOSING' : ''}`;
    } else {
      const top = [...live].sort((a, b) => b.kills - a.kills)[0];
      bar = `${fmtTime(m.phase === 'playing' ? m.t : cfg.timeLimit)} · leader ${esc(top?.name ?? '-')} ${top?.kills ?? 0}/${cfg.killLimit}`;
    }
  }
  put(matchBar, bar, true);

  // countdown beeps
  if (m.phase === 'countdown') {
    const n = Math.ceil(m.t);
    // (last sphere standing opens each round with ROUND N: the digits wait for the last three seconds)
    if (n !== lastCount && n > 0 && n <= 3) { banner(String(n), 1); audio.beep(false); lastCount = n; announcer.reset(); announcer.count(n); }
  } else if (lastCount > 0) { audio.beep(true); lastCount = -1; }

  bannerT -= dt;
  if (bannerT <= 0) {
    const next = bannerQueue.shift();
    if (next) showBanner(next.text, next.sub, next.secs);
    else bannerEl.classList.remove('on');
  }
  hitT -= dt;
  if (hitT <= 0) hitEl.style.opacity = '0';

  // turd (Q) + special (E) slots
  const turdReady = me.turdCd <= 0;
  turdSlot.classList.toggle('ready', turdReady);
  turdSlot.classList.toggle('wait', !turdReady);
  put(turdCd, turdReady ? '' : String(Math.ceil(me.turdCd)));
  if (me.special !== shownSpecial) {
    shownSpecial = me.special;
    specSlot.classList.toggle('ready', me.special > 0);
    if (me.special > 0) specIcon.src = iconUrl(SPECIAL_ICON[me.special]);
  }

  put(buffsEl, (me.rocketT > 0 ? `<span class="buff chili">ROCKET BUTT ${Math.ceil(me.rocketT)}s</span>` : '')
    + (me.poopT > 0 ? `<span class="buff poop">POOP STORM ${Math.ceil(me.poopT)}s</span>` : '')
    + (me.eggT > 0 ? `<span class="buff egg">+DMG ${Math.ceil(me.eggT)}s</span>` : '')
    + (me.chiliT > 0 ? `<span class="buff chili">+PWR ${Math.ceil(me.chiliT)}s</span>` : '')
    + (me.pruneT > 0 ? `<span class="buff prune">+SPEED ${Math.ceil(me.pruneT)}s</span>` : '')
    + (me.freshT > 0 ? `<span class="buff fresh">GAS-PROOF ${Math.ceil(me.freshT)}s</span>` : '')
    + (me.corkT > 0 ? `<span class="buff poop">CORKED ${Math.ceil(me.corkT)}s</span>` : ''), true);

  const spectating = !me.alive && cfg.mode === 'lss' && m.phase !== 'warmup' && m.phase !== 'results';
  if (!me.alive && !spectating && m.phase !== 'results' && !me.gone) {
    deathEl.classList.remove('hidden');
    put(deathEl, `${esc(st.deathText || 'Spawning')}<br><small>respawning in ${Math.max(0, me.respawnT).toFixed(1)}</small>`, true);
  } else deathEl.classList.add('hidden');

  ringWarn.classList.toggle('on', m.ring > 0 && me.alive && Math.hypot(me.phys.x, me.phys.z) > m.ring);

  const showBoard = input.boardHeld;
  boardEl.classList.toggle('hidden', !showBoard);
  if (showBoard) {
    const lss = cfg.mode === 'lss';
    const rows = [...live].sort((a, b) => (lss ? (m.roundWins[b.id] ?? 0) - (m.roundWins[a.id] ?? 0) : 0) || b.kills - a.kills || a.deaths - b.deaths);
    put(boardEl, `<div class="row head"><span>${MODE_NAMES[cfg.mode]}</span><span>${lss ? 'RND' : ''}</span><span>K</span><span>D</span></div>` +
      rows.map((p) => {
        const color = p.team >= 0 ? TEAM_COLORS[p.team] : faceColor(s.faces[p.id]);
        const tag = p.isBot ? ' <em>bot</em>' : net?.dc[p.id] ? ' <em>reconnecting</em>' : '';
        return `<div class="row${p.id === s.me ? ' mine' : ''}${p.team >= 0 ? ` t${p.team}` : ''}"><span><i style="background:${hex(color)}"></i>${esc(p.name)}${tag}</span><span>${lss ? m.roundWins[p.id] ?? 0 : ''}</span><span>${p.kills}</span><span>${p.deaths}</span></div>`;
      }).join(''), true);
  }

  const next = document.getElementById('nextin');
  if (next) next.textContent = `${Math.ceil(m.t)}s`;
}

// highlight reel on / off (letterbox, scoreboard to the side)
export function showReel(on: boolean): void {
  document.body.classList.toggle('killcam', on);
  $('overlay').classList.toggle('reel', on);
  if (!on) { $('killcam').classList.add('hidden'); $('reelfade').style.opacity = '0'; }
}
