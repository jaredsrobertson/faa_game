import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import type { World } from '../../shared/src/world';
import { puffRadius, puffStrength, type SimPlayer, type SimEvent, type DeathCause, type PickupKind } from '../../shared/src/sim';
import { sampleField, unpackField } from '../../shared/src/gasfield';
import type { PlayerInput } from '../../shared/src/physics';
import { MODE_NAMES, MODE_DEFAULTS, defaultConfig, type Mode, type MatchConfig, type Results } from '../../shared/src/match';
import { TEAM_COLORS, TEAM_NAMES, faceColor } from '../../shared/src/face';
import type { JoinMsg } from '../../shared/src/protocol';
import { Input } from './input';
import { buildWorldMeshes, disposeGroup, type WorldView } from './worldMesh';
import { Effects } from './fx';
import { Announcer, type Callout } from './announcer';
import { KillCam } from './killcam';
import { TitleScene } from './titleScene';
import { Popups } from './popups';
import { iconUrl, SPECIAL_ICON, type IconName } from './icons';
import { SPECIAL_NAMES } from '../../shared/src/sim';
import type { Pos } from './audio';
import { PlayerMesh } from './playerMesh';
import { PickupMeshes } from './pickupMesh';
import { GasMesh } from './gasMesh';
import { GasFog } from './gasFog';
import type { GasField } from '../../shared/src/gasfield';
import { GameAudio } from './audio';
import { updateCamera, resetCamera } from './camera';
import { TurdMeshes } from './turdMesh';
import { Creator } from './creator';
import { loadSettings, buildSettingsPanel, type Settings } from './settings';
import type { GameSource, RenderPos } from './game';
import { SoloGame } from './solo';
import { NetGame, type SocketLike } from './net';

const $ = (id: string) => document.getElementById(id)!;
const store = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* unavailable */ } },
};
const session = {
  get(): { code: string; token: string; t: number } | null {
    try { return JSON.parse(sessionStorage.getItem('faa.session') ?? 'null'); } catch { return null; }
  },
  set(code: string, token: string): void {
    try { sessionStorage.setItem('faa.session', JSON.stringify({ code, token, t: Date.now() })); } catch { /* unavailable */ }
  },
  clear(): void { try { sessionStorage.removeItem('faa.session'); } catch { /* unavailable */ } },
};
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
const fmtTime = (s: number) => { const t = Math.max(0, Math.ceil(s)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

// ---------- renderer / scene ----------
const canvas = $('game') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9ec7e8);
scene.fog = new THREE.Fog(0x9ec7e8, 70, 160);
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(20, 40, 10);
scene.add(sun, new THREE.AmbientLight(0xcfd8e6, 1.1));
const cam = new THREE.PerspectiveCamera(85, 1, 0.1, 300);
function resize(): void {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
// GPU reset / laptop sleep: let three.js rebuild its state instead of leaving a dead canvas
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { resize(); });
resize();

const gas = new GasMesh(scene);
const gasFog = new GasFog(renderer, scene);
let fogField: GasField | null = null;
const turdMeshes = new TurdMeshes(scene);
const fx = new Effects(scene);
const audio = new GameAudio();
const input = new Input(canvas);
const announcer = new Announcer();
const killcam = new KillCam();
const title = new TitleScene(scene);
const popups = new Popups(scene);
const NOBODY: SimPlayer[] = [];

// stench ring wall
const ringMesh = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 9, 72, 1, true),
  new THREE.MeshBasicMaterial({ color: 0x8fbf3a, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
);
ringMesh.position.y = 3;
ringMesh.visible = false;
scene.add(ringMesh);

// ---------- settings ----------
const settings: Settings = loadSettings();
// render scale: quality sets the ceiling, dynamic resolution backs off when frames run long
let resScale = 1;
const basePixelRatio = () => (settings.quality === 'low' ? 0.6 : settings.quality === 'medium' ? 0.85 : 1) * Math.min(2, window.devicePixelRatio);
function applyPixelRatio(): void {
  renderer.setPixelRatio(basePixelRatio() * resScale);
  resize();
}
function applySettings(s: Settings): void {
  input.sens = s.sens;
  input.invertY = s.invertY;
  cam.fov = s.fov;
  fovNow = s.fov;
  cam.updateProjectionMatrix();
  audio.setVolumes(s.master, s.farts);
  gasFog.setQuality(s.quality);
  gasFog.ink = s.ink;
  announcer.enabled = s.announcer;
  announcer.voice = s.voice;
  resScale = 1;
  applyPixelRatio();
}
applySettings(settings);
buildSettingsPanel($('settings'), settings, applySettings);

// ---------- character ----------
const creator = new Creator($('preview') as HTMLCanvasElement, $('creatorcontrols'), () => { /* saved inside */ });

// ---------- current match + its meshes ----------
let src: GameSource | null = null;
let builtWorld: World | null = null;
let worldView: WorldView | null = null;
let pickupMeshes: PickupMeshes | null = null;
let meshes: PlayerMesh[] = [];
let meshRoster = -1, meshCount = -1;

let seed = (Math.random() * 1e9) | 0;
const solo: MatchConfig = (() => {
  try { return { ...defaultConfig(), ...JSON.parse(store.get('faa.solo') ?? '{}') }; } catch { return defaultConfig(); }
})();

function clearScene(): void {
  for (const m of meshes) m.dispose();
  meshes = [];
  if (worldView) { scene.remove(worldView.group); disposeGroup(worldView.group); worldView = null; }
  if (pickupMeshes) { scene.remove(pickupMeshes.group); disposeGroup(pickupMeshes.group); pickupMeshes = null; }
  builtWorld = null; meshRoster = -1; meshCount = -1;
  gasFog.setField(null); fogField = null;
  fx.clear();
  popups.clear();
  killcam.reset();
  showReel(false);
  announcer.reset();
  bannerQueue.length = 0;
}

function setSource(s: GameSource | null): void {
  if (src) src.dispose();
  clearScene();
  audio.stopAll();
  feedEl.innerHTML = '';
  chatLog.innerHTML = '';
  lastPhase = '';
  lastResults = null;
  resetCamera();
  src = s;
  refreshMenu();
}

function ensureBuilt(s: GameSource): boolean {
  if (!s.ready) return false;
  if (builtWorld !== s.world) {
    for (const m of meshes) m.dispose();
    meshes = []; meshRoster = -1;
    if (worldView) { scene.remove(worldView.group); disposeGroup(worldView.group); }
    if (pickupMeshes) { scene.remove(pickupMeshes.group); disposeGroup(pickupMeshes.group); }
    const built = buildWorldMeshes(s.world);
    worldView = built;
    scene.add(built.group);
    killcam.reset();
    fx.clear();
    (scene.background as THREE.Color).setHex(built.sky);
    (scene.fog as THREE.Fog).color.setHex(built.sky);
    pickupMeshes = new PickupMeshes(scene, s.pickups);
    builtWorld = s.world;
    const me = s.players[s.me];
    input.yaw = me.phys.yaw;
    input.pitch = -0.15;
    seedEl.textContent = `arena #${s.seed}`;
  }
  if (meshRoster !== s.rosterVersion || meshCount !== s.players.length) {
    for (const m of meshes) m.dispose();
    meshes = s.players.map((p) => new PlayerMesh(scene, s.faces[p.id], p.id === s.me ? undefined : p.name));
    meshRoster = s.rosterVersion;
    meshCount = s.players.length;
  }
  return true;
}

// ---------- menus ----------
// Title flow (black): title -> new game -> solo setup | multiplayer; creator, options, exit.
// In game (translucent): pause (solo), net menu / lobby (online), results.
const overlay = $('overlay'), lookBadge = $('lookmode'), seedEl = $('seed');
const nameEl = $('name') as HTMLInputElement, codeEl = $('code') as HTMLInputElement;
const menuStatus = $('menustatus'), centerEl = $('center'), roomEl = $('room');
const lobbyEl = $('lobby'), resultsEl = $('results');
nameEl.value = store.get('faa.name') ?? '';
nameEl.addEventListener('change', () => store.set('faa.name', nameEl.value));
const playerName = () => nameEl.value.trim() || 'You';

type Screen = 'titlemenu' | 'solosetup' | 'multiplayer' | 'creatorpanel' | 'settingspanel' | 'howtopanel';
type Panel = Screen | 'pausemenu' | 'lobby' | 'netmenu' | 'results';
const PANELS: Panel[] = ['titlemenu', 'solosetup', 'multiplayer', 'creatorpanel', 'settingspanel', 'howtopanel', 'pausemenu', 'lobby', 'netmenu', 'results'];
type SubPanel = 'creatorpanel' | 'settingspanel' | 'howtopanel';
const SUB: Record<string, SubPanel> = { creator: 'creatorpanel', options: 'settingspanel', howto: 'howtopanel' };
let screen: Screen = 'titlemenu';     // where we are in the title flow (no match running)
let cameFrom: Screen = 'titlemenu';   // where BACK returns to from character / options / how to play
let sub: SubPanel | null = null;      // the same panels opened from inside a match

const netOf = (s: GameSource | null) => (s instanceof NetGame ? s : null);
const netAlive = (n: NetGame | null) => !!n && (n.status === 'live' || n.status === 'connecting' || n.status === 'reconnecting');

function currentPanel(): Panel {
  if (sub) return sub;
  const net = netOf(src);
  if (!src || (net && !netAlive(net))) return screen;
  const phase = src.ready ? src.match.phase : null;
  if (src.ready && phase === 'results' && src.results) return 'results';
  if (net) return !net.room.isPublic && phase === 'warmup' ? 'lobby' : 'netmenu';
  return 'pausemenu';
}

let shownPanel: Panel | '' = '';
function refreshMenu(): void {
  const panel = currentPanel();
  const changed = panel !== shownPanel;
  shownPanel = panel;
  const inTitle = !src || (netOf(src) !== null && !netAlive(netOf(src)));
  overlay.classList.toggle('hidden', input.active && sub === null);
  overlay.classList.toggle('opaque', inTitle);
  overlay.classList.toggle('dim', inTitle && panel !== 'titlemenu'); // sub-screens get a backdrop so text reads
  for (const id of PANELS) $(id).classList.toggle('hidden', id !== panel);
  $('title').classList.toggle('hidden', panel !== 'titlemenu' && panel !== 'pausemenu' && panel !== 'netmenu');
  $('asname').textContent = playerName();
  if (!src) title.show(); else title.hide();
  document.body.classList.toggle('title', !src);
  seedEl.classList.toggle('hidden', inTitle);
  document.body.classList.toggle('overlay-up', !input.active);

  if (panel === 'solosetup') renderSolo();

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
// first couple of matches: a controls strip while you find your feet
const hintEl = $('hint');
let hintsLeft = Math.max(0, 2 - Number(store.get('faa.hints') ?? 0));
let hintTimer = 0;
function maybeHint(): void {
  if (hintsLeft <= 0 || !input.active || !src || hintTimer) return;
  hintsLeft--;
  store.set('faa.hints', String(2 - hintsLeft));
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
    if (sub) sub = null;
    else if (SUB_SCREENS.has(screen)) screen = cameFrom;
    else screen = 'titlemenu';
  } else if (SUB[where]) {
    if ((src && netAlive(netOf(src))) || src instanceof SoloGame) sub = SUB[where];
    else { if (!SUB_SCREENS.has(screen)) cameFrom = screen; screen = SUB[where]; }
  } else if (where === 'solo') screen = 'solosetup';
  else if (where === 'multi') { screen = 'multiplayer'; menuStatus.textContent = ''; }
  refreshMenu();
}
overlay.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-go]');
  if (b) { audio.ensure(); go(b.dataset.go!); }
});
// ESC walks back through the title screens
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || input.active || e.target === chatInput) return;
  if (e.target instanceof HTMLInputElement) e.target.blur();
  if (sub || (!src && screen !== 'titlemenu')) go('back');
});

const saveSolo = () => store.set('faa.solo', JSON.stringify(solo));
// ---------- match setup module (shared by the solo screen and the online lobby) ----------
const MODE_INFO: Record<string, { name: string; blurb: string }> = {
  free: { name: 'FREE PLAY', blurb: 'No score, no clock, no pressure. Explore the arena, practice bunny hops and fart boosts, find the gaps in the fence. Bring bots if you want something to gas.' },
  ffa: { name: 'FREE-FOR-ALL', blurb: 'Every sphere for itself. If it moves, gas it. First to the kill limit wins, or whoever has stunk up the most when the clock runs out.' },
  tdm: { name: 'TEAMS', blurb: 'Red versus Blue. Your team\'s gas can\'t hurt you, so crop-dust in formation. First team to the kill limit takes it.' },
  lss: { name: 'LAST SPHERE STANDING', blurb: 'One life per round, no respawns. A ring of stench closes in until a single sphere is left breathing. Win the most rounds.' },
};
function configHtml(cfg: MatchConfig, o: { modes: string[]; sel: string; editable: boolean; online: boolean }): string {
  const dis = o.editable ? '' : ' disabled';
  const btn = (act: string, label: string, on = false) => `<button class="small${on ? ' on' : ''}" data-act="${act}"${dis}>${label}</button>`;
  const stepper = (k: string, label: string, value: string) =>
    `<div class="line"><span>${label}</span><span>${btn(`${k}:-1`, '&minus;')} <span class="num">${value}</span> ${btn(`${k}:1`, '+')}</span></div>`;
  const free = o.sel === 'free';
  const info = MODE_INFO[o.sel];
  const rules = free ? 'no limits' : cfg.mode === 'lss' ? `best of ${cfg.rounds} · ${fmtTime(cfg.timeLimit)} rounds`
    : `${cfg.mode === 'tdm' ? 'team ' : ''}first to ${cfg.killLimit} · ${fmtTime(cfg.timeLimit)}`;
  return `<div class="cfg">
    <div class="modepick">
      <div class="modes">${o.modes.map((m) => `<button class="${m === o.sel ? 'on' : ''}" data-act="mode:${m}"${dis}>${MODE_INFO[m].name}</button>`).join('')}</div>
      <div class="modeinfo"><b>${info.name}</b><p>${info.blurb}</p><small>${rules}</small></div>
    </div>
    ${free ? '' : cfg.mode === 'lss' ? stepper('rounds', 'Best of', String(cfg.rounds)) : stepper('kills', cfg.mode === 'tdm' ? 'Team kill limit' : 'Kill limit', String(cfg.killLimit))}
    ${free ? '' : stepper('time', cfg.mode === 'lss' ? 'Round time' : 'Time limit', fmtTime(cfg.timeLimit))}
    ${o.online ? stepper('maxp', 'Max players', String(cfg.maxPlayers)) : ''}
    ${stepper('bots', 'Bots', String(cfg.bots))}
    <div class="line"><span>Bot skill</span><span>${['EASY', 'NORMAL', 'HARD'].map((n, i) => btn(`diff:${i}`, n, cfg.difficulty === i)).join(' ')}</span></div>
    <div class="line"><span>Special attacks</span><span>${btn('specials', cfg.specials !== false ? 'ON' : 'OFF', cfg.specials !== false)}</span></div>
    <div class="line"><span>Hazards <small style="opacity:.6">fans, pads, slick</small></span><span>${btn('hazards', cfg.hazards !== false ? 'ON' : 'OFF', cfg.hazards !== false)}</span></div>
    <div class="line"><span>Low gravity</span><span>${btn('lowgrav', cfg.lowGravity ? 'ON' : 'OFF', cfg.lowGravity)}</span></div>
    ${o.online && o.editable ? '<div class="line"><span>Arena</span><span><button class="small" data-act="newmap">NEW ARENA</button></span></div>' : ''}
  </div>`;
}
// a click in the module -> the config change it means (null: not a config button)
function configPatch(cfg: MatchConfig, act: string, minBots: number): Partial<MatchConfig> | null {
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
  }
  return null;
}

// solo: free play keeps its own bot count (default 0)
const freePlay = (() => {
  try { return { on: false, bots: 0, ...JSON.parse(store.get('faa.free') ?? '{}') } as { on: boolean; bots: number }; } catch { return { on: false, bots: 0 }; }
})();
const soloCfg = (): MatchConfig => ({ ...solo, bots: freePlay.on ? freePlay.bots : Math.max(1, solo.bots) });
function renderSolo(): void {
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

function startSolo(): void {
  seed = (Math.random() * 1e9) | 0;
  setSource(new SoloGame(seed, soloCfg(), playerName(), creator.face, freePlay.on));
  input.start();
}
function toTitle(): void {
  sub = null;
  screen = 'titlemenu';
  setSource(null);
  input.pause();
  refreshMenu();
}
$('startsolo').addEventListener('click', startSolo);
$('restart').addEventListener('click', startSolo);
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
  screen = 'multiplayer';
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
function leaveOnline(): void {
  const net = netOf(src);
  if (net) net.leave();
  session.clear();
  sub = null;
  screen = 'multiplayer';
  setSource(null);
  input.pause();
  refreshMenu();
}

// ---------- lobby (private online rooms) ----------
const KILL_STEPS: Record<Mode, number[]> = {
  ffa: [5, 10, 15, 20, 25, 30, 40, 50], tdm: [10, 20, 30, 40, 50, 60, 80, 100], lss: [0],
};
const TIME_STEPS = [60, 90, 120, 180, 240, 300, 360, 480, 600, 900];
const ROUND_STEPS = [1, 3, 5, 7, 9];
const step = (list: number[], v: number, d: number) => {
  let i = list.findIndex((x) => x >= v);
  if (i < 0) i = list.length - 1;
  return list[Math.max(0, Math.min(list.length - 1, i + d))];
};
let lobbyKey = '';

function renderLobby(net: NetGame, force = false): void {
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
    case 'settings': sub = 'settingspanel'; refreshMenu(); return;
    case 'leave': leaveOnline(); return;
    case 'newmap': net.send({ t: 'newmap' }); return;
  }
  const p = configPatch(cfg, act, 0);
  if (p) patch(p);
});

// ---------- results ----------
let lastResults: Results | null = null;
function renderResults(r: Results): void {
  if (r === lastResults && resultsEl.innerHTML) return;
  lastResults = r;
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

// ---------- chat ----------
const chatBox = $('chat'), chatLog = $('chatlog'), chatInput = $('chatinput') as HTMLInputElement;
function addChat(html: string): void {
  const el = document.createElement('div');
  el.innerHTML = html;
  chatLog.append(el);
  while (chatLog.children.length > 8) chatLog.firstChild!.remove();
  setTimeout(() => el.classList.add('old'), 8000);
}
function openChat(): void {
  chatInput.classList.remove('hidden');
  chatBox.classList.add('open');
  input.keys.clear();
  chatInput.focus();
}
function closeChat(): void {
  chatInput.value = '';
  chatInput.classList.add('hidden');
  chatBox.classList.remove('open');
  chatInput.blur();
}
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target instanceof HTMLInputElement) return;
  if (!netAlive(netOf(src))) return;
  e.preventDefault();
  openChat();
});
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const text = chatInput.value.trim();
    if (text) netOf(src)?.send({ t: 'chat', text });
    closeChat();
  } else if (e.key === 'Escape') closeChat();
});

// ---------- HUD ----------
const hpFill = $('hpfill'), fartFill = $('fartfill'), fartBar = $('fartbar');
const feedEl = $('feed'), scoreEl = $('score'), deathEl = $('death'), buffsEl = $('buffs');
const boardEl = $('board'), matchBar = $('matchbar'), bannerEl = $('banner'), spectateEl = $('spectate');
const ringWarn = $('ringwarn'), dmgDir = $('dmgdir'), lobbyBtn = $('lobbybtn');
lobbyBtn.addEventListener('click', () => input.pause());
const turdSlot = $('turdslot'), turdCd = $('turdcd'), specSlot = $('specslot'), specIcon = $('specicon') as HTMLImageElement;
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
const PICKUP_POP: Record<PickupKind, [IconName, string, string]> = {
  pill: ['pill', '+HP', '#6dff6a'], bean: ['bean', '+GAS', '#ff5a4a'], egg: ['egg', '+DMG', '#ff5a4a'],
  chili: ['chili', '+PWR', '#ff5a4a'], box: ['box', '?', '#ffd27a'],
};
const SPECIAL_HELP = ['', 'MATCH — E to throw: ignites gas', 'POOP STORM — E to throw: they poop everywhere', 'ROCKET BUTT — E to throw: they fart out of control'];
const pun = (cause: DeathCause, k: string | null, v: string, roll: number) => {
  const list = k ? PUNS[cause] : SOLO[cause];
  return list[Math.floor(roll * list.length)].replace('{k}', k ?? '').replace('{v}', v);
};

function feed(text: string, mine: boolean): void {
  const el = document.createElement('div');
  el.className = mine ? 'entry mine' : 'entry';
  el.textContent = text;
  feedEl.prepend(el);
  while (feedEl.children.length > 6) feedEl.lastChild!.remove();
  setTimeout(() => el.classList.add('fade'), 4500);
  setTimeout(() => el.remove(), 5200);
}

// banners queue up so multi-callouts (FIRST WHIFF + DOUBLE DUTCH) each get their moment
let bannerT = 0;
const bannerQueue: { text: string; sub: string; secs: number }[] = [];
function showBanner(text: string, sub: string, secs: number): void {
  bannerEl.innerHTML = `${esc(text)}${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
  bannerEl.classList.add('on');
  bannerT = secs;
}
function banner(text: string, secs = 2.2, sub = '', queue = false): void {
  if (queue && bannerT > 0.4) { if (bannerQueue.length < 4) bannerQueue.push({ text, sub, secs }); return; }
  showBanner(text, sub, secs);
}

// ---------- hit feedback ----------
const hitEl = $('hitmark'), popsEl = $('pops');
let hitT = 0;
function hitMarker(kill: boolean): void {
  hitEl.classList.toggle('kill', kill);
  hitEl.style.opacity = '1';
  hitEl.style.transform = `scale(${kill ? 1.5 : 1})`;
  hitT = kill ? 0.35 : 0.12;
}
function pop(text: string, big = false): void {
  const el = document.createElement('div');
  el.className = big ? 'pop big' : 'pop';
  el.textContent = text;
  popsEl.append(el);
  setTimeout(() => el.remove(), 950);
}

// positional sound: distance falloff + stereo side relative to where the camera looks
const scratchPos: Pos = { vol: 0, pan: 0 };
function at(x: number, z: number, range = 35): Pos {
  const dx = x - cam.position.x, dz = z - cam.position.z;
  const d = Math.hypot(dx, dz);
  scratchPos.vol = Math.max(0, 1 - d / range);
  scratchPos.pan = d < 0.5 ? 0 : ((dx * Math.cos(input.yaw) - dz * Math.sin(input.yaw)) / d) * 0.8;
  return scratchPos; // shared scratch: use it before the next call
}
const HERE: Pos = { vol: 1, pan: 0 };
const atPlayer = (s: GameSource, id: number, range = 35): Pos => {
  if (id === s.me) return HERE;
  const p = s.players[id];
  if (!p) { scratchPos.vol = 0; scratchPos.pan = 0; return scratchPos; }
  return at(p.phys.x, p.phys.z, range);
};

let deathText = '';
let shakeT = 0;
let dmgTimer: ReturnType<typeof setTimeout> | null = null;
const rp: RenderPos = { x: 0, y: 0, z: 0, yaw: 0 };
const rp2: RenderPos = { x: 0, y: 0, z: 0, yaw: 0 };

let hitstopT = 0;  // solo only: freeze the sim for a beat on big hits
let fovKick = 0;   // degrees, decays
let lastKillT = -9;

function handleEvents(s: GameSource, events: SimEvent[]): void {
  const me = s.players[s.me];
  for (const e of events) {
    if (e.type === 'announce') { banner(e.text, e.big ? 2.4 : 1.6, '', true); continue; }
    if (e.type === 'ignite') { killcam.ignition(e.x, e.y, e.z, e.cells); igniteFx(s, e.x, e.y, e.z, e.cells); continue; }
    const mesh = meshes[e.id];
    if (!mesh) continue;
    switch (e.type) {
      case 'puff': mesh.kickButt(0.5); break;
      case 'mega': {
        audio.mega(atPlayer(s, e.id, 60));
        mesh.kickButt(1.6);
        fx.mega(e.x, e.y, e.z);
        const d = Math.hypot(e.x - me.phys.x, e.y - me.phys.y, e.z - me.phys.z);
        if (d < 9) { shakeT = Math.max(shakeT, 0.35 * (1 - d / 12)); fovKick = Math.max(fovKick, 9 * (1 - d / 9)); }
        if (e.id === s.me) fovKick = 12;
        break;
      }
      case 'hit':
        mesh.flash();
        if (e.id === s.me) { audio.hit(); showDamageDir(s); }
        else if (e.by === s.me) {
          audio.tick(e.cause === 'mega' ? 1 : 0.4);
          hitMarker(false);
          if (e.cause === 'mega' && !s.online) hitstopT = Math.max(hitstopT, 0.05);
        }
        break;
      case 'death': {
        const v = s.players[e.id];
        const k = e.by >= 0 ? s.players[e.by] : null;
        const roll = Math.random();
        const line = pun(e.cause, k?.name ?? null, v.name, roll);
        feed(line, e.id === s.me || e.by === s.me);
        // highlight reel: every credited kill is a candidate clip, the juicy ones score higher
        if (k && e.by !== e.id && e.cause !== 'ring') {
          const chain = clock - (lastKillBy[e.by] ?? -9) < 4;
          lastKillBy[e.by] = clock;
          const score = 1 + (e.cause === 'mega' ? 1 : 0) + (e.cause === 'edge' || e.cause === 'pit' || e.cause === 'turd' ? 2 : 0)
            + (chain ? 2 : 0) + (e.id === s.me || e.by === s.me ? 3 : 0);
          killcam.kill(e.by, e.id, line, score);
        }
        if (e.id === s.me) {
          audio.death();
          const t = pun(e.cause, k?.name ?? null, 'you', roll);
          deathText = t.charAt(0).toUpperCase() + t.slice(1);
          specId = e.by !== e.id ? e.by : -1;
        } else if (e.by === s.me) {
          audio.kill();
          hitMarker(true);
          const chain = clock - lastKillT < 4;
          lastKillT = clock;
          pop(`+1  ${v.name}`, chain);
          if (!s.online) hitstopT = Math.max(hitstopT, 0.06);
        }
        break;
      }
      case 'respawn':
        if (e.id === s.me) { input.yaw = s.players[e.id].phys.yaw; input.pitch = -0.15; }
        break;
      case 'jump': if (e.id === s.me) audio.jump(); break;
      case 'land': mesh.land(e.impact); break;
      case 'bump': mesh.bump(e.axis, e.strength); break;
      case 'check': {
        audio.check(atPlayer(s, e.id), e.strength);
        mesh.bump('x', e.strength * 0.6);
        meshes[e.by]?.bump('z', e.strength * 0.4);
        if (e.id === s.me) { shakeT = Math.max(shakeT, 0.22); showDamageDir(s); }
        if (e.by === s.me) { hitMarker(false); fovKick = Math.max(fovKick, 4); }
        break;
      }
      case 'pad':
        audio.pad(atPlayer(s, e.id));
        mesh.land(14);
        if (e.id === s.me) fovKick = Math.max(fovKick, 7);
        break;
      case 'pickup': {
        const sp = e.kind === 'box' ? e.special ?? 0 : 0;
        if (sp) popups.pop(e.id, SPECIAL_ICON[sp], SPECIAL_NAMES[sp], '#ffd27a');
        else { const [ic, text, color] = PICKUP_POP[e.kind]; popups.pop(e.id, ic, text, color); }
        if (e.id === s.me) { audio.pickup(); if (sp) feed(SPECIAL_HELP[sp], true); }
        break;
      }
      case 'special':
        audio.toss(atPlayer(s, e.id));
        mesh.bump('z', 6);
        break;
      case 'curse': {
        audio.curse(atPlayer(s, e.id));
        popups.pop(e.id, SPECIAL_ICON[e.kind], SPECIAL_NAMES[e.kind] + '!', '#ff5a4a');
        const by = s.players[e.by]?.name ?? 'someone';
        if (e.id === s.me) { feed(`${by} hit you with ${SPECIAL_NAMES[e.kind]}`, true); shakeT = Math.max(shakeT, 0.2); }
        else if (e.by === s.me) { feed(`${SPECIAL_NAMES[e.kind]} landed on ${s.players[e.id].name}`, true); hitMarker(false); }
        break;
      }
      case 'turd':
        audio.plop(atPlayer(s, e.id));
        mesh.kickButt(1.2);
        break;
      case 'slip': {
        audio.squish(atPlayer(s, e.id), e.kind !== 1);
        { const sp = s.players[e.id].phys; fx.splat(sp.x, sp.y - TUNING.player.radius + 0.1, sp.z, e.kind !== 1); }
        const who = s.players[e.by]?.name ?? 'someone';
        const how = e.kind === 1 ? 'went skating' : 'landed on their butt';
        if (e.id === s.me) feed(`You stepped in ${who}'s turd and ${e.kind === 1 ? 'went skating' : 'fell on your butt'}`, true);
        else if (e.by === s.me) { feed(`${s.players[e.id].name} stepped in your turd and ${how}`, true); hitMarker(false); }
        break;
      }
    }
  }
  const calls: Callout[] = announcer.process(dtFrame, events, s.players, s.me, s.match.phase);
  for (const c of calls) banner(c.text, c.big ? 2.2 : 1.5, c.sub, true);
}

// ---------- kill cam ----------
// burning gas: fireballs spread outward from where the match landed
function igniteFx(s: GameSource, x: number, y: number, z: number, cells: number[], inReplay = false): void {
  const f = s.field;
  fx.fire(x, y, z, 1.2, 0, 5);
  if (f) {
    const per = cells.length > 200 ? 1 : 2;
    for (const i of cells) {
      const cx = f.origin + ((i % f.n) + 0.5) * f.cell, cz = f.origin + (((i / f.n) | 0) + 0.5) * f.cell;
      fx.fire(cx, f.surf[i] + 0.3, cz, f.cell * 1.3, Math.hypot(cx - x, cz - z) * 0.03, per);
    }
  }
  if (inReplay) return;
  audio.boom(at(x, z, 70), cells.length);
  const me = s.players[s.me];
  const d = Math.hypot(x - me.phys.x, z - me.phys.z);
  if (cells.length > 4 && d < 25) { shakeT = Math.max(shakeT, 0.4 * (1 - d / 25)); fovKick = Math.max(fovKick, 8 * (1 - d / 25)); }
}

// ---------- highlight reel (results screen) ----------
const killcamEl = $('killcam'), reelFade = $('reelfade');
let reelField: GasField | null = null; // settled gas as recorded, shown during the reel
const lastKillBy: number[] = [];
let reelCaption = '';
function showReel(on: boolean): void {
  document.body.classList.toggle('killcam', on);
  overlay.classList.toggle('reel', on);
  if (!on) { killcamEl.classList.add('hidden'); reelCaption = ''; reelFade.style.opacity = '0'; }
}

function showDamageDir(s: GameSource): void {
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
// DOM writes are the slow part of a HUD: remember what each element shows and skip no-ops
const shown = new Map<HTMLElement, string>();
function put(el: HTMLElement, v: string, html = false): void {
  if (shown.get(el) === v) return;
  shown.set(el, v);
  if (html) el.innerHTML = v; else el.textContent = v;
}
function width(el: HTMLElement, pct: number): void {
  const v = `${Math.round(pct * 2) / 2}%`;
  if (shown.get(el) === v) return;
  shown.set(el, v);
  el.style.width = v;
}

function updateHud(s: GameSource, dt: number): void {
  const me = s.players[s.me];
  const m = s.match, cfg = s.config;
  width(hpFill, me.hp);
  width(fartFill, me.bar);
  fartBar.classList.toggle('ready', me.bar >= 100);
  put(scoreEl, m.phase === 'warmup' ? '' : cfg.mode === 'lss' ? `ROUNDS ${m.roundWins[s.me] ?? 0}  K ${me.kills}` : `K ${me.kills}   D ${me.deaths}`);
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
  if (m.phase === 'warmup') bar = net ? (net.room.isPublic ? '' : 'FREE PLAY · waiting for the host to start') : 'FREE PLAY';
  else if (m.phase === 'sudden') bar = `SUDDEN DEATH · ${fmtTime(m.t)}`;
  else if (m.phase === 'playing' || m.phase === 'countdown' || m.phase === 'roundEnd') {
    if (cfg.mode === 'tdm') {
      const mine = me.team >= 0 ? ` · you: <span class="${me.team ? 'blue' : 'red'}">${TEAM_NAMES[me.team]}</span>` : '';
      bar = `<span class="red">RED ${m.teamScore[0]}</span> — <span class="blue">${m.teamScore[1]} BLUE</span> · ${fmtTime(m.t)} · to ${cfg.killLimit}${mine}`;
    } else if (cfg.mode === 'lss') {
      const alive = live.filter((p) => p.alive).length;
      bar = `ROUND ${m.round}/${cfg.rounds} · ${fmtTime(m.phase === 'playing' ? m.t : cfg.timeLimit)} · ${alive} alive${m.ring > 0 ? ' · RING CLOSING' : ''}`;
    } else {
      const top = [...live].sort((a, b) => b.kills - a.kills)[0];
      bar = `${fmtTime(m.phase === 'playing' ? m.t : cfg.timeLimit)} · leader ${esc(top?.name ?? '-')} ${top?.kills ?? 0}/${cfg.killLimit}`;
    }
  }
  put(matchBar, bar, true);

  // countdown beeps
  if (m.phase === 'countdown') {
    const n = Math.ceil(m.t);
    if (n !== lastCount && n > 0) { banner(String(n), 1); audio.beep(false); lastCount = n; announcer.reset(); }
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

  put(buffsEl, (me.rocketT > 0 ? `<span class="buff chili">ROCKET BUTT ${me.rocketT.toFixed(0)}s</span>` : '')
    + (me.poopT > 0 ? `<span class="buff egg" style="background:#6b3f1d">POOP STORM ${me.poopT.toFixed(0)}s</span>` : '')
    + (me.eggT > 0 ? `<span class="buff egg">+DMG ${me.eggT.toFixed(0)}s</span>` : '')
    + (me.chiliT > 0 ? `<span class="buff chili">+PWR ${me.chiliT.toFixed(0)}s</span>` : ''), true);

  const spectating = !me.alive && cfg.mode === 'lss' && m.phase !== 'warmup' && m.phase !== 'results';
  if (!me.alive && !spectating && m.phase !== 'results' && !me.gone) {
    deathEl.classList.remove('hidden');
    put(deathEl, `${esc(deathText || 'Spawning')}<br><small>respawning in ${Math.max(0, me.respawnT).toFixed(1)}</small>`, true);
  } else deathEl.classList.add('hidden');

  ringWarn.classList.toggle('on', m.ring > 0 && me.alive && Math.hypot(me.phys.x, me.phys.z) > m.ring);

  const showBoard = input.keys.has('Tab');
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

function drainChat(net: NetGame): void {
  while (net.chat.length) {
    const c = net.chat.shift()!;
    if (c.id < 0) addChat(`<span class="sys">${esc(c.text)}</span>`);
    else {
      const color = hex(faceColor(net.faces[c.id] ?? net.faces[0]));
      addChat(`<b style="color:${color}">${esc(c.name)}</b>: ${esc(c.text)}`);
      if (c.id !== net.me) audio.chat();
    }
  }
}

// Browsers keep audio locked until the first click or key press anywhere on the page.
// Unlock on that very first gesture (not only on menu buttons), so the title line-up is heard at once.
audio.ensure();
for (const ev of ['pointerdown', 'keydown', 'touchstart'] as const) window.addEventListener(ev, () => audio.ensure(), { capture: true });

// tab hidden: the frame loop stops, so silence every looping voice (otherwise farts drone on)
document.addEventListener('visibilitychange', () => { if (document.hidden) audio.stopAll(); });

// ---------- loop ----------
let last = performance.now();
let clock = 0;
let dtFrame = 0;
let lastPhase = '';
let specId = -1;
let sessionT = 0;
let menuT = 0;
let fovNow = 85;
let frameAvg = 16;
let resT = 0;
const speedEl = $('speedlines'), vignetteEl = $('vignette');
const frameEvents: SimEvent[] = [];
const TITLE_POS: Pos = { vol: 0.3, pan: 0 };
const farD: number[] = [], farSort: number[] = [];
const gasSample = { d: 0, top: 0, surf: 0, owner: -1 };
const idle = (): PlayerInput => ({ forward: 0, strafe: 0, yaw: input.yaw, jump: false });
const sample = (): PlayerInput => (input.active && document.activeElement !== chatInput ? input.sample() : idle());

// dynamic resolution: drop render scale when frames run long, recover when there's headroom
function adaptResolution(rawDt: number): void {
  frameAvg += (rawDt * 1000 - frameAvg) * 0.05;
  resT += rawDt;
  if (resT < 2) return;
  if (frameAvg > 24 && resScale > 0.6) { resScale = Math.max(0.6, resScale - 0.1); resT = 0; applyPixelRatio(); }
  else if (frameAvg < 13 && resScale < 1) { resScale = Math.min(1, resScale + 0.1); resT = 0; applyPixelRatio(); }
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.1) dt = 0.1;
  if (document.visibilityState === 'visible') adaptResolution(dt);
  dtFrame = dt;
  clock += dt;
  input.update(dt);
  creator.frame(dt);

  const s = src;
  const net = netOf(s);
  chatBox.classList.toggle('hidden', !netAlive(net));
  if (net) drainChat(net);
  if (net && (net.status === 'error' || net.status === 'closed')) {
    const msg = net.statusText;
    session.clear();
    if (input.playing) input.pause();
    sub = null;
    screen = 'multiplayer';
    setSource(null);
    menuStatus.textContent = msg;
    return;
  }

  // overlay content changes while paused (lobby updates, phase changes)
  menuT -= dt;
  if (!input.active && menuT <= 0) {
    menuT = 0.25;
    if (net && currentPanel() === 'lobby') renderLobby(net);
    if (currentPanel() !== shownPanel) refreshMenu();
  }

  frameEvents.length = 0;
  // solo hitstop: the whole world holds its breath for a few frames on kills / mega hits
  let simDt = dt;
  if (hitstopT > 0 && s && !s.online) { hitstopT -= dt; simDt = 0; }
  if (s) s.update(simDt, input.active, sample, frameEvents);

  if (!s || !ensureBuilt(s)) {
    centerEl.textContent = net?.status === 'connecting' ? 'connecting…' : '';
    if (title.active) {
      // title screen: the line-up idles, farts, spins and jumps
      title.placeCamera(cam, clock);
      title.update(dt, clock, cam.position);
      gas.update(title.puffs, NOBODY, -2, clock);
      for (let i = 0; i < 4; i++) audio.setFarting(100 + i, title.farting[i] && !document.hidden, TITLE_POS);
      if (Math.abs(cam.fov - 60) > 0.01) { cam.fov = 60; cam.updateProjectionMatrix(); }
      fx.update(dt);
      put(matchBar, '', true);
      turdMeshes.update([], clock);
      gasFog.render(cam);
      return;
    }
    put(matchBar, '', true);
    turdMeshes.update([], clock);
    renderer.render(scene, cam);
    return;
  }
  centerEl.textContent = net?.status === 'reconnecting' ? net.statusText : '';
  if (net && net.status === 'live') {
    sessionT -= dt;
    if (sessionT <= 0) { session.set(net.code, net.token); sessionT = 2; }
  }

  // results: release the mouse so the buttons can be clicked
  const phase = s.match.phase;
  if (phase !== lastPhase) {
    if (phase === 'results' && input.playing) input.pause();
    if (phase === 'results') showReel(killcam.startReel());
    else if (lastPhase === 'results') { killcam.reset(); showReel(false); }
    if (phase === 'countdown' || (phase === 'playing' && lastPhase === 'warmup')) announcer.reset();
    lastPhase = phase;
    refreshMenu();
  }

  handleEvents(s, frameEvents);
  const me = s.players[s.me];
  const live = phase === 'playing' || phase === 'sudden';

  // fart voices: the 8 nearest farters (no allocations)
  let nFar = 0;
  for (const p of s.players) {
    if (!p.alive || !p.farting) { farD[p.id] = Infinity; continue; }
    farD[p.id] = Math.hypot(p.phys.x - me.phys.x, p.phys.z - me.phys.z);
    nFar++;
  }
  let cut = Infinity;
  if (nFar > 8) { farSort.length = 0; for (const p of s.players) farSort.push(farD[p.id]); farSort.sort((x, y) => x - y); cut = farSort[7]; }
  for (const p of s.players) {
    const on = farD[p.id] <= cut && farD[p.id] !== Infinity && (input.active || s.online);
    audio.setFarting(p.id, on, on ? (p.id === s.me ? HERE : at(p.phys.x, p.phys.z)) : undefined);
  }

  const replay = phase === 'results' ? killcam.step(dt) : null;
  const cap = replay ? replay.clip.caption : '';
  if (cap !== reelCaption) {
    reelCaption = cap;
    killcamEl.textContent = cap;
    killcamEl.classList.toggle('hidden', !cap);
  }
  // animation time: slow motion in the reel slows everything on screen
  const adt = replay ? dt * replay.speed : dt;
  if (replay) {
    reelFade.style.opacity = replay.fade.toFixed(2);
    for (const g of replay.ignitions) igniteFx(s, g.x, g.y, g.z, g.cells, true);
    if (s.field && (!reelField || reelField.n !== s.field.n)) {
      reelField = { ...s.field, d: new Float32Array(s.field.d.length), owner: new Int8Array(s.field.owner.length) };
    }
    if (reelField && replay.gasNew) {
      if (replay.gas) unpackField(replay.gas, reelField.d, reelField.owner);
      else { reelField.d.fill(0); reelField.owner.fill(-1); }
    }
  }

  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < s.players.length; i++) {
    const p = s.players[i], mesh = meshes[i];
    if (!mesh) continue;
    s.pos(i, rp);
    let yaw = i === s.me ? input.yaw : rp.yaw;
    let visible = p.alive && !p.gone && !(i === s.me && input.camMode === 'first');
    let slip = p.alive ? p.slipKind : 0;
    if (i === s.me) { mx = rp.x; my = rp.y; mz = rp.z; }
    if (replay) {
      const q = killcam.poseOf(replay, i);
      if (q) { rp.x = q.x; rp.y = q.y; rp.z = q.z; yaw = q.yaw; visible = q.visible; slip = q.slip; }
      else visible = false;
    }
    mesh.setColor(p.team >= 0 ? TEAM_COLORS[p.team] : faceColor(s.faces[i]));
    mesh.setVisible(visible);
    mesh.setStatus(!replay && p.alive && p.protT > 0);
    if (!replay) popups.follow(i, rp.x, rp.y, rp.z);
    popups.held(i, visible && !replay && i !== s.me ? p.special : 0, rp.x, rp.y, rp.z, clock);
    // sliding on a turd leaves a brown skid mark
    if (!replay && p.alive && p.slipKind === 1 && p.phys.grounded) fx.skid(i, rp.x, rp.y - TUNING.player.radius, rp.z);
    else fx.endSkid(i);
    mesh.update(rp.x, rp.y, rp.z, yaw, p.phys.vx, p.phys.vz, p.phys.grounded, adt, s.world, cam.position, slip);
    mesh.setHp(p.hp / TUNING.hp.max);
  }

  // record the match for the highlight reel
  if (live) {
    killcam.record(dt, s.players.length, (i, out, o) => {
      const p = s.players[i];
      s.pos(i, rp2);
      out[o] = rp2.x; out[o + 1] = rp2.y; out[o + 2] = rp2.z;
      out[o + 3] = i === s.me ? input.yaw : rp2.yaw;
      out[o + 4] = p.alive && !p.gone ? 1 : 0;
      out[o + 5] = p.alive ? p.slipKind : 0;
    }, s.puffs, puffRadius, puffStrength, s.turds, s.shots, s.field);
  }

  gas.update(replay ? killcam.puffs(replay) : s.puffs, s.players, s.me, clock);
  if (s.field !== fogField) { fogField = s.field; gasFog.setField(fogField); }
  gasFog.update(replay ? reelField : s.field, s.players, s.me, s.config.mode === 'tdm', clock);
  turdMeshes.update(replay ? killcam.turds(replay) : s.turds, clock);
  pickupMeshes?.update(s.pickups, clock);
  worldView?.update(dt, clock);
  fx.update(adt);
  popups.update(dt);
  popups.shotsUpdate(replay ? killcam.shots(replay) : s.shots, dt, clock);
  ringMesh.visible = s.match.ring > 0;
  if (ringMesh.visible) ringMesh.scale.set(s.match.ring, 1, s.match.ring);
  updateHud(s, dt);

  // dead: watch someone else until the respawn — your killer, or (last sphere standing) a survivor
  let camMode = input.camMode;
  spectateEl.textContent = '';
  if (!me.alive && phase !== 'results') {
    const ok = (id: number) => id >= 0 && id !== s.me && !!s.players[id]?.alive && !s.players[id].gone;
    if (s.config.mode === 'lss' && phase !== 'warmup' && !ok(specId)) specId = s.players.find((p) => ok(p.id))?.id ?? -1;
    if (ok(specId)) {
      s.pos(specId, rp);
      mx = rp.x; my = rp.y; mz = rp.z;
      camMode = 'third';
      spectateEl.textContent = `watching ${s.players[specId].name}`;
    }
  }

  if (replay) killcam.camera(cam, replay, dt);
  else updateCamera(cam, camMode, mx, Math.max(my, -2), mz, input.yaw, input.pitch, s.world, dt);
  if (shakeT > 0) {
    shakeT -= dt;
    const k = shakeT * 0.5;
    cam.position.x += (Math.random() - 0.5) * k;
    cam.position.y += (Math.random() - 0.5) * k;
    cam.position.z += (Math.random() - 0.5) * k;
  }

  // speed feel: FOV widens with speed + kicks on megas/pads, speed lines past sprint speed
  const speed = me.alive ? Math.hypot(me.phys.vx, me.phys.vy * 0.5, me.phys.vz) : 0;
  const fx_ = settings.speedFx && !replay;
  fovKick = Math.max(0, fovKick - dt * 18);
  const fovTarget = settings.fov + (fx_ ? Math.min(14, Math.max(0, speed - 7.5) * 1.3) + fovKick : 0);
  fovNow += (fovTarget - fovNow) * Math.min(1, dt * 8);
  if (Math.abs(cam.fov - fovNow) > 0.05) { cam.fov = fovNow; cam.updateProjectionMatrix(); }
  const lines = fx_ ? Math.min(0.75, Math.max(0, (speed - 9.5) / 9)) : 0;
  speedEl.style.opacity = lines.toFixed(2);
  if (lines > 0) speedEl.style.transform = `rotate(${(clock * 47) % 9}deg)`;

  // vignette: your own farts in first person, or standing in someone's gas
  let vig = 0;
  if (me.alive && !replay) {
    if (input.camMode === 'first' && me.farting) vig = 0.45;
    if (s.field) {
      const g = sampleField(s.field, me.phys.x, me.phys.z, gasSample);
      const o = g.owner >= 0 ? s.players[g.owner] : undefined;
      const friendly = !o || g.owner === s.me || (o.team >= 0 && o.team === me.team);
      if (!friendly && me.phys.y - TUNING.player.radius <= g.top) vig = Math.max(vig, Math.min(0.8, g.d * 0.6));
    }
  }
  vignetteEl.style.opacity = vig.toFixed(2);

  gasFog.render(cam);
}

{
  const invite = new URLSearchParams(location.search).get('room');
  if (invite) { codeEl.value = invite.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5); screen = 'multiplayer'; }
}
// first screen: the title menu over the title scene
refreshMenu();
requestAnimationFrame(frame);

// debug hook for automated browser tests
(window as unknown as Record<string, unknown>).__faa = { get src() { return src; }, input, cam, creator };
