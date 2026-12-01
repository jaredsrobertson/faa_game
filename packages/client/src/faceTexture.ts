// 2D faces: drawn onto a canvas, shown on a spherical patch over the front of the body.
// Canvas center = front center of the sphere; left of canvas = viewer's left.
import * as THREE from 'three';
import type { Face } from '../../shared/src/face';

const S = 512;
const C = S / 2;
const INK = '#141414';
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

// The face area: the front quarter of the sphere's surface = everything within 60° of straight ahead.
// The patch (and so the canvas) spans exactly that, 120° both ways; eyes and mouth are kept inside the cap.
export const FACE_PATCH = (Math.PI * 2) / 3;
const RAD = 1.9 / S;          // radians per drawing unit (features are drawn in the units of the old 1.9 rad canvas)
const K = 1.9 / FACE_PATCH;   // drawing units -> canvas pixels
// is the point (dx, dy drawing units from the face centre) inside the face area?
const inFace = (dx: number, dy: number) => Math.cos(dx * RAD) * Math.cos(dy * RAD) >= 0.5;

// Where the eyes and mouth go: slider values -> offsets from the face centre, pulled in until every part
// of them (at their size) is inside the face area.
export function faceLayout(f: Face): { ex: number; ey: number; my: number } {
  const es = f.eyeSize, ms = f.mouthSize;
  const ew = 42 * es, eh = 40 * es, exMin = 36 * es + 3;       // eye half-extents; eyes may touch, not overlap
  let ex = Math.max(exMin, 36 + f.eyeSpacing * 124), ey = 56 - f.eyeHeight * 216;
  for (let i = 0; i < 80 && !(inFace(ex + ew, ey - eh) && inFace(ex + ew, ey + eh)); i++) {
    ex = Math.max(exMin, ex * 0.97); ey *= 0.97;
  }
  const mw = 98 * ms, mh = 46 * ms;
  let my = 215 - f.mouthHeight * 205;
  for (let i = 0; i < 80 && !(inFace(mw, my - mh) && inFace(mw, my + mh)); i++) my *= 0.97;
  return { ex, ey, my };
}

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
}

function eye(ctx: CanvasRenderingContext2D, style: number, x: number, y: number, side: number, body: string, hurt: boolean): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (hurt) {
    // X_X
    ctx.strokeStyle = INK;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(x - 20, y - 20); ctx.lineTo(x + 20, y + 20);
    ctx.moveTo(x + 20, y - 20); ctx.lineTo(x - 20, y + 20);
    ctx.stroke();
    return;
  }
  switch (style) {
    case 0: // dots
      ctx.fillStyle = INK;
      ellipse(ctx, x, y, 20, 22);
      ctx.fill();
      return;
    case 2: { // spiral, mirrored per eye
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6;
      ctx.beginPath();
      const turns = 1.75, steps = 80; // fewer, wider loops: reads clearly at a distance
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = t * turns * Math.PI * 2 * side;
        const r = 4 + t * 30;
        const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
      return;
    }
    case 3: { // stoned: half-lidded, bloodshot rim, half-covered pupil
      const rx = 38, ry = 30;
      ctx.save();
      ellipse(ctx, x, y, rx, ry);
      ctx.clip();
      ctx.fillStyle = '#fff';
      ctx.fillRect(x - rx, y - ry, rx * 2, ry * 2);
      const g = ctx.createRadialGradient(x, y + 4, 6, x, y, rx);
      g.addColorStop(0, 'rgba(230,60,60,0)');
      g.addColorStop(0.45, 'rgba(230,60,60,0.12)');
      g.addColorStop(1, 'rgba(205,25,25,0.95)');
      ctx.fillStyle = g;
      ctx.fillRect(x - rx, y - ry, rx * 2, ry * 2);
      ctx.fillStyle = INK;
      ellipse(ctx, x - side * 3, y + 8, 14, 14);
      ctx.fill();
      // heavy upper lid in skin color
      ctx.fillStyle = body;
      ctx.fillRect(x - rx - 2, y - ry - 2, rx * 2 + 4, ry + 2);
      ctx.restore();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ellipse(ctx, x, y, rx, ry);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - rx, y); ctx.lineTo(x + rx, y);
      ctx.stroke();
      return;
    }
    case 4: { // star outline
      ctx.strokeStyle = INK;
      ctx.lineWidth = 7;
      ctx.beginPath();
      for (let k = 0; k < 10; k++) {
        const r = k % 2 ? 14 : 32, a = -Math.PI / 2 + (k * Math.PI) / 5;
        const px = x + Math.cos(a) * r, py = y + 2 + Math.sin(a) * r;
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
      return;
    }
    default: { // googly: white oval, plain pupil resting at the bottom
      const rx = 32, ry = 34, pr = 15;
      ctx.fillStyle = '#fff';
      ellipse(ctx, x, y, rx, ry);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = INK;
      ellipse(ctx, x - side * 5, y + ry - pr - 4, pr, pr);
      ctx.fill();
    }
  }
}

function mouth(ctx: CanvasRenderingContext2D, style: number, y: number, curve: number, hurt: boolean): void {
  const w = 92;
  ctx.strokeStyle = INK;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (style === 3 && !hurt) {
    // open "O": unaffected by the bend
    ctx.fillStyle = '#2a0b0b';
    ellipse(ctx, C, y, 30, 38);
    ctx.fill();
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.fillStyle = '#b8434a';
    ellipse(ctx, C, y + 22, 17, 10);
    ctx.fill();
    return;
  }
  const kind = hurt ? 1 : style;
  const bend = hurt ? -0.3 : curve;
  const n = kind === 2 ? 10 : 48;
  ctx.lineWidth = 9;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * 2 - 1;
    let yy = y + bend * 40 * (1 - u * u); // smile: middle sags, corners up
    if (kind === 1) yy += Math.sin((u + 1) * Math.PI * 2) * 9;
    if (kind === 2) yy += (i % 2 ? -13 : 13) * (1 - 0.3 * u * u);
    const x = C + u * w;
    if (i === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
  }
  ctx.stroke();
}

export function drawFace(face: Face, bodyColor: number, hurt = false): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.translate(C, C); ctx.scale(K, K); ctx.translate(-C, -C);
  const { ex, ey, my } = faceLayout(face);
  const body = hex(bodyColor);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(C + side * ex, C + ey); ctx.scale(face.eyeSize, face.eyeSize);
    eye(ctx, face.eyes, 0, 0, side, body, hurt);
    ctx.restore();
  }
  ctx.translate(C, C + my); ctx.scale(face.mouthSize, face.mouthSize); ctx.translate(-C, 0);
  mouth(ctx, face.mouth, 0, face.mouthCurve, hurt);
  return c;
}

// small picture of one eye / mouth style, for the creator's option grid
export function drawThumb(kind: 'eyes' | 'mouth', style: number, bodyColor: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 132; c.height = 88;
  const ctx = c.getContext('2d')!;
  const body = hex(bodyColor);
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, c.width, c.height);
  if (kind === 'eyes') {
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(66 + side * 30, 44); ctx.scale(0.62, 0.62);
      eye(ctx, style, 0, 0, side, body, false);
      ctx.restore();
    }
  } else {
    ctx.translate(66, style === 3 ? 44 : 36); ctx.scale(0.55, 0.55); ctx.translate(-C, 0);
    mouth(ctx, style, 0, 0.7, false);
  }
  return c;
}

export function faceTexture(face: Face, bodyColor: number, hurt = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(drawFace(face, bodyColor, hurt));
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// spherical patch centered on the body's front (-Z)
export function facePatchGeometry(radius: number): THREE.SphereGeometry {
  return new THREE.SphereGeometry(
    radius, 40, 40,
    Math.PI * 1.5 - FACE_PATCH / 2, FACE_PATCH,
    Math.PI / 2 - FACE_PATCH / 2, FACE_PATCH,
  );
}
