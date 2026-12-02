// The title logo, drawn inside the 3D picture (so the CRT glass curves and scanlines it like everything else).
// 90s box-art treatment: chunky extrusion, thick ink outline, gradient fill, a streak of shine.
import * as THREE from 'three';

const TEXT = 'FART ATTACK';
const W = 2048, H = 440, DEPTH = 26;

function draw(c: HTMLCanvasElement): void {
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  let size = 260;
  ctx.font = `400 ${size}px Bungee, Impact, sans-serif`;
  size = Math.floor(size * Math.min(1, (W - 150) / ctx.measureText(TEXT).width));
  ctx.font = `400 ${size}px Bungee, Impact, sans-serif`;
  const x = W / 2 - DEPTH / 2, y = H / 2 - DEPTH / 2;
  // extrusion: the letters' side, going down-right, wrapped in ink
  ctx.lineWidth = 30; ctx.strokeStyle = '#1a1026';
  for (let i = DEPTH; i >= 0; i -= 2) ctx.strokeText(TEXT, x + i, y + i);
  ctx.fillStyle = '#2f6b10';
  for (let i = DEPTH; i > 0; i--) ctx.fillText(TEXT, x + i, y + i);
  // face: fart green, lighter at the top
  const g = ctx.createLinearGradient(0, y - size * 0.4, 0, y + size * 0.4);
  g.addColorStop(0, '#f2ff7a'); g.addColorStop(0.5, '#b4ec2e'); g.addColorStop(0.52, '#8fd628'); g.addColorStop(1, '#5fae18');
  ctx.fillStyle = g;
  ctx.fillText(TEXT, x, y);
  // shine: a slanted streak, on the letters only
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = 'rgba(255,255,255,.38)';
  ctx.transform(1, 0, -0.5, 1, 0, 0);
  ctx.fillRect(W * 0.34, 0, 70, H); ctx.fillRect(W * 0.34 + 96, 0, 22, H);
  ctx.fillRect(W * 0.86, 0, 46, H);
  ctx.restore();
  // thin inner ink line to crisp the face up
  ctx.lineWidth = 5; ctx.strokeStyle = '#1a1026';
  ctx.strokeText(TEXT, x, y);
}

export class Logo3D {
  readonly mesh: THREE.Mesh;
  private tex: THREE.CanvasTexture;
  private fwd = new THREE.Vector3();
  private up = new THREE.Vector3();
  private tilt = new THREE.Quaternion();
  private static AXIS = new THREE.Vector3(0, 0, 1);

  constructor() {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    this.tex = new THREE.CanvasTexture(c);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, H / W),
      new THREE.MeshBasicMaterial({ map: this.tex, alphaTest: 0.5, depthTest: false, depthWrite: true, fog: false, toneMapped: false }), // writes depth so arena outlines don't draw across it
    );
    this.mesh.renderOrder = 50;
    this.mesh.frustumCulled = false;
    const paint = () => { draw(c); this.tex.needsUpdate = true; };
    paint(); // fallback font now, the real one as soon as it's ready
    document.fonts?.load('400 100px Bungee').then(paint).catch(() => { /* keeps the fallback */ });
  }

  // centre it between the top of the screen and `headY` (world height of the line-up's heads at `at`)
  place(cam: THREE.PerspectiveCamera, at: THREE.Vector3, t: number): void {
    cam.updateMatrixWorld();
    const top = at.clone().project(cam).y;                       // NDC y of the heads
    const d = 3, viewH = 2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2), viewW = viewH * cam.aspect;
    const avail = ((1 - top) / 2) * viewH;
    const w = Math.min(0.84 * viewW, (W / H) * 0.8 * avail);
    cam.getWorldDirection(this.fwd);
    this.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const ndcY = (1 + top) / 2 + 0.01 * Math.sin(t * 1.9);
    this.mesh.position.copy(cam.position).addScaledVector(this.fwd, d).addScaledVector(this.up, ndcY * viewH / 2);
    this.mesh.quaternion.copy(cam.quaternion).multiply(this.tilt.setFromAxisAngle(Logo3D.AXIS, -0.035 + Math.sin(t * 1.9) * 0.012));
    this.mesh.scale.setScalar(w * (1 + 0.012 * Math.sin(t * 1.9 + 1)));
  }

  dispose(): void {
    this.tex.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
