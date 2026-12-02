// Cel shading: every lit surface uses a toon material with the same hard-stepped light ramp.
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

// Characters: two flat tones, cartoon style. The light is fixed to the screen (from the viewer's upper right,
// a little toward them), so every sphere wears the same crescent of shadow along its lower-left edge
// whichever way it faces. The world keeps its stepped bands and the real sun.
export function celPatch(sh: { fragmentShader: string }): void {
  sh.fragmentShader = sh.fragmentShader.replace('#include <gradientmap_pars_fragment>', /* glsl */ `
    vec3 getGradientIrradiance( vec3 normal, vec3 lightDirection ) {
      float d = dot(normal, normalize(vec3(0.62, 0.42, 0.66))); // view space: +x right, +y up, +z toward the viewer
      return vec3(mix(0.6, 1.0, smoothstep(-0.24, -0.19, d)));  // threshold below zero: a crescent, not a half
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
