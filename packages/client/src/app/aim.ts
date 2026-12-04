// Aiming help, every frame:
// - holding a special: the enemy nearest the middle of the screen gets a red lock-on; E throws at them
// - mega bar full: enemies inside the blast get an orange bracket on their health bar, the crosshair shows
//   how many, and an arrow at the screen edge points to any that are behind you
import * as THREE from 'three';
import { TUNING } from '../../../shared/src/tuning';
import { segmentBlocked } from '../../../shared/src/world';
import { SPECIAL_NONE, sameTeam } from '../../../shared/src/sim';
import type { GameSource } from '../game';
import { $ } from './dom';
import { meshes } from './session';
import { st } from './state';

const LOCK_RANGE = TUNING.special.seekRange;
const LOCK_CONE = Math.cos(THREE.MathUtils.degToRad(22)); // how far off centre the lock still reaches
const lockEl = $('lock'), crossEl = $('crosshair'), arrowsEl = $('megaarrows');
const v = new THREE.Vector3(), fwd = new THREE.Vector3();
const arrows: HTMLElement[] = [];

function arrow(i: number): HTMLElement {
  while (arrows.length <= i) { const a = document.createElement('div'); a.className = 'marrow'; arrowsEl.append(a); arrows.push(a); }
  return arrows[i];
}

export function aimFrame(s: GameSource | null, cam: THREE.PerspectiveCamera, on: boolean): void {
  st.lockId = -1;
  let inRange = 0, arrowN = 0;
  const me = s && on ? s.players[s.me] : null;
  if (s && me && me.alive) {
    cam.getWorldDirection(fwd);
    const wantLock = me.special !== SPECIAL_NONE;
    const megaReady = me.bar >= 100;
    let bestDot = LOCK_CONE;
    for (const p of s.players) {
      const mesh = meshes[p.id];
      if (p.id === s.me || !p.alive || p.gone || sameTeam(p, me)) { mesh?.setInRange(false); continue; }
      const dx = p.phys.x - me.phys.x, dy = p.phys.y - me.phys.y, dz = p.phys.z - me.phys.z;
      const d = Math.hypot(dx, dy, dz);
      // lock-on: nearest to the screen's centre, seen from the camera
      if (wantLock && d < LOCK_RANGE) {
        v.set(p.phys.x - cam.position.x, p.phys.y - cam.position.y, p.phys.z - cam.position.z).normalize();
        const dot = v.dot(fwd);
        if (dot > bestDot) { bestDot = dot; st.lockId = p.id; }
      }
      // mega: inside the blast with nothing in the way
      const hit = megaReady && d <= TUNING.mega.radius && !segmentBlocked(s.world, me.phys.x, me.phys.y, me.phys.z, p.phys.x, p.phys.y, p.phys.z);
      mesh?.setInRange(hit);
      if (!hit) continue;
      inRange++;
      v.set(p.phys.x, p.phys.y, p.phys.z).project(cam);
      const behind = v.z > 1;
      if (behind || Math.abs(v.x) > 0.95 || Math.abs(v.y) > 0.95) {
        // off screen: an arrow on the edge, pointing their way
        let ax = behind ? -v.x : v.x, ay = behind ? -v.y : v.y;
        if (Math.hypot(ax, ay) < 1e-3) ay = -1;
        const k = 0.86 / Math.max(Math.abs(ax), Math.abs(ay));
        const a = arrow(arrowN++);
        a.style.left = `${(0.5 + ax * k * 0.5) * 100}%`;
        a.style.top = `${(0.5 - ay * k * 0.5) * 100}%`;
        a.style.transform = `translate(-50%, -50%) rotate(${Math.atan2(-ay, ax)}rad)`;
        a.style.display = 'block';
      }
    }
  } else if (s) for (const p of s.players) meshes[p.id]?.setInRange(false);
  for (let i = arrowN; i < arrows.length; i++) arrows[i].style.display = 'none';

  crossEl.classList.toggle('mega', inRange > 0);
  crossEl.dataset.n = inRange > 1 ? `×${inRange}` : '';
  const t = st.lockId >= 0 && s ? s.players[st.lockId] : null;
  if (t) {
    v.set(t.phys.x, t.phys.y, t.phys.z).project(cam);
    lockEl.style.left = `${(v.x * 0.5 + 0.5) * 100}%`;
    lockEl.style.top = `${(-v.y * 0.5 + 0.5) * 100}%`;
    lockEl.classList.add('on');
  } else lockEl.classList.remove('on');
}
