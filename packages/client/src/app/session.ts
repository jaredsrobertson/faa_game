// The current match (solo or online) and the meshes built for it.

import * as THREE from 'three';
import type { World } from '../../../shared/src/world';
import { defaultConfig, type MatchConfig } from '../../../shared/src/match';
import { buildWorldMeshes, disposeGroup, type WorldView } from '../worldMesh';
import { PlayerMesh } from '../playerMesh';
import { PickupMeshes } from '../pickupMesh';
import { resetCamera } from '../camera';
import type { GameSource } from '../game';
import { TEAM_COLORS, faceColor } from '../../../shared/src/face';
import { st } from './state';
import { resetCoach } from './coach';
import { chatLog, feedEl, seedEl, store } from './dom';
import { bannerQueue, showReel } from './hud';
import { refreshMenu } from './menus';
import { announcer, audio, fx, gasFog, input, killcam, popups, scene } from './stage';

// ---------- current match + its meshes ----------
export let src: GameSource | null = null;
let builtWorld: World | null = null;
export let worldView: WorldView | null = null;
export let pickupMeshes: PickupMeshes | null = null;
export let meshes: PlayerMesh[] = [];
let meshRoster = -1, meshCount = -1;

export const solo: MatchConfig = (() => {
  try { return { ...defaultConfig(), ...JSON.parse(store.get('faa.solo') ?? '{}') }; } catch { return defaultConfig(); }
})();

function clearScene(): void {
  for (const m of meshes) m.dispose();
  meshes = [];
  if (worldView) { scene.remove(worldView.group); disposeGroup(worldView.group); worldView = null; }
  if (pickupMeshes) { scene.remove(pickupMeshes.group); disposeGroup(pickupMeshes.group); pickupMeshes = null; }
  builtWorld = null; meshRoster = -1; meshCount = -1;
  gasFog.setField(null); st.fogField = null;
  fx.clear();
  popups.clear();
  killcam.reset();
  showReel(false);
  announcer.reset();
  bannerQueue.length = 0;
  resetCoach();
}

export function setSource(s: GameSource | null): void {
  if (src) src.dispose();
  clearScene();
  audio.stopAll();
  feedEl.innerHTML = '';
  chatLog.innerHTML = '';
  st.lastPhase = '';
  st.lastResults = null;
  resetCamera();
  src = s;
  refreshMenu();
}

export function ensureBuilt(s: GameSource): boolean {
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

// a player's body color as drawn (team color in team modes)
export const bodyColor = (s: GameSource, id: number): number => {
  const p = s.players[id];
  return p && p.team >= 0 ? TEAM_COLORS[p.team] : faceColor(s.faces[id]);
};
