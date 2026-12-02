// 2D faces: drawn onto a canvas, shown on a spherical patch over the front of the body.
// Canvas center = front center of the sphere; left of canvas = viewer's left.
import * as THREE from 'three';
import { EYE_STYLES, MOUTH_STYLES, type Face } from '../../shared/src/face';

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
const EYE_TOP = 94, MOUTH_LOW = 112; // furthest the eye / mouth centres go from the midline (well short of the face edge: no long faces)
const GAP = 3; // drawing units each keeps clear of the midline: they can get close, never touch

// How far each eye style reaches below its centre, and each mouth style above its centre (drawing units at size 1).
// Measured from the drawings themselves, once, so new styles need no table.
let measured: { eye: number[]; mouth: number[] } | null = null;
function extents(): { eye: number[]; mouth: number[] } {
  if (measured) return measured;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const reach = (draw: () => void, down: boolean): number => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, 256, 256);
    draw();
    const px = ctx.getImageData(0, 0, 256, 256).data;
    const rowInked = (y: number) => { for (let x = 0; x < 256; x++) if (px[(y * 256 + x) * 4 + 3] > 8) return true; return false; };
    if (down) { for (let y = 255; y > 128; y--) if (rowInked(y)) return y - 128 + 1; }
    else for (let y = 0; y < 128; y++) if (rowInked(y)) return 128 - y;
    return 0;
  };
  measured = {
    eye: EYE_STYLES.map((_, i) => reach(() => { ctx.translate(128, 128); eye(ctx, i, 0, 0, 1, '#888', false); }, true)),
    mouth: MOUTH_STYLES.map((_, i) => reach(() => { ctx.translate(128 - C, 0); mouth(ctx, i, 128, false); }, false)),
  };
  return measured;
}

// The midline (face centre) keeps them apart: eyes stay above it, the mouth below.
export function faceLayout(f: Face): { ex: number; ey: number; my: number } {
  const es = f.eyeSize, ms = f.mouthSize;
  const ew = 42 * es, eh = 40 * es, exMin = 36 * es + 3;       // eye half-extents; eyes may touch, not overlap
  const ext = extents();
  const eLow = -(ext.eye[f.eyes] * es + GAP);                   // lowest eye centre: this style's lashes / bags / tears just clear the midline
  let ex = Math.max(exMin, 36 + f.eyeSpacing * 124), ey = eLow - f.eyeHeight * Math.max(0, EYE_TOP + eLow);
  for (let i = 0; i < 80 && !(inFace(ex + ew, ey - eh) && inFace(ex + ew, ey + eh)); i++) {
    ex = Math.max(exMin, ex * 0.97); ey = Math.min(eLow, ey * 0.97);
  }
  const mw = 98 * ms, mh = 46 * ms, mHigh = ext.mouth[f.mouth] * ms + GAP; // highest mouth centre: its top just clears the midline
  const mLow = Math.max(mHigh, MOUTH_LOW);
  let my = mLow - f.mouthHeight * (mLow - mHigh);
  for (let i = 0; i < 80 && my > mHigh && !(inFace(mw, my - mh) && inFace(mw, my + mh)); i++) my = Math.max(mHigh, my * 0.97);
  return { ex, ey, my };
}

function ellipse(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
}

// white eyeball with an ink rim / a solid ink dot
function white(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number): void {
  ctx.fillStyle = '#fff';
  ellipse(ctx, x, y, rx, ry);
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.stroke();
}
function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.fillStyle = INK;
  ellipse(ctx, x, y, r, r);
  ctx.fill();
}
// an eye under a straight lid / brow running from yo (outer end) to yi (inner end)
function lidded(ctx: CanvasRenderingContext2D, x: number, y: number, side: number, yo: number, yi: number, lw: number): void {
  const rx = 34, ry = 32, xo = x + side * 42, xi = x - side * 42;
  ctx.save();
  ctx.beginPath(); // everything below the lid line
  ctx.moveTo(xo, y + yo); ctx.lineTo(xi, y + yi); ctx.lineTo(xi, y + 70); ctx.lineTo(xo, y + 70);
  ctx.clip();
  white(ctx, x, y, rx, ry);
  dot(ctx, x - side * 3, y + Math.max(yo, yi) / 2 + 10, 15);
  ctx.restore();
  ctx.strokeStyle = INK;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(xo, y + yo); ctx.lineTo(xi, y + yi);
  ctx.stroke();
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
  ctx.strokeStyle = ctx.fillStyle = INK;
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
    case 5: { // lashes
      white(ctx, x, y, 30, 32);
      dot(ctx, x, y + 2, 16);
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (const a of [0.3, 0.5, 0.7]) {
        const cx = Math.cos(a * Math.PI), sy = Math.sin(a * Math.PI);
        ctx.moveTo(x + cx * 36, y + sy * 38); ctx.lineTo(x + cx * 50, y + sy * 52);
      }
      ctx.stroke();
      return;
    }
    case 6: lidded(ctx, x, y, side, 0, 0, 5); return;                 // sleepy
    case 7: // shiny: big pupil with a highlight
      white(ctx, x, y, 34, 36);
      dot(ctx, x, y + 4, 23);
      ctx.fillStyle = '#fff';
      ellipse(ctx, x - 8, y - 8, 9, 9);
      ctx.fill();
      return;
    case 8: // squint
      white(ctx, x, y, 36, 11);
      ctx.fillStyle = INK;
      ctx.fillRect(x - 10, y - 9, 20, 18);
      return;
    case 9: lidded(ctx, x, y, side, -30, -2, 10); return;             // angry: brow down toward the middle
    case 10: lidded(ctx, x, y, side, 0, -28, 10); return;             // sad: brow down toward the outside
    case 11: // teary
      white(ctx, x, y, 30, 32);
      dot(ctx, x, y + 2, 15);
      ctx.fillStyle = '#9fd8ff';
      ellipse(ctx, x + side * 24, y + 36, 9, 13);
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.stroke();
      return;
    case 12: // tired: flat lid and a bag underneath
      lidded(ctx, x, y, side, -6, -6, 9);
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(x, y + 4, 44, Math.PI * 0.22, Math.PI * 0.78);
      ctx.stroke();
      return;
    case 13: // cat: almond with a slit
      ctx.beginPath();
      ctx.moveTo(x - 40, y); ctx.quadraticCurveTo(x, y - 46, x + 40, y); ctx.quadraticCurveTo(x, y + 46, x - 40, y);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = INK;
      ellipse(ctx, x, y, 8, 20);
      ctx.fill();
      return;
    case 14: // pinprick
      white(ctx, x, y, 34, 36);
      dot(ctx, x, y, 7);
      return;
    case 15: { // sparkle: dark eye, four-point glint
      dot(ctx, x, y, 32);
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      for (let k = 0; k < 8; k++) {
        const r = k % 2 ? 6 : 24, a = (k * Math.PI) / 4;
        ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
      ctx.fill();
      return;
    }
    case 16: // glare: solid wedge
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x + side * 44, y - 26); ctx.lineTo(x - side * 44, y + 2); ctx.lineTo(x - side * 44, y + 60); ctx.lineTo(x + side * 44, y + 60);
      ctx.clip();
      dot(ctx, x, y, 34);
      ctx.restore();
      return;
    case 17: // hollow: dark ring
      ctx.fillStyle = '#fff';
      ellipse(ctx, x, y, 28, 30);
      ctx.fill();
      ctx.lineWidth = 14;
      ctx.stroke();
      return;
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

// a bendy line mouth: bend > 0 smiles, < 0 frowns; kind 1 wavy, 2 spiky
function lineMouth(ctx: CanvasRenderingContext2D, kind: number, bend: number, w: number): void {
  const n = kind === 2 ? 10 : 48;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * 2 - 1;
    let yy = bend * 40 * (1 - u * u);
    if (kind === 1) yy += Math.sin((u + 1) * Math.PI * 2) * 9;
    if (kind === 2) yy += (i % 2 ? -13 : 13) * (1 - 0.3 * u * u);
    if (i === 0) ctx.moveTo(u * w, yy); else ctx.lineTo(u * w, yy);
  }
  ctx.stroke();
}
function capsule(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.beginPath();
  ctx.roundRect(-w, -h, w * 2, h * 2, h);
}

const TOOTH = '#fff6dc', GUM = '#2a0b0b';
function mouth(ctx: CanvasRenderingContext2D, style: number, y: number, hurt: boolean): void {
  ctx.save();
  ctx.translate(C, y);
  ctx.strokeStyle = ctx.fillStyle = INK;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 9;
  switch (hurt ? -1 : style) {
    case -1: lineMouth(ctx, 1, -0.3, 92); break;
    case 0: lineMouth(ctx, 0, 0.7, 92); break;       // smile
    case 1: lineMouth(ctx, 1, 0.15, 92); break;      // wavy
    case 2: lineMouth(ctx, 2, 0, 92); break;         // spiky
    case 3: // open "O"
      ctx.fillStyle = GUM;
      ellipse(ctx, 0, 0, 30, 38);
      ctx.fill();
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.fillStyle = '#b8434a';
      ellipse(ctx, 0, 22, 17, 10);
      ctx.fill();
      break;
    case 4: ctx.translate(0, 24); lineMouth(ctx, 0, -0.9, 92); break; // frown
    case 5: ctx.translate(0, 8); lineMouth(ctx, 0, -0.45, 34); break; // pout
    case 6: // unimpressed: flat, with a little dash under it
      ctx.beginPath();
      ctx.moveTo(-52, -8); ctx.lineTo(52, -8);
      ctx.moveTo(-12, 14); ctx.lineTo(12, 14);
      ctx.stroke();
      break;
    case 7: // smirk
      ctx.beginPath();
      ctx.moveTo(-62, 8); ctx.quadraticCurveTo(30, 16, 66, -20);
      ctx.stroke();
      break;
    case 8: // kitty
      ctx.beginPath();
      ctx.arc(-27, -6, 27, 0, Math.PI);
      ctx.moveTo(54, -6);
      ctx.arc(27, -6, 27, 0, Math.PI);
      ctx.stroke();
      break;
    case 9: // kiss
      ctx.beginPath();
      ctx.arc(-4, -15, 15, -Math.PI * 0.75, Math.PI / 2);
      ctx.arc(-4, 15, 15, -Math.PI / 2, Math.PI * 0.75);
      ctx.stroke();
      break;
    case 10: ellipse(ctx, 0, 0, 13, 13); ctx.fill(); break; // dot
    case 11: // grin: a row of teeth
    case 12: { // gritted: two rows
      const w = style === 11 ? 58 : 80, h = style === 11 ? 22 : 30;
      capsule(ctx, w, h);
      ctx.fillStyle = TOOTH;
      ctx.fill();
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.save();
      ctx.clip();
      ctx.lineWidth = 6;
      ctx.beginPath();
      const n = style === 11 ? 4 : 5;
      for (let i = 1; i < n; i++) { const x = -w + (i * 2 * w) / n; ctx.moveTo(x, -h); ctx.lineTo(x, h); }
      if (style === 12) { ctx.moveTo(-w, 0); ctx.lineTo(w, 0); }
      ctx.stroke();
      ctx.restore();
      break;
    }
    case 13: { // toothy: open, top teeth showing
      const shape = () => {
        ctx.beginPath();
        ctx.moveTo(-54, -16); ctx.lineTo(54, -16);
        ctx.ellipse(0, -16, 54, 50, 0, 0, Math.PI);
        ctx.closePath();
      };
      shape();
      ctx.fillStyle = GUM;
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = TOOTH;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.roundRect(-47 + i * 24, -22, 22, 22, 6); ctx.fill(); }
      ctx.restore();
      shape(); // (the teeth replaced the path: outline the mouth, not the last tooth)
      ctx.lineWidth = 8;
      ctx.stroke();
      break;
    }
    case 14: // fangs
      ctx.fillStyle = TOOTH;
      ctx.lineWidth = 6;
      for (const sx of [-40, 40]) {
        ctx.beginPath();
        ctx.moveTo(sx - 12, 0); ctx.lineTo(sx, 26); ctx.lineTo(sx + 12, 0);
        ctx.fill();
        ctx.stroke();
      }
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(-66, 0); ctx.lineTo(66, 0);
      ctx.stroke();
      break;
    case 15: // tongue out
      ctx.fillStyle = '#e8455a';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.roundRect(22, -2, 34, 42, 17);
      ctx.fill();
      ctx.stroke();
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.moveTo(-62, -6); ctx.quadraticCurveTo(10, 6, 68, -10);
      ctx.stroke();
      break;
    case 16: { // sawtooth: a grin full of points
      const at = (u: number): [number, number] => [u * 84, 26 * (1 - u * u) - 12];
      ctx.fillStyle = TOOTH;
      ctx.lineWidth = 6;
      for (let i = 0; i < 6; i++) {
        const [x0, y0] = at(-1 + i / 3), [x1, y1] = at(-1 + (i + 1) / 3);
        ctx.beginPath();
        ctx.moveTo(x0, y0); ctx.lineTo((x0 + x1) / 2, (y0 + y1) / 2 + 22); ctx.lineTo(x1, y1);
        ctx.fill();
        ctx.stroke();
      }
      ctx.translate(0, -12);
      ctx.lineWidth = 9;
      lineMouth(ctx, 0, 0.65, 84);
      break;
    }
    case 17: // caret
      ctx.lineWidth = 15;
      ctx.beginPath();
      ctx.moveTo(-28, 14); ctx.lineTo(0, -14); ctx.lineTo(28, 14);
      ctx.stroke();
      break;
    default: // drool
      ctx.fillStyle = TOOTH;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.roundRect(22, -4, 16, 40, 8);
      ctx.fill();
      ctx.stroke();
      capsule(ctx, 46, 13);
      ctx.fill();
      ctx.stroke();
      ctx.fillRect(25, 0, 10, 12); // join the drip to the lip
  }
  ctx.restore();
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
  mouth(ctx, face.mouth, 0, hurt);
  return c;
}

// small picture of one eye / mouth style, for the creator's option grid: drawn loose, then centred on its ink
export function drawThumb(kind: 'eyes' | 'mouth', style: number, bodyColor: number): HTMLCanvasElement {
  const W = 132, H = 88, body = hex(bodyColor);
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = 256;
  const t = tmp.getContext('2d', { willReadFrequently: true })!;
  if (kind === 'eyes') {
    for (const side of [-1, 1]) {
      t.save();
      t.translate(128 + side * 54, 128);
      eye(t, style, 0, 0, side, body, false);
      t.restore();
    }
  } else {
    t.translate(128 - C, 0);
    mouth(t, style, 128, false);
  }
  // bounding box of what was drawn
  const px = t.getImageData(0, 0, 256, 256).data;
  let x0 = 256, y0 = 256, x1 = 0, y1 = 0;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    if (px[(y * 256 + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, W, H);
  if (x1 >= x0) {
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, k = Math.min(0.56, (W - 24) / bw, (H - 20) / bh);
    ctx.drawImage(tmp, x0, y0, bw, bh, (W - bw * k) / 2, (H - bh * k) / 2, bw * k, bh * k);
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
