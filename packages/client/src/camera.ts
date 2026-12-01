import * as THREE from 'three';
import { TUNING } from '../../shared/src/tuning';
import type { World } from '../../shared/src/world';
import { rampHeightAt } from '../../shared/src/physics';

const C = TUNING.camera;
const PAD = 0.3;      // keep camera this far out of geometry
const STEP = 0.05;    // march step along the boom
const MIN_D = 0.6;    // closest the 3P camera gets
const IN_RATE = 26;   // 1/s: pull in fast when something blocks the view
const OUT_RATE = 3;   // 1/s: ease back out slowly so wall edges don't make it twitch
const MARGIN = 0.35;  // m: rest this far short of the nearest obstacle, so small moves never force a snap

function pointBlocked(world: World, x: number, y: number, z: number): boolean {
  for (const b of world.boxes) {
    if (b.kind === 'fence') continue; // see through the bars instead of zooming in
    if (
      x > b.min.x - PAD && x < b.max.x + PAD &&
      y > b.min.y - PAD && y < b.max.y + PAD &&
      z > b.min.z - PAD && z < b.max.z + PAD
    ) return true;
  }
  for (const r of world.ramps) {
    if (x > r.minX && x < r.maxX && z > r.minZ && z < r.maxZ && y < rampHeightAt(r, x, z) + PAD) return true;
  }
  return false;
}

let boom: number = C.thirdDist; // smoothed boom length (3P)

export function resetCamera(): void { boom = C.thirdDist; }

export function updateCamera(
  cam: THREE.PerspectiveCamera,
  mode: 'third' | 'first',
  px: number, py: number, pz: number,
  yaw: number, pitch: number,
  world: World,
  dt: number,
): void {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const fx = -Math.sin(yaw) * cp;
  const fy = sp;
  const fz = -Math.cos(yaw) * cp;

  if (mode === 'first') {
    cam.position.set(px, py + C.firstEyeHeight, pz);
    cam.lookAt(px + fx, py + C.firstEyeHeight + fy, pz + fz);
    boom = C.thirdDist;
    return;
  }

  const tx = px, ty = py + C.thirdLift, tz = pz;
  const at = (d: number) => [tx - fx * d, ty - fy * d + 0.4 * (d / C.thirdDist), tz - fz * d] as const;

  // longest clear boom
  let clear = MIN_D;
  for (let s = MIN_D; s <= C.thirdDist + 1e-6; s += STEP) {
    const [x, y, z] = at(s);
    if (pointBlocked(world, x, y, z)) break;
    clear = s;
  }

  const target = clear >= C.thirdDist - 1e-6 ? C.thirdDist : Math.max(MIN_D, clear - MARGIN);
  if (target < boom) boom += (target - boom) * Math.min(1, dt * IN_RATE);
  else if (target > boom + 0.05) boom += (target - boom) * Math.min(1, dt * OUT_RATE);
  if (boom > clear + PAD * 0.9) boom = clear + PAD * 0.9; // may use the padding zone, never the wall itself

  const [cx, cy, cz] = at(boom);
  cam.position.set(cx, cy, cz);
  cam.lookAt(tx, ty, tz);
}
