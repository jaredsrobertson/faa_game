import * as THREE from 'three';
import { toon } from './toon';
import { TURD_CUSHION, type Turd } from '../../shared/src/sim';

// Soft-serve swirl from three squashed spheres + a tip. Pooled; every turd shares the same few geometries
// (one set each used to mean ~24 GPU buffers per turd ever on screen at once).
const brown = toon({ color: 0x6b3f1d });
const dark = toon({ color: 0x55301a });
const tiers: [THREE.BufferGeometry, number, THREE.Material][] = [[new THREE.SphereGeometry(0.2, 12, 8), 0.0, brown], [new THREE.SphereGeometry(0.15, 12, 8), 0.11, dark], [new THREE.SphereGeometry(0.1, 12, 8), 0.2, brown]];
const TIP_GEO = new THREE.ConeGeometry(0.06, 0.12, 8);
const BLADDER_GEO = new THREE.SphereGeometry(0.26, 14, 8), NECK_GEO = new THREE.CylinderGeometry(0.06, 0.09, 0.16, 8);

function makeTurd(): THREE.Group {
  const g = new THREE.Group();
  for (const [geo, y, m] of tiers) {
    const s = new THREE.Mesh(geo, m);
    s.scale.set(1, 0.6, 1);
    s.position.y = y;
    g.add(s);
  }
  const tip = new THREE.Mesh(TIP_GEO, dark);
  tip.position.set(0.02, 0.28, 0);
  tip.rotation.z = -0.4;
  g.add(tip);
  return g;
}

// whoopee cushion: a flat pink bladder with a nozzle, lying in wait
const pink = toon({ color: 0xff5fa2 });
function makeCushion(): THREE.Group {
  const g = new THREE.Group();
  const body = new THREE.Mesh(BLADDER_GEO, pink);
  body.scale.set(1, 0.32, 1); body.position.y = 0.07;
  const neck = new THREE.Mesh(NECK_GEO, pink);
  neck.rotation.z = Math.PI / 2; neck.position.set(0.3, 0.05, 0);
  g.add(body, neck);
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
      const m = new THREE.Group();
      m.add(makeTurd(), makeCushion());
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
      const cushion = t.kind === TURD_CUSHION;
      m.children[0].visible = !cushion; m.children[1].visible = cushion;
      if (cushion) {
        st.visible = false;
        m.position.set(t.x, t.y, t.z);
        m.rotation.set(0, t.id * 2.4, 0);
        const w = 1 + Math.sin(time * 3 + t.id) * 0.06; // breathing, slightly
        m.scale.set(1.7 * w, 1.7, 1.7 * w);
        continue;
      }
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
        m.scale.set(1.7 * w, 1.7 * (2 - w), 1.7 * w);
        m.rotation.x = m.rotation.z = 0;
      } else {
        m.rotation.x = time * 9;
        m.rotation.z = time * 6;
        m.scale.setScalar(1.7);
      }
    }
  }
}
