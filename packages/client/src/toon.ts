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

// Characters: same light levels, but a smooth ramp (no bands) so the spheres read as soft squishy toys.
// The ink outline keeps them in the cartoon style of the hard-stepped world.
let softRamp: THREE.DataTexture | null = null;
function softRampTexture(): THREE.DataTexture {
  if (softRamp) return softRamp;
  const N = 64, data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1); // 0.5 = the terminator (three samples the ramp at dot(N, L) * 0.5 + 0.5)
    const k = Math.min(1, Math.max(0, (t - 0.3) / 0.65)), s = k * k * (3 - 2 * k);
    const v = Math.round(125 + 130 * s);
    data.set([v, v, v, 255], i * 4);
  }
  softRamp = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat);
  softRamp.minFilter = softRamp.magFilter = THREE.LinearFilter;
  softRamp.needsUpdate = true;
  return softRamp;
}

export function toon(params: THREE.MeshToonMaterialParameters = {}, soft = false): THREE.MeshToonMaterial {
  return new THREE.MeshToonMaterial({ gradientMap: soft ? softRampTexture() : rampTexture(), ...params });
}
