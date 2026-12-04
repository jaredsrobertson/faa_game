// Which menu panel is showing, and moving between them.
// Title flow (black): title -> new game -> solo setup | multiplayer; creator, options, exit.
// In game (translucent): pause (solo), net menu / lobby (online), results.

import { keyName } from '../settings';
import { TUNING } from '../../../shared/src/tuning';
import { SoloGame } from '../solo';
import { netAlive, netOf, onRefreshMenu, playerName } from './common';
import { randomName } from '../names';
import { st, type Screen, type SubPanel } from './state';
import { $, chatInput, hintEl, lookBadge, menuStatus, overlay, seedEl, session, store } from './dom';
import { renderLobby, renderResults } from './lobby';
import { src } from './session';
import { renderSolo, startTutorial } from './setup';
import { audio, creator, input, music, nameEl, title } from './stage';

// everyone has a name: nameless players get a generated one (kept, and theirs to change)
const setName = (n: string) => { nameEl.value = n; store.set('faa.name', n); };
nameEl.value = store.get('faa.name') ?? '';
if (!nameEl.value.trim()) setName(randomName());
nameEl.addEventListener('change', () => setName(nameEl.value.trim() || randomName()));
$('rollname').addEventListener('click', () => setName(randomName()));


type Panel = Screen | 'pausemenu' | 'lobby' | 'netmenu' | 'results';

const PANELS: Panel[] = ['titlemenu', 'solosetup', 'multiplayer', 'creatorpanel', 'settingspanel', 'howtopanel', 'pausemenu', 'lobby', 'netmenu', 'results'];
const SUB: Record<string, SubPanel> = { creator: 'creatorpanel', options: 'settingspanel', howto: 'howtopanel' };

let cameFrom: Screen = 'titlemenu';   // where BACK returns to from character / options / how to play


export function currentPanel(): Panel {
  if (st.sub) return st.sub;
  const net = netOf(src);
  if (!src || (net && !netAlive(net))) return st.screen;
  if (net && !src.ready) return st.screen; // still connecting: stay on the menu we came from (not a flash of the in-match menu)
  const phase = src.ready ? src.match.phase : null;
  if (src.ready && phase === 'results' && src.results) return 'results';
  if (net) return !net.room.isPublic && phase === 'warmup' ? 'lobby' : 'netmenu';
  return 'pausemenu';
}

export let shownPanel: Panel | '' = '';

function refreshMenu(): void {
  const panel = currentPanel();
  const changed = panel !== shownPanel;
  shownPanel = panel;
  const inTitle = !src || (netOf(src) !== null && !netAlive(netOf(src)));
  overlay.classList.toggle('hidden', input.active && st.sub === null);
  overlay.classList.toggle('opaque', inTitle);
  overlay.classList.toggle('dim', inTitle && panel !== 'titlemenu'); // sub-screens get a backdrop so text reads
  for (const id of PANELS) $(id).classList.toggle('hidden', id !== panel || (id === 'titlemenu' && st.gated));
  $('playgate').classList.toggle('hidden', panel !== 'titlemenu' || !st.gated);
  $('title').classList.toggle('hidden', panel !== 'pausemenu' && panel !== 'netmenu');
  $('asname').textContent = playerName();
  $('tutbtn').classList.toggle('fresh', store.get('faa.tutorial') !== '1'); // never played it: the tile wiggles
  if (!src) title.show(); else title.hide();
  music.play(!src && !st.gated); // title screens only, once PLAY has been pressed
  document.body.classList.toggle('title', !src);
  seedEl.classList.toggle('hidden', inTitle);
  document.body.classList.toggle('overlay-up', !input.active);

  if (panel === 'solosetup') renderSolo();
  if (panel === 'howtopanel') controlsHelp();
  for (const el of document.querySelectorAll<HTMLElement>('kbd[data-slot]')) { // the HUD's key caps
    const turd = el.dataset.slot === 'turd';
    el.textContent = input.padMode ? (turd ? 'X' : 'RB') : keyName(turd ? input.binds.turd : input.binds.special).toUpperCase();
  }

  const net = netOf(src);
  $('netroom').textContent = net ? `room ${net.code}` : '';
  $('netresume').textContent = src?.ready && src.match.phase === 'countdown' ? 'PLAY' : 'RESUME';
  if (net && (net.status === 'error' || net.status === 'closed')) menuStatus.textContent = net.statusText;
  const sess = session.get();
  const canRejoin = !!sess && Date.now() - sess.t < TUNING.net.reconnectGrace * 1000 && !netAlive(net);
  $('rejoin').classList.toggle('hidden', !canRejoin);
  if (canRejoin) $('rejoin').textContent = `REJOIN ROOM ${sess!.code}`;
  lookBadge.textContent = input.locked ? 'look: mouse' : input.fallback ? 'look: cursor-steer' : '';
  if (panel === 'lobby' && net) renderLobby(net, changed);
  if (panel === 'results' && src?.results) renderResults(src.results);
  creator.show(panel === 'creatorpanel');
}
onRefreshMenu(refreshMenu);

// the controls in one line, for whatever the player is holding
function controlsHint(): string {
  if (input.padMode) return 'LEFT STICK move · RIGHT STICK look · hold RT to fart · LT mega (full bar) · A jump, hold to bunny hop · X turd · RB special';
  const b = input.binds, k = keyName;
  return `${k(b.forward)} ${k(b.left)} ${k(b.back)} ${k(b.right)} move · hold LEFT CLICK to fart · RIGHT CLICK mega (full bar) · ${k(b.jump).toUpperCase()} jump, hold to bunny hop · ${k(b.turd)} turd · ${k(b.special)} special`;
}

// the CONTROLS panel shows the player's own keys, or the pad's buttons while a pad is in use
function controlsHelp(): void {
  const b = input.binds;
  const keys: Record<string, string> = {
    move: `${keyName(b.forward)} ${keyName(b.left)} ${keyName(b.back)} ${keyName(b.right)}`,
    jump: keyName(b.jump), turd: keyName(b.turd), special: keyName(b.special), camera: keyName(b.camera),
  };
  for (const el of document.querySelectorAll<HTMLElement>('#howtopanel kbd')) {
    el.dataset.kb ??= el.textContent ?? '';
    const pad = el.dataset.pad, act = el.dataset.act;
    el.textContent = (input.padMode && pad ? pad : act && keys[act] ? keys[act] : el.dataset.kb).toUpperCase();
    const row = el.nextElementSibling as HTMLElement | null;
    const gone = input.padMode && pad === '';
    el.style.display = gone ? 'none' : '';
    if (row) row.style.display = gone ? 'none' : '';
  }
}

let hintsLeft = Math.max(0, 2 - Number(store.get('faa.hints') ?? 0));
let hintTimer = 0;

function maybeHint(): void {
  if (hintsLeft <= 0 || !input.active || !src || hintTimer || (src instanceof SoloGame && src.tutorial)) return; // (the tutorial does its own teaching)
  hintsLeft--;
  store.set('faa.hints', String(2 - hintsLeft));
  hintEl.textContent = controlsHint();
  hintEl.classList.remove('hidden');
  hintEl.style.opacity = '1';
  hintTimer = window.setTimeout(() => {
    hintEl.style.opacity = '0';
    window.setTimeout(() => { hintEl.classList.add('hidden'); hintTimer = 0; }, 700);
  }, 14000);
}
input.onStateChange = () => { audio.ensure(); refreshMenu(); maybeHint(); };

const SUB_SCREENS = new Set<Screen>(['creatorpanel', 'settingspanel', 'howtopanel']);

function go(where: string): void {
  if (where === 'back') {
    if (st.sub) st.sub = null;
    else if (SUB_SCREENS.has(st.screen)) st.screen = cameFrom;
    else st.screen = 'titlemenu';
  } else if (SUB[where]) {
    if ((src && netAlive(netOf(src))) || src instanceof SoloGame) st.sub = SUB[where];
    else { if (!SUB_SCREENS.has(st.screen)) cameFrom = st.screen; st.screen = SUB[where]; }
  } else if (where === 'tutorial') { startTutorial(); return; }
  else if (where === 'solo') st.screen = 'solosetup';
  else if (where === 'multi') { st.screen = 'multiplayer'; menuStatus.textContent = ''; }
  refreshMenu();
}
// PLAY gate: one click (or Enter / Space) starts the sound and opens the menu
function ungate(): void {
  if (!st.gated) return;
  st.gated = false;
  audio.ensure();
  title.restartFarts();
  refreshMenu();
}
$('playbtn').addEventListener('click', ungate);
window.addEventListener('keydown', (e) => {
  if (st.gated && !src && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ungate(); }
});
overlay.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-go]');
  if (b) { audio.ensure(); go(b.dataset.go!); }
});
// lobby: holding left click anywhere that isn't a control makes your character fart (everyone sees and hears it)
overlay.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || shownPanel !== 'lobby' || (e.target as HTMLElement).closest('button, input, select, a, label')) return;
  st.lobbyFart = true; fartHeld = true; fartSince = performance.now();
});
// a quick click still gets the whole move: the turn takes a moment, then a proper toot
let fartHeld = false, fartSince = 0, fartTimer = 0;
const FART_MIN_MS = 650;
function endLobbyFart(now: boolean): void {
  if (!fartHeld && !now) return;
  fartHeld = false;
  clearTimeout(fartTimer);
  const left = now ? 0 : FART_MIN_MS - (performance.now() - fartSince);
  if (left <= 0) st.lobbyFart = false;
  else fartTimer = window.setTimeout(() => { if (!fartHeld) st.lobbyFart = false; }, left);
}
window.addEventListener('mouseup', () => endLobbyFart(false));
window.addEventListener('blur', () => endLobbyFart(true));
// ESC walks back through the title screens
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || input.active || e.target === chatInput) return;
  if (e.target instanceof HTMLInputElement) e.target.blur();
  if (st.sub || (!src && st.screen !== 'titlemenu')) go('back');
});
