import * as THREE from 'three';
import { toon } from './toon';
import type { Pickup, PickupKind } from '../../shared/src/sim';

const SCALE = 2.4;

const GLOW: Record<PickupKind, number> = {
  pill: 0x7dff8a, egg: 0xfff2b0, chili: 0xff4a2a, prune: 0xc07aff, fresh: 0x7affb0, box: 0xff5050,
};

let haloTex: THREE.Texture | null = null;
function halo(): THREE.Texture {
  if (haloTex) return haloTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  // four sparkle rays
  ctx.globalCompositeOperation = 'lighter';
  for (const [w, h] of [[128, 6], [6, 128]]) {
    const r = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, 'rgba(255,255,255,0.9)');
    r.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = r;
    ctx.fillRect(64 - w / 2, 64 - h / 2, w, h);
  }
  haloTex = new THREE.CanvasTexture(c);
  return haloTex;
}

// self-lit so pickups read in shadow and at distance
const lit = (c: number) => toon({ color: c, emissive: c, emissiveIntensity: 0.35 });

function questionTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e0322c'; ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#8f1a16'; ctx.lineWidth = 10; ctx.strokeRect(5, 5, 118, 118);
  ctx.fillStyle = '#fff'; ctx.font = 'bold 96px Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('?', 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeMesh(kind: PickupKind): THREE.Object3D {
  const g = new THREE.Group();
  switch (kind) {
    case 'pill': { // first-aid kit: white case, red cross on both faces, handle
      const white = lit(0xf4f4ee), red = lit(0xe02a2a);
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.32, 0.16), white));
      for (const z of [0.085, -0.085]) {
        const v = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 0.02), red); v.position.z = z;
        const h = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.02), red); h.position.z = z;
        g.add(v, h);
      }
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.02, 6, 12, Math.PI), lit(0x8a8a86));
      handle.position.y = 0.16;
      g.add(handle);
      break;
    }
    case 'egg': { // proper egg: fat bottom, narrow top
      const pts: THREE.Vector2[] = [];
      for (let i = 0; i <= 16; i++) {
        const t = (i / 16) * Math.PI;
        pts.push(new THREE.Vector2(0.19 * Math.sin(t) * (1 + 0.24 * Math.cos(t)), -Math.cos(t) * 0.26));
      }
      g.add(new THREE.Mesh(new THREE.LatheGeometry(pts, 18), lit(0xfbf3de)));
      break;
    }
    case 'chili': { // curved tapering body, green cap, bent stem
      const geo = new THREE.CylinderGeometry(0.115, 0.012, 0.62, 12, 12);
      const pos = geo.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i), k = 0.31 - y; // 0 at the shoulder, 0.62 at the tip
        const bulge = 1 + 0.18 * Math.sin(Math.min(1, k / 0.3) * Math.PI); // slight belly under the cap
        pos.setX(i, pos.getX(i) * bulge + k * k * 0.75);
        pos.setZ(i, pos.getZ(i) * bulge);
      }
      geo.computeVertexNormals();
      const body = new THREE.Mesh(geo, lit(0xd8281e));
      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), lit(0xd8281e));
      shoulder.position.y = 0.31; shoulder.scale.y = 0.5;
      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.09, 8), lit(0x3f9a35));
      cap.position.y = 0.37;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 0.16, 6), lit(0x3f9a35));
      stem.position.set(0.03, 0.46, 0); stem.rotation.z = -0.5;
      const all = new THREE.Group();
      all.add(body, shoulder, cap, stem);
      all.rotation.z = 0.5; all.position.x = -0.1;
      g.add(all);
      break;
    }
    case 'prune': { // juice bottle: purple body, yellow label, white cap
      const pts: THREE.Vector2[] = [[0, -0.26], [0.15, -0.26], [0.16, -0.22], [0.16, 0.06], [0.07, 0.16], [0.06, 0.22], [0, 0.22]].map(([x, y]) => new THREE.Vector2(x, y));
      g.add(new THREE.Mesh(new THREE.LatheGeometry(pts, 16), lit(0x5a2a5e)));
      const label = new THREE.Mesh(new THREE.CylinderGeometry(0.165, 0.165, 0.14, 16), lit(0xffd23a));
      label.position.y = -0.08;
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.07, 12), lit(0xf4f4f0));
      cap.position.y = 0.25;
      g.add(label, cap);
      break;
    }
    case 'fresh': { // flat pine-tree freshener
      const sh = new THREE.Shape();
      sh.moveTo(0, 0.3); sh.lineTo(0.12, 0.14); sh.lineTo(0.07, 0.14); sh.lineTo(0.18, -0.02); sh.lineTo(0.1, -0.02);
      sh.lineTo(0.22, -0.2); sh.lineTo(-0.22, -0.2); sh.lineTo(-0.1, -0.02); sh.lineTo(-0.18, -0.02); sh.lineTo(-0.07, 0.14); sh.lineTo(-0.12, 0.14); sh.closePath();
      const tree = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.03, bevelEnabled: false }), lit(0x4fd07a));
      tree.position.z = -0.015;
      const trunk = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.07, 0.03), lit(0x7a4a26));
      trunk.position.y = -0.235;
      g.add(tree, trunk);
      break;
    }
    case 'box': {
      const tex = questionTexture();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), toon({ map: tex, emissive: 0x661414, emissiveIntensity: 0.6 })));
      break;
    }
  }
  g.scale.multiplyScalar(SCALE);
  return g;
}

interface Item { obj: THREE.Group; spin: THREE.Object3D; halo: THREE.Sprite; beam: THREE.Mesh; disc: THREE.Mesh; }

export class PickupMeshes {
  private items: Item[] = [];
  readonly group = new THREE.Group();

  constructor(scene: THREE.Scene, pickups: Pickup[]) {
    const beamGeo = new THREE.CylinderGeometry(0.05, 0.22, 4, 10, 1, true);
    beamGeo.translate(0, 2, 0);
    for (const pk of pickups) {
      const color = GLOW[pk.kind];
      const obj = new THREE.Group();
      const spin = makeMesh(pk.kind);
      const h = new THREE.Sprite(new THREE.SpriteMaterial({
        map: halo(), color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      }));
      h.scale.setScalar(1.5);
      const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
      }));
      beam.position.y = -0.55;
      const disc = new THREE.Mesh(
        new THREE.CircleGeometry(0.9, 24),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      disc.rotation.x = -Math.PI / 2;
      obj.add(spin, h, beam, disc);
      this.items.push({ obj, spin, halo: h, beam, disc });
      this.group.add(obj);
    }
    scene.add(this.group);
  }

  update(pickups: Pickup[], time: number): void {
    for (let i = 0; i < pickups.length; i++) {
      const pk = pickups[i], it = this.items[i];
      if (!it) continue;
      it.obj.visible = pk.active;
      if (!pk.active) continue;
      const bob = Math.sin(time * 2.4 + i) * 0.12;
      it.obj.position.set(pk.x, pk.y, pk.z);
      it.spin.position.y = bob + 0.32; // big models: keep the bottom off the floor
      it.spin.rotation.y = time * 1.6 + i;
      const pulse = 0.5 + 0.5 * Math.sin(time * 4 + i * 1.7);
      it.halo.position.y = bob + 0.32;
      it.halo.scale.setScalar(1.95 + pulse * 0.75);
      (it.halo.material as THREE.SpriteMaterial).opacity = 0.55 + pulse * 0.4;
      (it.halo.material as THREE.SpriteMaterial).rotation = time * 0.6 + i;
      it.disc.position.y = -0.53;
      (it.disc.material as THREE.MeshBasicMaterial).opacity = 0.25 + pulse * 0.25;
    }
  }
}
