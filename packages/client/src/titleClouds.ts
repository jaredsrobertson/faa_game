// Title screen dressing: two banks of fart-green cloud along the top and bottom of the picture.
// They sit in the 3D scene just in front of the camera (so the CRT glass bends them like everything else),
// drawn over the arena but under the logo.
import * as THREE from 'three';

const PER_BANK = 24;
const DIST = 3.2;                       // m in front of the camera
const TINTS = [0x8fd628, 0xb4ec2e, 0x6fbf1c, 0xa8e63c];

// one cartoon puff: solid body with a crisp soft rim, lit from the top left
function puffTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const body = ctx.createRadialGradient(50, 44, 4, 64, 64, 62);
  body.addColorStop(0, '#ffffff');
  body.addColorStop(0.55, '#e4e4e4');
  body.addColorStop(1, '#a8a8a8');
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(64, 64, 62, 0, 7); ctx.fill();
  const rim = ctx.createRadialGradient(64, 64, 0, 64, 64, 63);
  rim.addColorStop(0, 'rgba(0,0,0,1)'); rim.addColorStop(0.8, 'rgba(0,0,0,1)'); rim.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Cloud { sprite: THREE.Sprite; side: number; u: number; speed: number; inset: number; size: number; phase: number; }

export class TitleClouds {
  readonly group = new THREE.Group();
  private tex = puffTexture();
  private clouds: Cloud[] = [];
  private fwd = new THREE.Vector3();
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();

  constructor() {
    for (const side of [1, -1]) for (let i = 0; i < PER_BANK; i++) {
      const back = i % 3 === 0; // a few bigger, fainter ones further in give the bank some depth
      const mat = new THREE.SpriteMaterial({
        map: this.tex, color: TINTS[(i + (side > 0 ? 0 : 2)) % TINTS.length], transparent: true,
        opacity: back ? 0.55 : 0.92, fog: false, toneMapped: false,
        // always drawn, and they write depth: the retro filter bands whatever has no depth as "sky", which made
        // these shimmer as they drifted
        depthTest: true, depthFunc: THREE.AlwaysDepth, depthWrite: true, alphaTest: 0.3,
      });
      const sprite = new THREE.Sprite(mat);
      // every puff gets its own place in the draw order: they all sit at the same depth, so leaving it to
      // distance sorting makes them swap (and flicker) as the camera drifts
      sprite.renderOrder = (back ? 30 : 40) + this.clouds.length * 0.1;
      sprite.frustumCulled = false;
      this.group.add(sprite);
      this.clouds.push({
        sprite, side, u: (i + Math.random() * 0.6) / PER_BANK, speed: (0.008 + Math.random() * 0.012) * (i % 2 ? 1 : -1),
        inset: back ? 0.03 + Math.random() * 0.04 : -0.07 + Math.random() * 0.06, size: back ? 0.26 + Math.random() * 0.08 : 0.2 + Math.random() * 0.1,
        phase: Math.random() * 6.28,
      });
    }
  }

  // lay the banks along the top and bottom edges of what `cam` sees
  place(cam: THREE.PerspectiveCamera, t: number): void {
    const viewH = 2 * DIST * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2), viewW = viewH * cam.aspect;
    cam.getWorldDirection(this.fwd);
    this.right.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    const span = viewW * 1.25;
    for (const c of this.clouds) {
      const u = c.u + c.speed * t;
      const x = (u - Math.floor(u) - 0.5) * span;
      const y = c.side * (0.5 - c.inset) * viewH + Math.sin(t * 0.5 + c.phase) * 0.02 * viewH;
      const s = c.size * viewH * (1 + 0.07 * Math.sin(t * 0.8 + c.phase * 2));
      c.sprite.position.copy(cam.position).addScaledVector(this.fwd, DIST).addScaledVector(this.right, x).addScaledVector(this.up, y);
      c.sprite.scale.set(s * 1.2, s, 1);
    }
  }
}
