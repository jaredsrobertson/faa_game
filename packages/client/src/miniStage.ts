// One small WebGL renderer shared by every character view that isn't the game itself (the creator's preview,
// the lobby line-up). It draws off screen and the result is copied onto the view's own 2D canvas, so the page
// holds two GL contexts in total instead of one per view.
import * as THREE from 'three';

let renderer: THREE.WebGLRenderer | null | undefined; // undefined: not tried yet; null: unavailable
let rw = 0, rh = 0;

// render `scene` at w x h CSS pixels and put it on `target`. false: no WebGL to draw with
export function drawScene(target: HTMLCanvasElement, scene: THREE.Scene, cam: THREE.Camera, w: number, h: number): boolean {
  if (renderer === undefined) {
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    } catch { renderer = null; }
  }
  if (!renderer || w < 2 || h < 2) return false;
  if (w !== rw || h !== rh) { renderer.setSize(w, h, false); rw = w; rh = h; }
  renderer.render(scene, cam);
  const src = renderer.domElement;
  if (target.width !== src.width || target.height !== src.height) { target.width = src.width; target.height = src.height; }
  const ctx = target.getContext('2d');
  if (!ctx) return false;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(src, 0, 0);
  return true;
}

// Light for character portraits (creator preview, lobby line-up), set so a character shows the same colors here
// as in a match, where the picture also goes through the arena lamps and the final screen pass.
export function portraitLights(scene: THREE.Scene): void {
  scene.add(new THREE.HemisphereLight(0xa89ed0, 0x3a2a34, 1.15));
  const sun = new THREE.DirectionalLight(0xffcdc7, 4.38);
  sun.position.set(2, 4, 3);
  scene.add(sun);
}
