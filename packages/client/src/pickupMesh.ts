import * as THREE from 'three';
import type { Pickup, PickupKind } from '../../shared/src/sim';

const SCALE = 1.6;

const GLOW: Record<PickupKind, number> = {
  pill: 0xff6b6b, egg: 0xfff2b0, burrito: 0x9fe8ff, chili: 0xff4a2a, bean: 0xd9a066,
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
const lit = (c: number) => new THREE.MeshLambertMaterial({ color: c, emissive: c, emissiveIntensity: 0.35 });

function makeMesh(kind: PickupKind): THREE.Object3D {
  const g = new THREE.Group();
  switch (kind) {
    case 'pill': {
      const geo = new THREE.CapsuleGeometry(0.14, 0.3, 6, 12);
      const pos = geo.getAttribute('position');
      const colors: number[] = [];
      for (let i = 0; i < pos.count; i++) {
        const top = pos.getY(i) > 0;
        colors.push(top ? 0.95 : 0.9, top ? 0.95 : 0.2, top ? 0.95 : 0.24);
      }
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x552222 }));
      m.rotation.z = 0.6;
      g.add(m);
      break;
    }
    case 'egg': {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12), lit(0xf3ead6));
      m.scale.set(1, 1.3, 1);
      g.add(m);
      break;
    }
    case 'burrito': {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.4, 6, 12), lit(0xd9b277));
      body.rotation.z = Math.PI / 2;
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.12, 14), lit(0xb8f0ff));
      band.rotation.z = Math.PI / 2;
      band.position.x = 0.12;
      g.add(body, band);
      break;
    }
    case 'chili': {
      const body = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.55, 12), lit(0xd8281e));
      body.rotation.z = Math.PI * 0.85;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.14, 8), lit(0x3f9a35));
      stem.position.set(-0.08, 0.25, 0);
      stem.rotation.z = 0.5;
      g.add(body, stem);
      break;
    }
    case 'bean': {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 8), lit(0x8a4b2a));
      m.scale.set(1.35, 0.85, 0.85);
      g.add(m);
      break;
    }
  }
  g.scale.setScalar(SCALE);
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
        new THREE.CircleGeometry(0.6, 24),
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
      it.spin.position.y = bob + 0.1;
      it.spin.rotation.y = time * 1.6 + i;
      const pulse = 0.5 + 0.5 * Math.sin(time * 4 + i * 1.7);
      it.halo.position.y = bob + 0.1;
      it.halo.scale.setScalar(1.3 + pulse * 0.5);
      (it.halo.material as THREE.SpriteMaterial).opacity = 0.55 + pulse * 0.4;
      (it.halo.material as THREE.SpriteMaterial).rotation = time * 0.6 + i;
      it.disc.position.y = -0.53;
      (it.disc.material as THREE.MeshBasicMaterial).opacity = 0.25 + pulse * 0.25;
    }
  }
}
