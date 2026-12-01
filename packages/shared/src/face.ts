// Character customization. Sent to the server on join; rendered by the client.
export interface Face {
  color: number;       // index into BODY_COLORS
  eyes: number;        // index into EYE_STYLES (2D, drawn on the sphere)
  eyeSpacing: number;  // 0..1
  eyeHeight: number;   // 0..1
  mouth: number;       // index into MOUTH_STYLES
  mouthHeight: number; // 0..1
  mouthCurve: number;  // -1 frown .. +1 smile (open mouth ignores it)
  butt: number;        // 0.6..1.6 cheek size
}

// 7 bold, far-apart colors. No black / white, and no green (the gas owns yellow-green).
export const BODY_COLORS = [
  0xff7a2e, // orange
  0xe8413c, // red
  0xff6eb4, // pink
  0x9b5de5, // purple
  0x3a86ff, // blue
  0x22c3b5, // teal
  0xffc93c, // gold
];
export const TEAM_COLORS = [0xe0503c, 0x3c78e0];
export const TEAM_NAMES = ['RED', 'BLUE'];
export const EYE_STYLES = ['dots', 'googly', 'spiral', 'stoned', 'star'];
export const MOUTH_STYLES = ['line', 'wavy', 'spiky', 'open'];

export const DEFAULT_FACE: Face = {
  color: 0, eyes: 1, eyeSpacing: 0.45, eyeHeight: 0.55,
  mouth: 0, mouthHeight: 0.5, mouthCurve: 0.7, butt: 1,
};

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function sanitizeFace(raw: unknown): Face {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (k: keyof Face, lo: number, hi: number) => {
    const v = Number(r[k]);
    return Number.isFinite(v) ? clamp(v, lo, hi) : DEFAULT_FACE[k];
  };
  const int = (k: keyof Face, max: number) => Math.round(num(k, 0, max));
  return {
    color: int('color', BODY_COLORS.length - 1),
    eyes: int('eyes', EYE_STYLES.length - 1),
    eyeSpacing: num('eyeSpacing', 0, 1),
    eyeHeight: num('eyeHeight', 0, 1),
    mouth: int('mouth', MOUTH_STYLES.length - 1),
    mouthHeight: num('mouthHeight', 0, 1),
    mouthCurve: num('mouthCurve', -1, 1),
    butt: num('butt', 0.6, 1.6),
  };
}

export function randomFace(rng: () => number): Face {
  return {
    color: Math.floor(rng() * BODY_COLORS.length),
    eyes: Math.floor(rng() * EYE_STYLES.length),
    eyeSpacing: 0.2 + rng() * 0.6,
    eyeHeight: 0.3 + rng() * 0.5,
    mouth: Math.floor(rng() * MOUTH_STYLES.length),
    mouthHeight: 0.25 + rng() * 0.5,
    mouthCurve: rng() * 2 - 0.7,
    butt: 0.7 + rng() * 0.8,
  };
}

export const faceColor = (f: Face): number => BODY_COLORS[f.color] ?? BODY_COLORS[0];
