// The stage: renderer, scene, camera and the long-lived singletons (audio, input, effects...), plus settings.

import * as THREE from 'three';
import type { SimPlayer } from '../../../shared/src/sim';
import { Input } from '../input';
import { Effects } from '../fx';
import { Announcer, VO_CLIPS } from '../announcer';
import { KillCam } from '../killcam';
import { TitleScene } from '../titleScene';
import { Popups } from '../popups';
import { GasMesh } from '../gasMesh';
import { GasFog } from '../gasFog';
import { GameAudio } from '../audio';
import { TurdMeshes } from '../turdMesh';
import { Creator } from '../creator';
import { RETROS, loadSettings, buildSettingsPanel, type Settings } from '../settings';
import { Music } from '../music';
import { SHADOWS } from '../toon';
import { st } from './state';
import { createRes, stepRes } from '../resscale';
import { A11Y } from '../a11y';
import { TEAM_COLORS } from '../../../shared/src/face';
import { $ } from './dom';

export const music = new Music();

// ---------- renderer / scene ----------
const canvas = $('game') as HTMLCanvasElement;
export const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a0f2c);
scene.fog = new THREE.Fog(0x1a0f2c, 45, 175);

// key light: the planet in the sky (cold); floodlights are part of each arena. Low, purple ambient: a night on the moon
export const sun = new THREE.DirectionalLight(0xc9c0ff, 1.7);
sun.position.set(30, 60, 15);
// one shadow map over the whole arena (70 m across)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -52, right: 52, top: 52, bottom: -52, near: 5, far: 150 });
sun.shadow.bias = -0.0002;
sun.shadow.normalBias = 0.015;
const ambient = new THREE.HemisphereLight(0x8a7fc0, 0x3a2a30, 0.9);
scene.add(sun, ambient);

// a new arena: key light from its planet, fog in its sky colour
export function applyLook(fog: number, keyDir: THREE.Vector3): void {
  (scene.background as THREE.Color).setHex(fog);
  (scene.fog as THREE.Fog).color.setHex(fog);
  sun.position.copy(keyDir).normalize().multiplyScalar(70);
  if (sun.position.y < 30) sun.position.y = 30; // never so low the shadows stretch across the whole arena
}

export const cam = new THREE.PerspectiveCamera(85, 1, 0.1, 300);

function resize(): void {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  // menus are laid out for 1280x720; a smaller window gets the same menu, scaled down
  document.documentElement.style.setProperty('--mz', Math.min(1, w / 1280, h / 720).toFixed(3));
}
window.addEventListener('resize', resize);
// GPU reset / laptop sleep: let three.js rebuild its state instead of leaving a dead canvas
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { resize(); });
resize();

export const gas = new GasMesh(scene);
export const gasFog = new GasFog(renderer, scene);
export const turdMeshes = new TurdMeshes(scene);
export const fx = new Effects(scene);
export const audio = new GameAudio();
export const input = new Input(canvas);
export const announcer = new Announcer(audio);
audio.preload([...VO_CLIPS, 'wee', 'aaa']);
export const killcam = new KillCam();
export const title = new TitleScene(scene, applyLook);
export const popups = new Popups(scene);
export const NOBODY: SimPlayer[] = [];

// stench ring wall
export const ringMesh = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 9, 72, 1, true),
  new THREE.MeshBasicMaterial({ color: 0x8fbf3a, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
);
ringMesh.position.y = 3;
ringMesh.visible = false;
scene.add(ringMesh);

// ---------- settings ----------
export const settings: Settings = loadSettings();

// render scale: quality sets the ceiling, dynamic resolution backs off when frames run long
let resScale = 1;
const res = createRes();
const basePixelRatio = () => (settings.quality === 'low' ? 0.6 : settings.quality === 'medium' ? 0.85 : 1) * Math.min(2, window.devicePixelRatio);

function applyPixelRatio(): void {
  renderer.setPixelRatio(basePixelRatio() * resScale);
  resize();
}

function applySettings(s: Settings): void {
  input.sens = s.sens;
  input.invertY = s.invertY;
  input.padSens = s.padSens;
  input.binds = s.binds;
  A11Y.shake = s.shake;
  A11Y.calm = s.calmFlashes;
  TEAM_COLORS[0] = s.colorblind ? 0xf09a1e : 0xe0503c; // red -> orange: apart from blue for every common colour blindness
  TEAM_COLORS[1] = s.colorblind ? 0x2f6fe6 : 0x3c78e0;
  hudWant = s.hudScale; fitHud();
  cam.fov = s.fov;
  st.fovNow = s.fov;
  cam.updateProjectionMatrix();
  audio.setVolumes(s.master, s.farts, s.announcer);
  music.setVolume(s.music * s.master); // the file is mastered quiet (-18 LUFS) so it sits under the game
  gasFog.setQuality(s.quality);
  gasFog.retro = RETROS.indexOf(s.retro);
  SHADOWS.on = sun.castShadow = s.quality !== 'low'; // real shadows; without them spheres get a painted blob
  resScale = res.scale = 1;
  applyPixelRatio();
  input.onStateChange(); // key caps and hints follow the bindings
}
applySettings(settings);
buildSettingsPanel($('settings'), settings, applySettings);

// ---------- character ----------
export const creator = new Creator($('preview') as HTMLCanvasElement, $('creatorcontrols'), () => { /* saved inside */ });
export const nameEl = $('name') as HTMLInputElement, codeEl = $('code') as HTMLInputElement;
// dynamic resolution: drop render scale when frames run long, recover when the machine keeps up (see resscale.ts)
export function adaptResolution(rawDt: number): void {
  if (!stepRes(res, rawDt)) return;
  resScale = res.scale;
  applyPixelRatio();
}
export const renderScale = (): number => resScale;

// HUD size: the player's choice, held back on small windows where a bigger HUD would run into itself
let hudWant = 1;
function fitHud(): void {
  const room = Math.max(1, Math.min(innerHeight / 620, innerWidth / 1100));
  document.documentElement.style.setProperty('--hud-scale', String(Math.min(hudWant, room)));
}
addEventListener('resize', fitHud);
