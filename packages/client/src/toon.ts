// Cel shading: every lit surface uses a toon material with the same hard-stepped light ramp.
// (The ink outlines are drawn afterwards by the post pass in gasFog.ts.)
import * as THREE from 'three';

let ramp: THREE.DataTexture | null = null;
function rampTexture(): THREE.DataTexture {
  if (ramp) return ramp;
  // shadow / mid / lit / highlight bands
  const data = new Uint8Array([120, 120, 120, 255, 185, 185, 185, 255, 235, 235, 235, 255, 255, 255, 255, 255]);
  ramp = new THREE.DataTexture(data, 4, 1, THREE.RGBAFormat);
  ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
  ramp.needsUpdate = true;
  return ramp;
}

export function toon(params: THREE.MeshToonMaterialParameters = {}): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({ gradientMap: rampTexture(), ...params });
}
