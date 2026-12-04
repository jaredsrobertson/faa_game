// Fart Attack client: frame loop and bootstrap. The rest lives in app/.
import * as THREE from 'three';

import { TUNING } from '../../shared/src/tuning';
import { puffRadius, puffStrength, type SimEvent } from '../../shared/src/sim';
import { sampleField, unpackField } from '../../shared/src/gasfield';
import type { PlayerInput } from '../../shared/src/physics';
import { TEAM_COLORS, faceColor } from '../../shared/src/face';
import type { Pos } from './audio';
import type { GasField } from '../../shared/src/gasfield';
import { updateCamera } from './camera';
import { aimFrame } from './app/aim';
import { st } from './app/state';
import { drainChat } from './app/chat';
import { centerEl, chatBox, chatInput, killcamEl, matchBar, menuStatus, overlay, put, reelFade, session, spectateEl, speedEl, vignetteEl } from './app/dom';
import { HERE, at, handleEvents, igniteFx, rp, rp2 } from './app/events';
import { updateTutorial } from './app/tutorial';
import { showReel, updateHud } from './app/hud';
import { lobbyFrame, renderLobby, renderResults } from './app/lobby';
import { currentPanel, shownPanel } from './app/menus';
import { netAlive, netOf, refreshMenu } from './app/common';
import { bodyColor, ensureBuilt, meshes, pickupMeshes, setSource, src, worldView } from './app/session';
import { debugFrame } from './app/debug';
import { padNav } from './app/padnav';
import { A11Y } from './a11y';
import { NOBODY, adaptResolution, announcer, audio, cam, codeEl, creator, fx, gas, gasFog, input, killcam, popups, renderer, ringMesh, scene, settings, title, turdMeshes } from './app/stage';

let reelField: GasField | null = null; // settled gas as recorded, shown during the reel

let reelCaption = '';

// ---------- loop ----------
let last = performance.now();
let clock = 0;
let sessionT = 0;
let menuT = 0;
const frameEvents: SimEvent[] = [];
const TITLE_POS: Pos = { vol: 0.3, pan: 0 };
const farD: number[] = [], farSort: number[] = [];
const gasSample = { d: 0, top: 0, surf: 0, owner: -1 };
const idle = (): PlayerInput => ({ forward: 0, strafe: 0, yaw: input.yaw, jump: false });
const sample = (): PlayerInput => {
  if (!(input.active && document.activeElement !== chatInput)) return st.lobbyFart ? { ...idle(), lobby: true } : idle();
  const inp = input.sample();
  if (inp.special) inp.target = st.lockId;
  return inp;
};

// title screen: tell the CSS where the line-up's heads and feet are on screen (logo goes above, menu below)
const projV = new THREE.Vector3();
let titleTop = -1, titleBot = -1;
function layoutTitle(): void {
  cam.updateMatrixWorld();
  const a = title.anchor, h = innerHeight;
  const top = Math.round((1 - projV.set(a.x, 1.05, a.z).project(cam).y) / 2 * h);
  const bot = Math.round((1 - projV.set(a.x, 0, a.z).project(cam).y) / 2 * h);
  if (top !== titleTop) { titleTop = top; overlay.style.setProperty('--chartop', `${top}px`); }
  if (bot !== titleBot) { titleBot = bot; overlay.style.setProperty('--charbot', `${bot}px`); }
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  if (document.visibilityState === 'visible') adaptResolution(dt); // (unclamped: it tells a slow frame from a pause)
  debugFrame(dt, src);
  if (dt > 0.1) dt = 0.1;
  st.dt = dt;
  clock += dt;
  st.clock = clock;
  input.update(dt);
  padNav();
  creator.frame(dt);

  const s = src;
  const net = netOf(s);
  chatBox.classList.toggle('hidden', !netAlive(net));
  if (net) drainChat(net);
  if (net && (net.status === 'error' || net.status === 'closed')) {
    const msg = net.statusText;
    session.clear();
    if (input.playing) input.pause();
    st.sub = null;
    st.screen = 'multiplayer';
    setSource(null);
    menuStatus.textContent = msg;
    return;
  }

  // overlay content changes while paused (lobby updates, phase changes)
  menuT -= dt;
  if (!input.active && menuT <= 0) {
    menuT = 0.25;
    if (net && currentPanel() === 'lobby') renderLobby(net);
    if (net && shownPanel === 'results' && s?.results) renderResults(s.results); // rematch votes
    if (currentPanel() !== shownPanel) refreshMenu();
  }

  lobbyFrame(net, shownPanel === 'lobby', dt, clock);

  frameEvents.length = 0;
  // solo hitstop: the whole world holds its breath for a few frames on kills / mega hits
  let simDt = dt;
  if (st.hitstopT > 0 && s && !s.online) { st.hitstopT -= dt; simDt = 0; }
  if (s) s.update(simDt, input.active, sample, frameEvents);

  if (!s || !ensureBuilt(s)) {
    updateTutorial(null, frameEvents, dt, false);
    centerEl.textContent = net?.status === 'connecting' ? 'connecting…' : '';
    if (title.active) {
      // title screen: the line-up idles, farts, spins and jumps
      title.showLogo = st.screen === 'titlemenu';
      title.placeCamera(cam, clock);
      layoutTitle();
      title.update(dt, clock, cam.position);
      gas.update(title.puffs, NOBODY, -2, clock);
      for (let i = 0; i < 4; i++) audio.setFarting(100 + i, title.farting[i] && !document.hidden && st.screen === 'titlemenu' && !st.gated, TITLE_POS); // quiet once you're in a menu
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
  if (phase !== st.lastPhase) {
    if (phase === 'results' && input.playing) input.pause();
    if (phase === 'results') showReel(killcam.startReel());
    else if (st.lastPhase === 'results') { killcam.reset(); showReel(false); }
    if (phase === 'countdown' || (phase === 'playing' && st.lastPhase === 'warmup')) announcer.reset();
    st.lastPhase = phase;
    refreshMenu();
  }

  handleEvents(s, frameEvents);
  updateTutorial(s, frameEvents, dt, input.active);
  const me = s.players[s.me];
  const live = phase === 'playing' || phase === 'sudden';

  // fart voices: the 8 nearest farters (no allocations)
  let nFar = 0;
  for (const p of s.players) {
    if (!p.alive || !(p.farting || (p.id === s.me && st.lobbyFart))) { farD[p.id] = Infinity; continue; }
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
    for (const d of replay.deaths) fx.gibs(d.x, d.y, d.z, bodyColor(s, d.id));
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
    if (!replay) popups.follow(i, rp.x, rp.y, rp.z, cam.position);
    popups.held(i, visible && !replay && i !== s.me ? p.special : 0, rp.x, rp.y, rp.z, clock);
    // sliding on a turd leaves a brown skid mark
    if (!replay) fx.track(i, rp.x, rp.y, rp.z, p.phys.grounded, p.alive, adt); // contrail while flying, flames while burning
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
  if (s.field !== st.fogField) { st.fogField = s.field; gasFog.setField(st.fogField); }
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
    if (s.config.mode === 'lss' && phase !== 'warmup' && !ok(st.specId)) st.specId = s.players.find((p) => ok(p.id))?.id ?? -1;
    if (ok(st.specId)) {
      s.pos(st.specId, rp);
      mx = rp.x; my = rp.y; mz = rp.z;
      camMode = 'third';
      spectateEl.textContent = `watching ${s.players[st.specId].name}${s.config.mode === 'lss' && phase !== 'warmup' ? ' · you are back in next round' : ''}`;
    }
  }

  if (replay) killcam.camera(cam, replay, dt);
  else updateCamera(cam, camMode, mx, Math.max(my, -2), mz, input.yaw, input.pitch, s.world, dt);
  aimFrame(s, cam, !replay && input.active);
  if (st.shakeT > 0) {
    st.shakeT -= dt;
    const k = st.shakeT * 0.5 * A11Y.shake;
    cam.position.x += (Math.random() - 0.5) * k;
    cam.position.y += (Math.random() - 0.5) * k;
    cam.position.z += (Math.random() - 0.5) * k;
  }

  // speed feel: FOV widens with speed + kicks on megas/pads, speed lines past sprint speed
  const speed = me.alive ? Math.hypot(me.phys.vx, me.phys.vy * 0.5, me.phys.vz) : 0;
  const fx_ = settings.speedFx && !replay;
  st.fovKick = Math.max(0, st.fovKick - dt * 18);
  const fovTarget = settings.fov + (fx_ ? Math.min(14, Math.max(0, speed - 10.5) * 1.3) + st.fovKick : 0);
  st.fovNow += (fovTarget - st.fovNow) * Math.min(1, dt * 8);
  if (Math.abs(cam.fov - st.fovNow) > 0.05) { cam.fov = st.fovNow; cam.updateProjectionMatrix(); }
  const lines = fx_ ? Math.min(0.75, Math.max(0, (speed - 12) / 9)) : 0;
  speedEl.style.opacity = lines.toFixed(2);
  if (lines > 0) speedEl.style.transform = `rotate(${(clock * 47) % 9}deg)`;

  // vignette: your own farts in first person, or standing in someone's gas
  let vig = 0;
  if (me.alive && !replay) {
    if (input.camMode === 'first' && me.farting) vig = 0.45;
    if (s.field) {
      const g = sampleField(s.field, me.phys.x, me.phys.y - 0.5, me.phys.z, gasSample);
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
  if (invite) { codeEl.value = invite.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5); st.screen = 'multiplayer'; st.gated = false; }
}
// first screen: the title menu over the title scene
refreshMenu();
requestAnimationFrame(frame);
// lift the boot cover once the display font is in and the scene has drawn with it (never wait longer than 3 s)
{
  const reveal = () => requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove('boot')));
  const fonts = document.fonts ? document.fonts.load('400 40px Bungee') : Promise.resolve([]);
  Promise.race([fonts, new Promise((r) => setTimeout(r, 3000))]).then(reveal, reveal);
}

// debug hook for automated browser tests
// test hook: only on a developer's machine, or when asked for with ?debug
if (/^(localhost|127\.0\.0\.1|)$/.test(location.hostname) || /[?&]debug\b/.test(location.search)) {
  (window as unknown as Record<string, unknown>).__faa = { get src() { return src; }, input, cam, creator, killcam, scene };
}
