// The title logo, drawn inside the 3D picture (so the CRT glass curves and scanlines it like everything else).
// Metal-album treatment: chrome face, toxic rim, steel extrusion, flames and lightning.
import * as THREE from 'three';

const TEXT = 'FART ATTACK';
const W = 2048, H = 560, DEPTH = 26;

// a jagged bolt from (x0,y0) to (x1,y1)
function bolt(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, seed: number): void {
  const pts: [number, number][] = [[x0, y0]];
  let r = seed;
  const rnd = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
  for (let k = 1; k < 7; k++) {
    const t = k / 7;
    pts.push([x0 + (x1 - x0) * t + (rnd() - 0.5) * 90, y0 + (y1 - y0) * t + (rnd() - 0.5) * 30]);
  }
  pts.push([x1, y1]);
  for (const [w, col, blur] of [[34, 'rgba(143,214,40,.6)', 30], [15, '#d8ff8a', 12], [6, '#ffffff', 0]] as const) {
    ctx.save();
    ctx.shadowColor = '#8fd628'; ctx.shadowBlur = blur;
    ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineJoin = 'miter'; ctx.lineCap = 'round';
    ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
    ctx.restore();
  }
}

// 90s metal-album treatment: chrome letters with a toxic-green rim, a steel extrusion, flames licking up from
// behind and lightning cracking either side.
function draw(c: HTMLCanvasElement): void {
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  let size = 250;
  ctx.font = `400 ${size}px Bungee, Impact, sans-serif`;
  const tw0 = ctx.measureText(TEXT).width;
  size = Math.floor(size * Math.min(1, (W - 240) / tw0));
  ctx.font = `400 ${size}px Bungee, Impact, sans-serif`;
  const tw = ctx.measureText(TEXT).width;
  const x = W / 2 - DEPTH / 2, y = H * 0.56 - DEPTH / 2;
  const left = x - tw / 2, right = x + tw / 2, base = y + size * 0.42;

  // lightning either side
  bolt(ctx, left - 40, 40, left + 60, base + 10, 7);
  bolt(ctx, right + 50, 30, right - 70, base + 20, 19);

  // flames: tongues rising from behind the letters' baseline
  let r = 3;
  const rnd = () => { r = (r * 9301 + 49297) % 233280; return r / 233280; };
  for (let k = 0; k < 46; k++) {
    const fx = left + 20 + (k / 45) * (tw - 40) + (rnd() - 0.5) * 30;
    const h = size * (0.95 + rnd() * 0.8), w = 40 + rnd() * 46;
    const g = ctx.createLinearGradient(0, base, 0, base - h);
    g.addColorStop(0, '#ffe680'); g.addColorStop(0.35, '#ff8a1e'); g.addColorStop(0.75, '#d0300c'); g.addColorStop(1, 'rgba(120,20,8,0)');
    ctx.fillStyle = g;
    const lean = (rnd() - 0.5) * 40;
    ctx.beginPath();
    ctx.moveTo(fx - w / 2, base);
    ctx.bezierCurveTo(fx - w / 2, base - h * 0.45, fx + lean - w * 0.2, base - h * 0.7, fx + lean, base - h);
    ctx.bezierCurveTo(fx + lean + w * 0.15, base - h * 0.65, fx + w / 2, base - h * 0.45, fx + w / 2, base);
    ctx.fill();
  }

  // extrusion: dark steel going down-right, wrapped in ink
  ctx.lineWidth = 30; ctx.strokeStyle = '#0d0b12';
  for (let i = DEPTH; i >= 0; i -= 2) ctx.strokeText(TEXT, x + i, y + i);
  ctx.fillStyle = '#2b2d36';
  for (let i = DEPTH; i > 0; i--) ctx.fillText(TEXT, x + i, y + i);
  // toxic rim glowing round the face
  ctx.save();
  ctx.shadowColor = 'rgba(143,214,40,.9)'; ctx.shadowBlur = 26;
  ctx.lineWidth = 12; ctx.strokeStyle = '#8fd628';
  ctx.strokeText(TEXT, x, y);
  ctx.restore();
  // face: 80s chrome. Sky above the horizon line, warm ground below it
  const top = y - size * 0.42, bot = y + size * 0.42;
  const g = ctx.createLinearGradient(0, top, 0, bot);
  g.addColorStop(0, '#ffffff'); g.addColorStop(0.22, '#cfd8e8'); g.addColorStop(0.47, '#5d6680');
  g.addColorStop(0.5, '#151826'); g.addColorStop(0.53, '#8a6a3c'); g.addColorStop(0.7, '#f2dfb0'); g.addColorStop(1, '#8a6a3c');
  ctx.fillStyle = g;
  ctx.fillText(TEXT, x, y);
  // shine streaks, letters only
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = 'rgba(255,255,255,.4)';
  ctx.transform(1, 0, -0.5, 1, 0, 0);
  ctx.fillRect(W * 0.38, 0, 60, H); ctx.fillRect(W * 0.38 + 84, 0, 18, H);
  ctx.fillRect(W * 0.9, 0, 40, H);
  ctx.restore();
  ctx.lineWidth = 4; ctx.strokeStyle = '#0d0b12';
  ctx.strokeText(TEXT, x, y);
  // a glint on the last letter
  const gx = right - size * 0.18, gy = top + size * 0.12;
  ctx.save();
  ctx.fillStyle = '#ffffff'; ctx.shadowColor = '#ffffff'; ctx.shadowBlur = 18;
  ctx.beginPath();
  for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2, rr = k % 2 ? 9 : 46; ctx.lineTo(gx + Math.cos(a) * rr, gy + Math.sin(a) * rr); }
  ctx.fill();
  ctx.restore();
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
