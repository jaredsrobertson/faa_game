// Character customization. Sent to the server on join; rendered by the client.
export interface Face {
  color: number;       // index into BODY_COLORS
  eyes: number;        // index into EYE_STYLES (2D, drawn on the sphere)
  eyeSpacing: number;  // 0..1
  eyeHeight: number;   // 0..1
  eyeSize: number;     // 0.6..1.5
  mouth: number;       // index into MOUTH_STYLES
  mouthHeight: number; // 0..1
  mouthSize: number;   // 0.6..1.5
  butt: number;        // BUTT_MIN..BUTT_MAX cheek size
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
// new styles go on the END of these lists: saved faces store the index
export const EYE_STYLES = ['dots', 'googly', 'spiral', 'stoned', 'star', 'lashes', 'sleepy', 'shiny', 'squint', 'angry', 'sad',
  'teary', 'tired', 'cat', 'pinprick', 'sparkle', 'glare', 'hollow'];
export const MOUTH_STYLES = ['smile', 'wavy', 'spiky', 'open', 'frown', 'pout', 'unimpressed', 'smirk', 'kitty', 'kiss', 'dot',
  'grin', 'gritted', 'toothy', 'fangs', 'tongue', 'sawtooth', 'caret', 'drool'];

export const BUTT_MIN = 0.85, BUTT_MAX = 1.2;   // always visible, never huge
export const SIZE_MIN = 0.6, SIZE_MAX = 1.5;    // eye / mouth size

export const DEFAULT_FACE: Face = {
  color: 0, eyes: 1, eyeSpacing: 0.45, eyeHeight: 0.55, eyeSize: 1,
  mouth: 0, mouthHeight: 0.5, mouthSize: 1, butt: 1,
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
    eyeSize: num('eyeSize', SIZE_MIN, SIZE_MAX),
    mouth: int('mouth', MOUTH_STYLES.length - 1),
    mouthHeight: num('mouthHeight', 0, 1),
    mouthSize: num('mouthSize', SIZE_MIN, SIZE_MAX),
    butt: num('butt', BUTT_MIN, BUTT_MAX),
  };
}

// the whole range of every setting: no two should look alike
export function randomFace(rng: () => number): Face {
  return {
    color: Math.floor(rng() * BODY_COLORS.length),
    eyes: Math.floor(rng() * EYE_STYLES.length),
    eyeSpacing: rng(),
    eyeHeight: rng(),
    mouth: Math.floor(rng() * MOUTH_STYLES.length),
    mouthHeight: rng(),
    butt: BUTT_MIN + rng() * (BUTT_MAX - BUTT_MIN),
    eyeSize: SIZE_MIN + rng() * (SIZE_MAX - SIZE_MIN),
    mouthSize: SIZE_MIN + rng() * (SIZE_MAX - SIZE_MIN),
  };
}

export const faceColor = (f: Face): number => BODY_COLORS[f.color] ?? BODY_COLORS[0];
