// Gamepad reading, free of the DOM so it can be tested: turns a pad's raw axes and buttons (the browser's
// "standard" layout, which Xbox / PlayStation / Switch Pro / Steam Deck pads all report) into what the game
// and the menus need this frame.
//
//   left stick  move            A  jump (menus: choose)      RT  fart (hold)     LT  mega fart
//   right stick look            B  (menus: back)             RB  special         X   turd
//   d-pad       quick chat 1-4  Y  camera                    Start  pause / resume     View  scoreboard (hold)
//   (menus: d-pad or left stick moves the highlight)

export interface PadLike {
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly pressed: boolean; readonly value: number }[];
}

export interface PadFrame {
  used: boolean;          // anything held or moved this frame (so we know the player is on the pad)
  moveX: number;          // -1..1, + = right
  moveY: number;          // -1..1, + = forward
  lookX: number;          // -1..1, + = turn right (response curve applied)
  lookY: number;          // -1..1, + = look up
  jump: boolean;          // held
  fart: boolean;          // held
  mega: boolean;          // pressed this frame
  turd: boolean;
  special: boolean;
  camera: boolean;
  pause: boolean;
  board: boolean;         // scoreboard, held (View / Back / Select)
  chat: number;           // quick chat 0..3 pressed this frame, else -1
  navX: number;           // menus: -1 / 0 / 1, one step per press (repeats while held)
  navY: number;           // + = down
  accept: boolean;        // pressed this frame
  back: boolean;
}

export const PAD = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;

const DEADZONE = 0.18;      // sticks rarely rest at exactly 0
const TRIGGER = 0.35;       // how far a trigger is pulled before it counts
const NAV_STICK = 0.55;     // stick deflection that counts as a menu step
const NAV_FIRST = 0.38, NAV_REPEAT = 0.13; // s before a held direction repeats, then between repeats

// radial deadzone, rescaled so movement starts from 0 at its edge (no jump, no dead diagonal)
export function stick(x: number, y: number): [number, number] {
  const m = Math.hypot(x, y);
  if (!(m > DEADZONE)) return [0, 0];
  const k = Math.min(1, (m - DEADZONE) / (1 - DEADZONE)) / m;
  return [x * k, y * k];
}

export class PadReader {
  private was: boolean[] = [];
  private navHeld = 0;       // s the current menu direction has been held
  private navDir = '';

  read(pad: PadLike | null, dt: number): PadFrame {
    const f: PadFrame = {
      used: false, moveX: 0, moveY: 0, lookX: 0, lookY: 0, jump: false, fart: false, mega: false, turd: false, special: false,
      camera: false, pause: false, board: false, chat: -1, navX: 0, navY: 0, accept: false, back: false,
    };
    if (!pad) { this.was = []; this.navDir = ''; return f; }
    const down = (i: number): boolean => { const b = pad.buttons[i]; return !!b && (b.pressed || b.value > (i === PAD.LT || i === PAD.RT ? TRIGGER : 0.5)); };
    const now: boolean[] = [];
    for (let i = 0; i < 16; i++) now[i] = down(i);
    const hit = (i: number): boolean => now[i] && !this.was[i];

    const [mx, my] = stick(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
    const [lx, ly] = stick(pad.axes[2] ?? 0, pad.axes[3] ?? 0);
    f.moveX = mx; f.moveY = -my;
    // look: squared response, fine aim near the centre and a fast turn at the edge
    const lm = Math.hypot(lx, ly);
    f.lookX = lx * lm; f.lookY = -ly * lm;
    f.jump = now[PAD.A]; f.fart = now[PAD.RT];
    f.mega = hit(PAD.LT); f.turd = hit(PAD.X); f.special = hit(PAD.RB); f.camera = hit(PAD.Y); f.pause = hit(PAD.START);
    f.board = now[PAD.BACK];
    f.chat = hit(PAD.UP) ? 0 : hit(PAD.RIGHT) ? 1 : hit(PAD.DOWN) ? 2 : hit(PAD.LEFT) ? 3 : -1;
    f.accept = hit(PAD.A); f.back = hit(PAD.B);

    // menus: d-pad or left stick, one step per press, repeating while held
    const rx = pad.axes[0] ?? 0, ry = pad.axes[1] ?? 0;
    const dx = now[PAD.LEFT] || rx < -NAV_STICK ? -1 : now[PAD.RIGHT] || rx > NAV_STICK ? 1 : 0;
    const dy = now[PAD.UP] || ry < -NAV_STICK ? -1 : now[PAD.DOWN] || ry > NAV_STICK ? 1 : 0;
    const dir = dy ? `y${dy}` : dx ? `x${dx}` : '';
    if (dir !== this.navDir) { this.navDir = dir; this.navHeld = 0; if (dir) { f.navX = dy ? 0 : dx; f.navY = dy; } }
    else if (dir) {
      const before = this.navHeld;
      this.navHeld += dt;
      const reps = (t: number): number => (t < NAV_FIRST ? 0 : 1 + Math.floor((t - NAV_FIRST) / NAV_REPEAT));
      if (reps(this.navHeld) > reps(before)) { f.navX = dy ? 0 : dx; f.navY = dy; }
    }

    f.used = now.some(Boolean) || mx !== 0 || my !== 0 || lx !== 0 || ly !== 0;
    this.was = now;
    return f;
  }
}

// Menus: which control the highlight moves to. Picks the nearest one in the direction pressed, preferring
// those in the same row / column; nothing that way -> stays put.
export interface NavRect { x: number; y: number; w: number; h: number; }
export function pickNext(rects: NavRect[], current: number, dx: number, dy: number): number {
  if (!rects.length) return -1;
  if (current < 0 || current >= rects.length) return 0;
  const c = rects[current], cx = c.x + c.w / 2, cy = c.y + c.h / 2;
  let best = current, bestScore = Infinity;
  for (let i = 0; i < rects.length; i++) {
    if (i === current) continue;
    const r = rects[i], ox = r.x + r.w / 2 - cx, oy = r.y + r.h / 2 - cy;
    const along = ox * dx + oy * dy;         // how far in the pressed direction
    if (along < 4) continue;
    const across = Math.abs(ox * dy) + Math.abs(oy * dx);
    // in the same row / column (their spans overlap)? those always win over anything diagonal
    const inLane = dx ? r.y < c.y + c.h && c.y < r.y + r.h : r.x < c.x + c.w && c.x < r.x + r.w;
    const score = along + across * 3 + (inLane ? 0 : 1e5); // sideways distance counts for more
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}
