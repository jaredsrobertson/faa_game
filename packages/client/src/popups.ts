// Things that float in the world as sprites: the quick "+HP" pop above a sphere that grabbed
// a pickup, and thrown specials in flight.
import * as THREE from 'three';
import { icon, SPECIAL_ICON, type IconName } from './icons';

const texCache = new Map<string, THREE.CanvasTexture>();

// icon + label side by side
function popTexture(name: IconName, text: string, color: string): THREE.CanvasTexture {
  const key = `${name}|${text}|${color}`;
  let t = texCache.get(key);
  if (t) return t;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = FONT;
  const w = probe.measureText(text).width;
  const c = document.createElement('canvas');
  c.width = Math.ceil(100 + 10 + w + 28); c.height = 128; // as wide as the label needs
  const ctx = c.getContext('2d')!;
  ctx.font = FONT;
  const x0 = 14;
  ctx.drawImage(icon(name), x0, 14, 100, 100);
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 14; ctx.strokeStyle = '#1a1026';
  ctx.strokeText(text, x0 + 110, 68);
  ctx.fillStyle = color;
  ctx.fillText(text, x0 + 110, 68);
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t);
  return t;
}

// a speech bubble (quick chat and chat lines, over the speaker's head)
function sayTexture(text: string): THREE.CanvasTexture {
  const key = `say|${text}`;
  let t = texCache.get(key);
  if (t) return t;
  const font = '600 54px system-ui, "Segoe UI", Arial, sans-serif';
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = font;
  const w = Math.min(900, probe.measureText(text).width);
  const c = document.createElement('canvas');
  c.width = Math.ceil(w + 70); c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ede6d6'; ctx.strokeStyle = '#0d0b12'; ctx.lineWidth = 8;
  ctx.beginPath(); ctx.roundRect(6, 6, c.width - 12, 92, 18); ctx.moveTo(c.width / 2 - 16, 96); ctx.lineTo(c.width / 2, 122); ctx.lineTo(c.width / 2 + 16, 96);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#0d0b12'; ctx.font = font; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.fillText(text, c.width / 2, 54, w);
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t);
  return t;
}

function iconTexture(name: IconName): THREE.CanvasTexture {
  const key = `icon|${name}`;
  let t = texCache.get(key);
  if (!t) { t = new THREE.CanvasTexture(icon(name)); t.colorSpace = THREE.SRGBColorSpace; texCache.set(key, t); }
  return t;
}

const FONT = '400 62px Bungee, "Arial Rounded MT Bold", Arial, sans-serif';

function numTexture(text: string, color: string): THREE.CanvasTexture {
  const key = `num|${text}|${color}`;
  let t = texCache.get(key);
  if (t) return t;
  const c = document.createElement('canvas');
  c.height = 128; c.width = 64 + text.length * 62;
  const ctx = c.getContext('2d')!;
  ctx.font = FONT;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 16; ctx.strokeStyle = '#1a1026';
  ctx.strokeText(text, c.width / 2, 68);
  ctx.fillStyle = color;
  ctx.fillText(text, c.width / 2, 68);
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t);
  return t;
}

const LIFE = 1.0;
const NUM_LIFE = 1.5, NUM_COLOR = '#ff7a2e';
interface Num { sprite: THREE.Sprite; id: number; t: number; ox: number; size: number; }
interface Pop { sprite: THREE.Sprite; id: number; t: number; }

export class Popups {
  private pops: Pop[] = [];
  private nums: Num[] = [];
  private pool: THREE.Sprite[] = [];
  private shots = new Map<number, { sprite: THREE.Sprite; seen: boolean }>();
  private group = new THREE.Group();
  private helds = new Map<number, { sprite: THREE.Sprite; kind: number }>();

  constructor(scene: THREE.Scene) { scene.add(this.group); }

  private sprite(map: THREE.Texture): THREE.Sprite {
    const s = this.pool.pop() ?? new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false }));
    const m = s.material as THREE.SpriteMaterial;
    m.map = map; m.opacity = 1; m.rotation = 0; m.needsUpdate = true;
    s.renderOrder = 20;
    s.visible = true;
    this.group.add(s);
    return s;
  }
  private release(s: THREE.Sprite): void { this.group.remove(s); this.pool.push(s); }

  // quick pop above player `id`
  pop(id: number, name: IconName, text: string, color: string): void {
    for (const p of this.pops) if (p.id === id) p.t = Math.max(p.t, LIFE - 0.15); // replace the old one
    const s = this.sprite(popTexture(name, text, color));
    s.visible = false; // until the first follow()
    this.pops.push({ sprite: s, id, t: 0 });
  }

  // speech bubble over player `id`
  say(id: number, text: string): void {
    for (const p of this.pops) if (p.id === id) p.t = Math.max(p.t, LIFE - 0.15);
    const s = this.sprite(sayTexture(text.slice(0, 40)));
    s.visible = false;
    this.pops.push({ sprite: s, id, t: 0 });
  }

  // damage number flying off player `id` (they stack, each drifting its own way)
  num(id: number, dmg: number, size = 1): void {
    if (this.nums.length > 40) return;
    const s = this.sprite(numTexture(String(dmg), NUM_COLOR));
    s.visible = false;
    this.nums.push({ sprite: s, id, t: 0, ox: (Math.random() - 0.5) * 1.1, size });
  }

  // call for each rendered player
  follow(id: number, x: number, y: number, z: number, cam?: THREE.Vector3): void {
    for (const n of this.nums) {
      if (n.id !== id) continue;
      const k = n.t / NUM_LIFE, grow = Math.min(1, n.t / 0.08) * (1 + Math.max(0, 0.25 - n.t) * 2);
      n.sprite.position.set(x + n.ox * k, y + 0.9 + k * 1.6, z);
      const img = (n.sprite.material as THREE.SpriteMaterial).map!.image as HTMLCanvasElement;
      // bigger the farther away, so they read across the arena
      const far = Math.min(4, Math.max(1, cam ? Math.hypot(cam.x - x, cam.y - y, cam.z - z) / 8 : 1));
      n.sprite.scale.set(1.0 * n.size * far * (img.width / img.height) * grow, 1.0 * n.size * far * grow, 1);
      (n.sprite.material as THREE.SpriteMaterial).opacity = 0.85 * (k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3);
      n.sprite.visible = true;
    }
    for (const p of this.pops) {
      if (p.id !== id) continue;
      const k = p.t / LIFE;
      const grow = Math.min(1, p.t / 0.12);
      p.sprite.position.set(x, y + 0.95 + k * 0.7, z);
      const img = (p.sprite.material as THREE.SpriteMaterial).map!.image as HTMLCanvasElement;
      p.sprite.scale.set(0.9 * (img.width / img.height) * grow, 0.9 * grow, 1);
      (p.sprite.material as THREE.SpriteMaterial).opacity = k < 0.55 ? 1 : 1 - (k - 0.55) / 0.45;
      p.sprite.visible = true;
    }
  }

  // a special someone is holding, bobbing over their head (kind 0: nothing)
  held(id: number, kind: number, x: number, y: number, z: number, time: number): void {
    let h = this.helds.get(id);
    if (h && h.kind !== kind) { this.release(h.sprite); this.helds.delete(id); h = undefined; }
    if (!kind) return;
    if (!h) {
      h = { sprite: this.sprite(iconTexture(SPECIAL_ICON[kind] ?? 'box')), kind };
      this.helds.set(id, h);
    }
    const s = 0.5 + Math.sin(time * 5 + id) * 0.04;
    h.sprite.scale.set(s, s, 1);
    h.sprite.position.set(x, y + 1.7 + Math.sin(time * 3 + id) * 0.06, z);
  }

  // thrown specials: ease toward the latest known spot
  shotsUpdate(shots: readonly { id: number; kind: number; x: number; y: number; z: number }[], dt: number, time: number): void {
    for (const e of this.shots.values()) e.seen = false;
    for (const sh of shots) {
      let e = this.shots.get(sh.id);
      if (!e) {
        e = { sprite: this.sprite(iconTexture(SPECIAL_ICON[sh.kind] ?? 'box')), seen: true };
        e.sprite.position.set(sh.x, sh.y, sh.z);
        e.sprite.scale.set(0.85, 0.85, 1);
        this.shots.set(sh.id, e);
      }
      e.seen = true;
      const k = Math.min(1, dt * 25);
      e.sprite.position.x += (sh.x - e.sprite.position.x) * k;
      e.sprite.position.y += (sh.y - e.sprite.position.y) * k;
      e.sprite.position.z += (sh.z - e.sprite.position.z) * k;
      (e.sprite.material as THREE.SpriteMaterial).rotation = sh.kind === 3 ? 0 : time * 9 + sh.id;
    }
    for (const [id, e] of this.shots) if (!e.seen) { this.release(e.sprite); this.shots.delete(id); }
  }

  update(dt: number): void {
    for (let k = this.nums.length - 1; k >= 0; k--) {
      const n = this.nums[k];
      n.t += dt;
      if (n.t >= NUM_LIFE) { this.release(n.sprite); this.nums.splice(k, 1); }
    }
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      p.t += dt;
      if (p.t >= LIFE) { this.release(p.sprite); this.pops.splice(i, 1); }
    }
  }

  clear(): void {
    for (const p of this.pops) this.release(p.sprite);
    this.pops.length = 0;
    for (const e of this.shots.values()) this.release(e.sprite);
    this.shots.clear();
    for (const n of this.nums) this.release(n.sprite);
    this.nums.length = 0;
    for (const h of this.helds.values()) this.release(h.sprite);
    this.helds.clear();
  }
}
