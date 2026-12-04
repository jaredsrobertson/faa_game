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
// New styles go on the END of these lists: saved faces store the index. A retired style leaves an empty
// name behind (so the others keep their numbers); a face still using one falls back to the default.
export const EYE_STYLES = ['dots', 'googly', '', 'stoned', 'star', 'lashes', 'sleepy', 'shiny', 'squint', 'angry', 'sad',
  'teary', 'tired', 'cat', 'pinprick', 'sparkle', 'glare', 'hollow'];
export const MOUTH_STYLES = ['smile', 'wavy', 'spiky', 'open', 'frown', 'pout', 'unimpressed', 'smirk', 'kitty', 'kiss', 'dot',
  'grin', 'gritted', 'toothy', 'fangs', 'tongue', 'sawtooth', '', 'drool'];
const live = (names: string[]) => names.map((n, i) => (n ? i : -1)).filter((i) => i >= 0);
export const EYE_CHOICES = live(EYE_STYLES), MOUTH_CHOICES = live(MOUTH_STYLES); // the styles on offer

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
    const raw = r[k];
    const v = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN; // (never coerce objects: that can throw)
    return Number.isFinite(v) ? clamp(v, lo, hi) : DEFAULT_FACE[k];
  };
  const int = (k: keyof Face, max: number) => Math.round(num(k, 0, max));
  return {
    color: int('color', BODY_COLORS.length - 1),
    eyes: EYE_STYLES[int('eyes', EYE_STYLES.length - 1)] ? int('eyes', EYE_STYLES.length - 1) : DEFAULT_FACE.eyes,
    eyeSpacing: num('eyeSpacing', 0, 1),
    eyeHeight: num('eyeHeight', 0, 1),
    eyeSize: num('eyeSize', SIZE_MIN, SIZE_MAX),
    mouth: MOUTH_STYLES[int('mouth', MOUTH_STYLES.length - 1)] ? int('mouth', MOUTH_STYLES.length - 1) : DEFAULT_FACE.mouth,
    mouthHeight: num('mouthHeight', 0, 1),
    mouthSize: num('mouthSize', SIZE_MIN, SIZE_MAX),
    butt: num('butt', BUTT_MIN, BUTT_MAX),
  };
}

// the whole range of every setting: no two should look alike
export function randomFace(rng: () => number): Face {
  return {
    color: Math.floor(rng() * BODY_COLORS.length),
    eyes: EYE_CHOICES[Math.floor(rng() * EYE_CHOICES.length)],
    eyeSpacing: rng(),
    eyeHeight: rng(),
    mouth: MOUTH_CHOICES[Math.floor(rng() * MOUTH_CHOICES.length)],
    mouthHeight: rng(),
    butt: BUTT_MIN + rng() * (BUTT_MAX - BUTT_MIN),
    eyeSize: SIZE_MIN + rng() * (SIZE_MAX - SIZE_MIN),
    mouthSize: SIZE_MIN + rng() * (SIZE_MAX - SIZE_MIN),
  };
}

export const faceColor = (f: Face): number => BODY_COLORS[f.color] ?? BODY_COLORS[0];
// What each body color looks like on a character in a match (lit side, measured from the game: cel shading takes
// a step of saturation off and the arena light is not white). Swatches and thumbnails use these, so what you
// pick is what you get. Re-measure if BODY_COLORS, the character shader or the arena lights change.
export const BODY_SHOWN = [0xff7f56, 0xfa534f, 0xff79a8, 0xbf6bd1, 0x5c7bda, 0x5daea4, 0xffbb68];
export const shownColor = (f: Face): number => BODY_SHOWN[f.color] ?? BODY_SHOWN[0];
