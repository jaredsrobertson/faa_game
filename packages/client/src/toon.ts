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

// Characters: halftone shading, like a printed comic. Two flat tones; across the edge of the shadow the dark
// one arrives as screen-space dots that grow until they merge. (The world keeps its hard bands.)
export const HALFTONE = { value: 6 }; // dot spacing in pixels (set from the render height)
export function halftonePatch(sh: { uniforms: Record<string, { value: unknown }>; fragmentShader: string }): void {
  sh.uniforms.uHalftone = HALFTONE;
  sh.fragmentShader = sh.fragmentShader.replace('#include <gradientmap_pars_fragment>', /* glsl */ `
    uniform float uHalftone;
    vec3 getGradientIrradiance( vec3 normal, vec3 lightDirection ) {
      float shadow = 1.0 - smoothstep(0.24, 0.66, dot(normal, lightDirection) * 0.5 + 0.5);
      vec2 q = mat2(0.7071, -0.7071, 0.7071, 0.7071) * gl_FragCoord.xy / uHalftone;
      float r = length(fract(q) - 0.5);                 // 0 at a dot's centre, 0.707 at the cell corner
      float dark = 1.0 - smoothstep(-0.04, 0.04, r - shadow * 0.74);
      return vec3(mix(1.0, 0.52, dark));
    }`);
}

// soft = a character (halftone); otherwise the world's stepped ramp
export function toon(params: THREE.MeshToonMaterialParameters = {}, soft = false): THREE.MeshToonMaterial {
  const m = new THREE.MeshToonMaterial({ gradientMap: rampTexture(), ...params });
  if (soft) m.onBeforeCompile = halftonePatch;
  return m;
}
