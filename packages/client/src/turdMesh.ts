import * as THREE from 'three';
import type { Turd } from '../../shared/src/sim';

// Soft-serve swirl from three squashed spheres + a tip. Pooled.
const brown = new THREE.MeshLambertMaterial({ color: 0x6b3f1d });
const dark = new THREE.MeshLambertMaterial({ color: 0x55301a });
const tiers: [number, number, THREE.Material][] = [[0.2, 0.0, brown], [0.15, 0.11, dark], [0.1, 0.2, brown]];

function makeTurd(): THREE.Group {
  const g = new THREE.Group();
  for (const [r, y, m] of tiers) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), m);
    s.scale.set(1, 0.6, 1);
    s.position.y = y;
    g.add(s);
  }
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.12, 8), dark);
  tip.position.set(0.02, 0.28, 0);
  tip.rotation.z = -0.4;
  g.add(tip);
  return g;
}

// three wavy stink lines, drawn once
function stinkTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.strokeStyle = '#9fc24a';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  for (const x0 of [14, 32, 50]) {
    ctx.beginPath();
    for (let y = 90; y >= 8; y -= 2) {
      const x = x0 + Math.sin(y * 0.14 + x0) * 5;
      if (y === 90) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const stinkMat = new THREE.SpriteMaterial({ map: stinkTexture(), transparent: true, depthWrite: false });

export class TurdMeshes {
  private pool: THREE.Group[] = [];
  private stinks: THREE.Sprite[] = [];
  readonly group = new THREE.Group();
  constructor(scene: THREE.Scene) { scene.add(this.group); }

  update(turds: Turd[], time: number): void {
    while (this.pool.length < turds.length) {
      const m = makeTurd();
      this.pool.push(m);
      this.group.add(m);
      const st = new THREE.Sprite(stinkMat.clone());
      st.scale.set(0.45, 0.68, 1);
      this.stinks.push(st);
      this.group.add(st);
    }
    for (let i = 0; i < this.pool.length; i++) {
      const m = this.pool[i], t = turds[i];
      const st = this.stinks[i];
      m.visible = !!t;
      st.visible = !!t && t.landed;
      if (!t) continue;
      if (t.landed) {
        const ph = (time * 0.7 + t.id * 0.37) % 1;
        st.position.set(t.x, t.y + 0.45 + ph * 0.35, t.z);
        (st.material as THREE.SpriteMaterial).opacity = Math.sin(ph * Math.PI) * 0.85;
      }
      m.position.set(t.x, t.y - 0.06, t.z);
      m.rotation.y = t.id * 2.4;
      if (t.landed) {
        // little wobble so they catch the eye
        const w = 1 + Math.sin(time * 5 + t.id) * 0.04;
        m.scale.set(1.25 * w, 1.25 * (2 - w), 1.25 * w);
        m.rotation.x = m.rotation.z = 0;
      } else {
        m.rotation.x = time * 9;
        m.rotation.z = time * 6;
        m.scale.setScalar(1.25);
      }
    }
  }
}
