// Small 2D icons drawn in code: HUD slots, pickup pop-ups, thrown specials.
export type IconName = 'pill' | 'prune' | 'fresh' | 'egg' | 'chili' | 'box' | 'match' | 'poop' | 'rocket' | 'turd' | 'plunger' | 'cork' | 'cushion';

const S = 128;
const INK = '#1b1410';
const cache = new Map<IconName, HTMLCanvasElement>();
const urls = new Map<IconName, string>();

function turd(c: CanvasRenderingContext2D, x: number, y: number, k: number): void {
  c.fillStyle = '#6b3f1d'; c.strokeStyle = INK; c.lineWidth = 5 * k;
  for (const [w, h, dy] of [[44, 17, 28], [33, 15, 6], [21, 13, -14]]) {
    c.beginPath(); c.ellipse(x, y + dy * k, w * k, h * k, 0, 0, Math.PI * 2); c.fill(); c.stroke();
  }
  c.beginPath(); c.moveTo(x - 8 * k, y - 24 * k); c.quadraticCurveTo(x + 2 * k, y - 46 * k, x + 12 * k, y - 40 * k);
  c.quadraticCurveTo(x + 4 * k, y - 34 * k, x + 9 * k, y - 22 * k); c.closePath(); c.fill(); c.stroke();
}

const DRAW: Record<IconName, (c: CanvasRenderingContext2D) => void> = {
  pill(c) { // first-aid kit
    c.lineWidth = 6; c.strokeStyle = INK; c.fillStyle = '#f6f6f2';
    c.beginPath(); c.roundRect(44, 22, 40, 22, 8); c.stroke();
    c.beginPath(); c.roundRect(16, 36, 96, 72, 12); c.fill(); c.stroke();
    c.fillStyle = '#e02a2a'; c.fillRect(54, 48, 20, 48); c.fillRect(40, 62, 48, 20);
  },
  prune(c) { // juice bottle with a prune label
    c.lineWidth = 6; c.strokeStyle = INK; c.lineJoin = 'round';
    c.fillStyle = '#f4f4f0'; c.beginPath(); c.roundRect(50, 8, 28, 16, 4); c.fill(); c.stroke();
    c.fillStyle = '#5a2a5e';
    c.beginPath(); c.moveTo(54, 24); c.lineTo(74, 24); c.lineTo(74, 36); c.quadraticCurveTo(98, 44, 98, 66);
    c.lineTo(98, 112); c.quadraticCurveTo(98, 120, 90, 120); c.lineTo(38, 120); c.quadraticCurveTo(30, 120, 30, 112);
    c.lineTo(30, 66); c.quadraticCurveTo(30, 44, 54, 36); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#ffd23a'; c.beginPath(); c.roundRect(36, 66, 56, 36, 6); c.fill(); c.stroke();
    c.fillStyle = '#3a1838'; c.beginPath(); c.ellipse(64, 84, 14, 11, 0.3, 0, Math.PI * 2); c.fill();
  },
  fresh(c) { // pine-tree air freshener on a string
    c.lineWidth = 4; c.strokeStyle = INK; c.beginPath(); c.moveTo(64, 2); c.lineTo(64, 22); c.stroke();
    c.lineWidth = 6; c.lineJoin = 'round'; c.fillStyle = '#4fd07a';
    c.beginPath(); c.moveTo(64, 16); c.lineTo(86, 46); c.lineTo(76, 46); c.lineTo(98, 76); c.lineTo(84, 76);
    c.lineTo(108, 106); c.lineTo(20, 106); c.lineTo(44, 76); c.lineTo(30, 76); c.lineTo(52, 46); c.lineTo(42, 46); c.closePath();
    c.fill(); c.stroke();
    c.fillStyle = '#7a4a26'; c.beginPath(); c.rect(56, 106, 16, 16); c.fill(); c.stroke();
  },
  egg(c) {
    c.lineWidth = 6; c.strokeStyle = INK; c.fillStyle = '#fbf3de';
    c.beginPath(); c.moveTo(64, 12);
    c.bezierCurveTo(92, 12, 110, 60, 110, 82); c.bezierCurveTo(110, 108, 90, 120, 64, 120);
    c.bezierCurveTo(38, 120, 18, 108, 18, 82); c.bezierCurveTo(18, 60, 36, 12, 64, 12);
    c.fill(); c.stroke();
    c.strokeStyle = 'rgba(190,160,100,.6)'; c.lineWidth = 5; c.lineCap = 'round';
    c.beginPath(); c.moveTo(40, 86); c.quadraticCurveTo(44, 102, 58, 106); c.stroke();
  },
  chili(c) {
    c.lineWidth = 6; c.strokeStyle = INK; c.lineJoin = 'round'; c.fillStyle = '#dc2a1c';
    c.beginPath(); c.moveTo(78, 30);
    c.bezierCurveTo(104, 40, 104, 84, 70, 104); c.bezierCurveTo(52, 114, 30, 116, 14, 108);
    c.bezierCurveTo(40, 100, 52, 86, 54, 60); c.bezierCurveTo(54, 44, 62, 30, 78, 30);
    c.fill(); c.stroke();
    c.fillStyle = '#3f9a35';
    c.beginPath(); c.moveTo(56, 40); c.quadraticCurveTo(76, 18, 98, 42); c.quadraticCurveTo(78, 44, 56, 40); c.fill(); c.stroke();
    c.lineCap = 'round'; c.strokeStyle = INK; c.lineWidth = 12;
    c.beginPath(); c.moveTo(80, 28); c.quadraticCurveTo(84, 14, 98, 10); c.stroke();
    c.strokeStyle = '#3f9a35'; c.lineWidth = 6;
    c.beginPath(); c.moveTo(80, 28); c.quadraticCurveTo(84, 14, 98, 10); c.stroke();
  },
  box(c) {
    c.lineWidth = 6; c.strokeStyle = INK; c.fillStyle = '#e0322c';
    c.beginPath(); c.roundRect(14, 14, 100, 100, 14); c.fill(); c.stroke();
    c.fillStyle = '#fff'; c.font = 'bold 84px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.strokeText('?', 64, 70); c.fillText('?', 64, 70);
  },
  match(c) {
    c.lineCap = 'round'; c.strokeStyle = INK; c.lineWidth = 16;
    c.beginPath(); c.moveTo(22, 108); c.lineTo(74, 52); c.stroke();
    c.strokeStyle = '#d9b27a'; c.lineWidth = 9;
    c.beginPath(); c.moveTo(22, 108); c.lineTo(74, 52); c.stroke();
    c.lineWidth = 5; c.strokeStyle = INK; c.fillStyle = '#ff8a1e';
    c.beginPath(); c.moveTo(84, 8); c.bezierCurveTo(116, 34, 112, 66, 84, 66); c.bezierCurveTo(56, 66, 58, 40, 84, 8); c.fill(); c.stroke();
    c.fillStyle = '#ffe14a';
    c.beginPath(); c.moveTo(84, 30); c.bezierCurveTo(98, 44, 96, 60, 84, 60); c.bezierCurveTo(72, 60, 72, 46, 84, 30); c.fill();
    c.fillStyle = '#c0221a';
    c.beginPath(); c.arc(78, 50, 9, 0, Math.PI * 2); c.fill(); c.stroke();
  },
  poop(c) { // three turds in a green stink glow
    const g = c.createRadialGradient(64, 68, 20, 64, 68, 64);
    g.addColorStop(0, 'rgba(170,230,40,.95)'); g.addColorStop(0.7, 'rgba(150,220,30,.45)'); g.addColorStop(1, 'rgba(150,220,30,0)');
    c.fillStyle = g; c.fillRect(0, 0, S, S);
    turd(c, 38, 82, 0.55); turd(c, 92, 82, 0.55); turd(c, 64, 50, 0.6);
  },
  rocket(c) {
    c.save(); c.translate(64, 64); c.rotate(Math.PI / 4);
    c.lineWidth = 6; c.strokeStyle = INK; c.lineJoin = 'round';
    c.fillStyle = '#ffb21e';
    c.beginPath(); c.moveTo(-12, 34); c.quadraticCurveTo(0, 74, 0, 60); c.quadraticCurveTo(0, 74, 12, 34); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#e0322c';
    c.beginPath(); c.moveTo(-18, 10); c.lineTo(-36, 40); c.lineTo(-16, 34); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(18, 10); c.lineTo(36, 40); c.lineTo(16, 34); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#f4f4f0';
    c.beginPath(); c.moveTo(0, -56); c.bezierCurveTo(24, -34, 20, 10, 16, 36); c.lineTo(-16, 36); c.bezierCurveTo(-20, 10, -24, -34, 0, -56); c.fill(); c.stroke();
    c.fillStyle = '#e0322c';
    c.beginPath(); c.moveTo(0, -56); c.bezierCurveTo(10, -46, 15, -36, 17, -28); c.lineTo(-17, -28); c.bezierCurveTo(-15, -36, -10, -46, 0, -56); c.fill(); c.stroke();
    c.fillStyle = '#5cc8ff';
    c.beginPath(); c.arc(0, -6, 9, 0, Math.PI * 2); c.fill(); c.stroke();
    c.restore();
  },
  turd(c) { turd(c, 64, 70, 1.15); },
  plunger(c) {
    c.save(); c.translate(64, 64); c.rotate(-Math.PI / 5);
    c.lineCap = 'round'; c.strokeStyle = INK; c.lineWidth = 16;
    c.beginPath(); c.moveTo(0, -58); c.lineTo(0, 20); c.stroke();
    c.strokeStyle = '#c8945a'; c.lineWidth = 9; c.beginPath(); c.moveTo(0, -58); c.lineTo(0, 20); c.stroke();
    c.lineWidth = 6; c.strokeStyle = INK; c.fillStyle = '#d0261e';
    c.beginPath(); c.moveTo(-10, 14); c.bezierCurveTo(-40, 18, -44, 52, -38, 56); c.lineTo(38, 56); c.bezierCurveTo(44, 52, 40, 18, 10, 14); c.closePath(); c.fill(); c.stroke();
    c.restore();
  },
  cork(c) {
    c.lineWidth = 6; c.strokeStyle = INK; c.fillStyle = '#c9965c';
    c.beginPath(); c.moveTo(34, 28); c.lineTo(94, 28); c.lineTo(84, 108); c.lineTo(44, 108); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.ellipse(64, 28, 30, 10, 0, 0, Math.PI * 2); c.fillStyle = '#ddb07a'; c.fill(); c.stroke();
    c.fillStyle = '#8a5e34';
    for (const [x, y] of [[52, 58], [74, 72], [58, 90], [70, 48]]) { c.beginPath(); c.arc(x, y, 4, 0, Math.PI * 2); c.fill(); }
  },
  cushion(c) { // whoopee cushion
    c.lineWidth = 6; c.strokeStyle = INK; c.lineJoin = 'round'; c.fillStyle = '#ff5fa2';
    c.beginPath(); c.ellipse(58, 70, 46, 38, 0, 0, Math.PI * 2); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(96, 58); c.lineTo(120, 50); c.lineTo(122, 74); c.lineTo(98, 80); c.closePath(); c.fill(); c.stroke();
    c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 5; c.lineCap = 'round';
    c.beginPath(); c.moveTo(30, 56); c.quadraticCurveTo(38, 42, 54, 40); c.stroke();
  },
};

export function icon(name: IconName): HTMLCanvasElement {
  let cv = cache.get(name);
  if (!cv) {
    cv = document.createElement('canvas');
    cv.width = cv.height = S;
    DRAW[name](cv.getContext('2d')!);
    cache.set(name, cv);
  }
  return cv;
}

export function iconUrl(name: IconName): string {
  let u = urls.get(name);
  if (!u) { u = icon(name).toDataURL(); urls.set(name, u); }
  return u;
}

export const SPECIAL_ICON: IconName[] = ['box', 'match', 'poop', 'rocket', 'plunger', 'cork', 'cushion'];
