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

// Characters: two flat tones with one crisp shadow edge (classic cartoon cel). The world keeps its stepped bands.
export function celPatch(sh: { fragmentShader: string }): void {
  sh.fragmentShader = sh.fragmentShader.replace('#include <gradientmap_pars_fragment>', /* glsl */ `
    vec3 getGradientIrradiance( vec3 normal, vec3 lightDirection ) {
      float d = dot(normal, lightDirection);
      return vec3(mix(0.56, 1.0, smoothstep(-0.02, 0.03, d))); // a hair of softness so the edge doesn't crawl
    }`);
}

// real shadows on (medium / high graphics): spheres then skip their painted blob shadow
export const SHADOWS = { on: true };

// soft = a character (cel); otherwise the world's stepped ramp
export function toon(params: THREE.MeshToonMaterialParameters = {}, soft = false): THREE.MeshToonMaterial {
  const m = new THREE.MeshToonMaterial({ gradientMap: rampTexture(), ...params });
  if (soft) m.onBeforeCompile = celPatch;
  return m;
}
