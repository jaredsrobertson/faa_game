// Turns sim events into sound, effects, HUD text and highlight clips.

import { TUNING } from '../../../shared/src/tuning';
import type { SimEvent } from '../../../shared/src/sim';
import type { Callout } from '../announcer';
import { SPECIAL_ICON } from '../icons';
import { SPECIAL_CUSHION, SPECIAL_NAMES, SPECIAL_ROCKET } from '../../../shared/src/sim';
import type { Pos } from '../audio';
import type { GameSource, RenderPos } from '../game';
import { st } from './state';

import { DECAL } from '../fx';
import { DEATH_ICON, PICKUP_POP, SPECIAL_HELP, banner, feed, hitMarker, pop, pun, showDamageDir, stamp } from './hud';
import { bodyColor, meshes } from './session';
import { announcer, audio, cam, fx, input, killcam, popups } from './stage';

// positional sound: distance falloff + stereo side relative to where the camera looks
const scratchPos: Pos = { vol: 0, pan: 0 };

export function at(x: number, z: number, range = 75): Pos { // the arena is 70 m across: what you can see, you can hear
  const dx = x - cam.position.x, dz = z - cam.position.z;
  const d = Math.hypot(dx, dz);
  scratchPos.vol = Math.max(0, 1 - d / range);
  scratchPos.pan = d < 0.5 ? 0 : ((dx * Math.cos(input.yaw) - dz * Math.sin(input.yaw)) / d) * 0.8;
  return scratchPos; // shared scratch: use it before the next call
}

export const HERE: Pos = { vol: 1, pan: 0 };

const atPlayer = (s: GameSource, id: number, range = 75): Pos => {
  if (id === s.me) return HERE;
  const p = s.players[id];
  if (!p) { scratchPos.vol = 0; scratchPos.pan = 0; return scratchPos; }
  return at(p.phys.x, p.phys.z, range);
};

// launch voices: "weee" when a mega launches its own farter (nothing else), "AAAA" when someone else sends you flying
const voiceT: number[] = [];
function voice(s: GameSource, id: number, kind: 'wee' | 'aaa', force = false): void {
  if (!force && st.clock - (voiceT[id] ?? -9) < 4) return;
  voiceT[id] = st.clock;
  audio.scream(kind, id, atPlayer(s, id, 140));
}
export let deathText = '';
export const rp: RenderPos = { x: 0, y: 0, z: 0, yaw: 0 };
export const rp2: RenderPos = { x: 0, y: 0, z: 0, yaw: 0 };
let lastKillT = -9;
const COMBOS: Record<string, [string, string]> = { airmail: ['AIR MAIL!', 'airmail'], slipnblast: ['SLIP \'N BLAST!', 'slipnblast'], flambe: ['FLAMBÉ!', 'flambe'] };

export function handleEvents(s: GameSource, events: SimEvent[]): void {
  const me = s.players[s.me];
  for (const e of events) {
    if (e.type === 'announce') { banner(e.text, e.big ? 2.4 : 1.6, '', true); continue; }
    if (e.type === 'ignite') { killcam.ignition(e.x, e.y, e.z, e.cells); igniteFx(s, e.x, e.y, e.z, e.cells); continue; }
    const mesh = meshes[e.id];
    if (!mesh) continue;
    switch (e.type) {
      case 'puff': mesh.kickButt(0.5); break;
      case 'mega': {
        audio.mega(atPlayer(s, e.id, 110));
        voice(s, e.id, 'wee');
        mesh.kickButt(1.6);
        fx.mega(e.x, e.y, e.z);
        const d = Math.hypot(e.x - me.phys.x, e.y - me.phys.y, e.z - me.phys.z);
        if (d < 9) { st.shakeT = Math.max(st.shakeT, 0.35 * (1 - d / 12)); st.fovKick = Math.max(st.fovKick, 9 * (1 - d / 9)); }
        if (e.id === s.me) st.fovKick = 12;
        break;
      }
      case 'hit':
        mesh.flash(e.cause === 'gas');
        if (e.cause === 'fire') fx.burning(e.id);
        if (e.id === s.me) { audio.hit(); showDamageDir(s); }
        else if (e.by === s.me) {
          audio.tick(e.cause === 'mega' ? 1 : 0.4);
          hitMarker(false);
          if (e.dmg > 0) popups.num(e.id, e.dmg, e.cause === 'gas' ? 1 : 1.6);
          if (e.cause === 'mega') st.shakeT = Math.max(st.shakeT, 0.14);
          if (e.cause === 'mega' && !s.online) st.hitstopT = Math.max(st.hitstopT, 0.05);
        }
        break;
      case 'death': {
        const v = s.players[e.id];
        const k = e.by >= 0 ? s.players[e.by] : null;
        const roll = Math.random();
        const line = pun(e.cause, k?.name ?? null, v.name, roll);
        if (e.cause !== 'pit' && e.cause !== 'edge') { // (those fall out of sight instead)
          fx.gibs(v.phys.x, v.phys.y, v.phys.z, bodyColor(s, e.id));
          killcam.death(e.id, v.phys.x, v.phys.y, v.phys.z);
        }
        feed(line, e.id === s.me || e.by === s.me, DEATH_ICON[e.cause]);
        // highlight reel: every credited kill is a candidate clip, the juicy ones score higher
        if (k && e.by !== e.id && e.cause !== 'ring') {
          const chain = st.clock - (lastKillBy[e.by] ?? -9) < 4;
          lastKillBy[e.by] = st.clock;
          const score = 1 + (e.cause === 'mega' ? 1 : 0) + (e.cause === 'edge' || e.cause === 'pit' || e.cause === 'turd' ? 2 : 0)
            + (chain ? 2 : 0) + (e.id === s.me || e.by === s.me ? 3 : 0);
          killcam.kill(e.by, e.id, line, score);
        }
        if (e.id === s.me) {
          audio.death();
          const t = pun(e.cause, k?.name ?? null, 'you', roll);
          deathText = t.charAt(0).toUpperCase() + t.slice(1);
          stamp(e.cause === 'pit' || e.cause === 'edge' ? 'SPACED' : e.cause === 'fire' ? 'TOASTED' : e.cause === 'mega' ? 'BLASTED' : e.cause === 'turd' ? 'FLATTENED' : 'GASSED');
          if (!s.online) st.hitstopT = Math.max(st.hitstopT, 0.14);
          st.specId = e.by !== e.id ? e.by : -1;
        } else if (e.by === s.me) {
          audio.kill();
          hitMarker(true);
          const chain = st.clock - lastKillT < 4;
          lastKillT = st.clock;
          pop(`+1  ${v.name}`, chain);
          if (!s.online) st.hitstopT = Math.max(st.hitstopT, 0.06);
        }
        break;
      }
      case 'respawn':
        if (e.id === s.me) { input.yaw = s.players[e.id].phys.yaw; input.pitch = -0.15; }
        break;
      case 'jump': if (e.id === s.me) audio.jump(); break;
      case 'land': {
        mesh.land(e.impact);
        const ph = s.players[e.id].phys;
        fx.landHard(ph.x, ph.y - TUNING.player.radius, ph.z, e.impact);
        break;
      }
      case 'bump': {
        mesh.bump(e.axis, e.strength);
        if (Math.abs(e.strength) > 9) { const ph = s.players[e.id].phys; fx.dust(ph.x, ph.y - TUNING.player.radius, ph.z, Math.abs(e.strength) * 0.6); }
        break;
      }
      case 'check': {
        audio.check(atPlayer(s, e.id), e.strength);
        mesh.bump('x', e.strength * 0.6);
        meshes[e.by]?.bump('z', e.strength * 0.4);
        if (e.id === s.me) { st.shakeT = Math.max(st.shakeT, 0.22); showDamageDir(s); }
        if (e.by === s.me) { hitMarker(false); st.fovKick = Math.max(st.fovKick, 4); }
        break;
      }
      case 'pad':
        audio.pad(atPlayer(s, e.id));
        mesh.land(14);
        if (e.id === s.me) st.fovKick = Math.max(st.fovKick, 7);
        break;
      case 'pickup': {
        const sp = e.kind === 'box' ? e.special ?? 0 : 0;
        if (sp) popups.pop(e.id, SPECIAL_ICON[sp], SPECIAL_NAMES[sp], '#fff1c4');
        else { const [ic, text, color] = PICKUP_POP[e.kind]; popups.pop(e.id, ic, text, color); }
        if (e.id === s.me) { audio.pickup(); if (sp) feed(SPECIAL_HELP[sp], true); }
        break;
      }
      case 'special':
        audio.toss(atPlayer(s, e.id));
        mesh.bump('z', 6);
        break;
      case 'launch': // sent flying by someone
        fx.launched(e.id);
        voice(s, e.id, 'aaa', true);
        if (e.by === s.me) { st.shakeT = Math.max(st.shakeT, 0.2); st.fovKick = Math.max(st.fovKick, 6); pop('LAUNCHED!', true); }
        if (e.id === s.me) st.shakeT = Math.max(st.shakeT, 0.4);
        break;
      case 'curse': {
        if (e.kind === SPECIAL_CUSHION) break; // its 'cushion' event says it
        audio.curse(atPlayer(s, e.id));
        if (e.kind === SPECIAL_ROCKET) voice(s, e.id, 'aaa', true);
        popups.pop(e.id, SPECIAL_ICON[e.kind], SPECIAL_NAMES[e.kind] + '!', '#ff7a2e');
        const by = s.players[e.by]?.name ?? 'someone';
        if (e.id === s.me) { feed(`${by} hit you with ${SPECIAL_NAMES[e.kind]}`, true); st.shakeT = Math.max(st.shakeT, 0.2); }
        else if (e.by === s.me) { feed(`${SPECIAL_NAMES[e.kind]} landed on ${s.players[e.id].name}`, true); hitMarker(false); }
        break;
      }
      case 'cushion': {
        audio.whoopee(atPlayer(s, e.id));
        popups.pop(e.id, 'cushion', 'PFFFRRT!', '#ff5fa2');
        const by = s.players[e.by]?.name ?? 'someone';
        if (e.id === s.me) feed(`You sat on ${by}'s whoopee cushion`, true);
        else if (e.by === s.me) { feed(`${s.players[e.id].name} sat on your whoopee cushion`, true); hitMarker(false); }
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
  // combos: one callout per move (FLAMBÉ reports every enemy it caught)
  const seenCombo = new Set<string>();
  for (const e of events) {
    if (e.type !== 'combo' || seenCombo.has(e.id + e.kind)) continue;
    seenCombo.add(e.id + e.kind);
    const [title, clip] = COMBOS[e.kind];
    const who = s.players[e.id]?.name ?? '?', vic = s.players[e.victim]?.name ?? '?';
    const caught = e.kind === 'flambe' ? events.filter((x) => x.type === 'combo' && x.id === e.id && x.kind === 'flambe').length : 0;
    banner(title, 2, e.kind === 'flambe' ? `${who} torched ${caught}` : `${who} on ${vic}`, true);
    announcer.say(clip);
    feed(e.kind === 'flambe' ? `${who} pulled a ${title} on ${caught}` : `${who} pulled a ${title} on ${vic}`, e.id === s.me || e.victim === s.me);
    if (e.id === s.me) { st.shakeT = Math.max(st.shakeT, 0.3); st.fovKick = Math.max(st.fovKick, 8); }
  }
  const calls: Callout[] = announcer.process(st.dt, events, s.players, s.me, s.match.phase);
  for (const c of calls) banner(c.text, c.big ? 2.2 : 1.5, c.sub, true);
}

// ---------- kill cam ----------
// burning gas: fireballs spread outward from where the match landed
export function igniteFx(s: GameSource, x: number, y: number, z: number, cells: number[], inReplay = false): void {
  const f = s.field;
  fx.fire(x, y, z, 1.2, 0, 5);
  if (f) {
    const per = cells.length > 200 ? 1 : 2;
    for (const i of cells) {
      const cx = f.origin + ((i % f.n) + 0.5) * f.cell, cz = f.origin + (((i / f.n) | 0) + 0.5) * f.cell;
      fx.fire(cx, f.surf[i] + 0.3, cz, f.cell * 1.3, Math.hypot(cx - x, cz - z) * 0.03, per);
      if (!inReplay && Math.random() < 0.35) fx.decal(cx, f.surf[i], cz, f.cell * 1.6, DECAL.burn); // it leaves burn marks
    }
  }
  if (inReplay) return;
  audio.boom(at(x, z, 110), cells.length);
  const me = s.players[s.me];
  const d = Math.hypot(x - me.phys.x, z - me.phys.z);
  if (cells.length > 4 && d < 25) { st.shakeT = Math.max(st.shakeT, 0.4 * (1 - d / 25)); st.fovKick = Math.max(st.fovKick, 8 * (1 - d / 25)); }
}

const lastKillBy: number[] = [];
