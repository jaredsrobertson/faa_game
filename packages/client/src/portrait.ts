// Still pictures of characters for menus (the lobby line-up): each face is rendered once with the real
// 3D model on a small hidden canvas, and kept as an image.
import * as THREE from 'three';
import type { Face } from '../../shared/src/face';
import { PlayerMesh } from './playerMesh';

const SIZE = 256;
const cache = new Map<string, string>();
let renderer: THREE.WebGLRenderer | null | undefined; // undefined: not tried yet; null: no WebGL to spare
let scene: THREE.Scene, cam: THREE.PerspectiveCamera;

function setup(): void {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(SIZE, SIZE, false);
  } catch { renderer = null; return; }
  scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xcfd8e6, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(2, 4, 3);
  scene.add(sun);
  cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  cam.position.set(0, 0.18, 2.2); // close: the sphere fills the picture
  cam.lookAt(0, 0.03, 0);
}

// a data URL of the character, facing the viewer ('' if it can't be drawn: show a colour dot instead)
export function portraitUrl(face: Face): string {
  const key = JSON.stringify(face);
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (renderer === undefined) setup();
  if (!renderer) return '';
  const mesh = new PlayerMesh(scene, face, undefined, false);
  mesh.update(0, 0, 0, Math.PI + 0.22, 0, 0, true, 0.016, null);
  renderer.render(scene, cam);
  const url = renderer.domElement.toDataURL('image/png');
  mesh.dispose();
  if (cache.size > 60) cache.clear();
  cache.set(key, url);
  return url;
}
