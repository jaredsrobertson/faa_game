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
      return mix(vec3(0.5, 0.5, 0.68), vec3(1.0), smoothstep(-0.24, -0.19, d)); // threshold below zero: a crescent, not a half; the shadow side is cool
    }`).replace('#include <map_fragment>', `#include <map_fragment>
    // less "plastic toy": colours a step less saturated, and a faint mottle so the skin isn't a perfect sheet
    diffuseColor.rgb = mix(vec3(dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114))), diffuseColor.rgb, 0.8) * 0.94;
    #ifdef USE_MAP
      vec2 mq = vMapUv * vec2(90.0, 45.0);
      float mot = fract(sin(dot(floor(mq), vec2(12.9898, 78.233))) * 43758.5453);
      diffuseColor.rgb *= 0.965 + 0.05 * mot;
    #endif`);
}

// World surfaces: the toon ramp plus world-space grime so nothing is a flat colour. Projected from whichever
// axis the face looks along (no UVs needed, no seams). 'rough' = concrete / dirt: stains, specks, darker at
// the foot of walls. 'metal' = adds plate seams, rivets and brushed streaks. Fine detail fades with distance so
// it never shimmers.
const GRIME = /* glsl */ `
varying vec3 vWPos; varying vec3 vWNrm;
float gh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gh(i), gh(i + vec2(1.0, 0.0)), f.x), mix(gh(i + vec2(0.0, 1.0)), gh(i + vec2(1.0, 1.0)), f.x), f.y); }
`;
export function surface(kind: 'rough' | 'metal', params: THREE.MeshToonMaterialParameters = {}): THREE.MeshToonMaterial {
  const m = toon(params);
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n{ vec4 wp4 = modelMatrix * vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\n wp4 = modelMatrix * instanceMatrix * vec4(transformed, 1.0);\n#endif\n vWPos = wp4.xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal); }');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\n' + GRIME)
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        vec3 an = abs(vWNrm);
        vec2 p = an.y > 0.5 ? vWPos.xz : (an.x > an.z ? vWPos.zy : vWPos.xy);
        float far = 1.0 - smoothstep(14.0, 34.0, length(vViewPosition));
        float blot = gn(p * 0.31) * 0.6 + gn(p * 1.2 + 7.0) * 0.4;
        float g = mix(0.74, 1.1, blot);
        float sp = gh(floor(p * 34.0));
        g *= 1.0 - far * (sp > 0.95 ? 0.18 : sp < 0.025 ? -0.12 : 0.0);
        if (an.y < 0.5) g *= mix(0.55, 1.0, smoothstep(0.0, 1.1, vWPos.y));    // grime at the foot of walls
        ${kind === 'metal' ? `
        vec2 cp = p / 2.0, cf = abs(fract(cp) - 0.5);
        g *= 1.0 - 0.35 * smoothstep(0.47, 0.49, max(cf.x, cf.y));                 // plate seams
        float rv = length(abs(fract(cp) - 0.5) - vec2(0.43));
        g *= 1.0 - far * 0.35 * (1.0 - smoothstep(0.02, 0.035, rv));                 // rivets at the plate corners
        g *= mix(0.9, 1.06, gn(vec2(p.x * 0.6, p.y * 26.0)) * far + (1.0 - far) * 0.5); // brushed streaks
        float rust = smoothstep(0.62, 0.78, gn(p * 0.45 + 31.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.2, 0.12), rust * 0.55);` : ''}
        diffuseColor.rgb *= g;
      }`);
  };
  return m;
}

// real shadows on (medium / high graphics): spheres then skip their painted blob shadow
export const SHADOWS = { on: true };

// soft = a character (cel); otherwise the world's stepped ramp
export function toon(params: THREE.MeshToonMaterialParameters = {}, soft = false): THREE.MeshToonMaterial {
  const m = new THREE.MeshToonMaterial({ gradientMap: rampTexture(), ...params });
  if (soft) m.onBeforeCompile = celPatch;
  return m;
}
