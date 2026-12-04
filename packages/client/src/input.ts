import { TUNING } from '../../shared/src/tuning';
import type { PlayerInput } from '../../shared/src/physics';
import { PadReader, type PadFrame, type PadLike } from './gamepad';

// keyboard actions the player can rebind (KeyboardEvent.code values)
export const ACTIONS = ['forward', 'back', 'left', 'right', 'jump', 'turd', 'special', 'camera'] as const;
export type Action = typeof ACTIONS[number];
export type Binds = Record<Action, string>;
export const DEFAULT_BINDS: Binds = { forward: 'KeyW', back: 'KeyS', left: 'KeyA', right: 'KeyD', jump: 'Space', turd: 'KeyQ', special: 'KeyE', camera: 'KeyV' };
export const ACTION_NAMES: Record<Action, string> = { forward: 'Forward', back: 'Back', left: 'Left', right: 'Right', jump: 'Jump', turd: 'Drop turd', special: 'Special', camera: 'Camera' };
// keys the game or the browser needs for something else
export const RESERVED = new Set(['Escape', 'Enter', 'Tab', 'F3', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'MetaLeft', 'MetaRight']);

const PAD_YAW = 3.6, PAD_PITCH = 2.3; // rad/s at full stick, x pad sensitivity

const C = TUNING.camera;
const MAX_TURN_RATE = 5.2; // rad/s at screen edge (fallback look)
const DEADZONE = 0.06;     // center deadzone, fraction of half-width

// Look modes:
// - locked: pointer lock granted -> raw mouse deltas, true FPS feel
// - fallback: lock unavailable (sandboxed iframe) -> cursor-steer
// - pad: a gamepad is in use -> right stick looks; no pointer lock needed (and none asked for)
export class Input {
  keys = new Set<string>();
  yaw = 0;
  pitch = -0.15;
  camMode: 'third' | 'first' = 'third';
  locked = false;
  playing = false;
  fallback = false;
  sens = 1;          // settings multiplier
  invertY = false;
  padSens = 1;       // settings multiplier for the right stick
  binds: Binds = { ...DEFAULT_BINDS };
  padMode = false;   // the last input came from a gamepad
  pad: PadFrame;     // this frame's gamepad state (menus read it too)
  private padReader = new PadReader();
  private everLocked = false;
  private cursorX = 0;
  private cursorY = 0;
  private fartHeld = false;
  private megaLatch = false;
  private turdLatch = false;
  private specialLatch = false;
  onStateChange: () => void = () => {};
  onQuickChat: (n: number) => void = () => {};

  constructor(private el: HTMLElement) {
    this.pad = this.padReader.read(null, 0);
    const hands = () => { if (this.padMode) { this.padMode = false; this.onStateChange(); } }; // back on mouse / keys
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement;
    window.addEventListener('keydown', (e) => {
      if (typing(e)) return;
      hands();
      if (e.code === 'Space' || e.code === 'Tab' || e.code.startsWith('Arrow')) e.preventDefault();
      if (e.code === this.binds.camera && !e.repeat) this.camMode = this.camMode === 'third' ? 'first' : 'third';
      if (e.code === this.binds.turd && !e.repeat && this.active) this.turdLatch = true;
      if (e.code === this.binds.special && !e.repeat && this.active) this.specialLatch = true;
      if (/^Digit[1-4]$/.test(e.code) && !e.repeat && this.active) this.onQuickChat(Number(e.code[5]) - 1);
      if (e.code === 'Escape' && this.playing && !this.locked) this.pause();
      if (e.code === this.binds.jump) e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => { if (!typing(e)) this.keys.delete(e.code); });
    window.addEventListener('blur', () => { this.keys.clear(); this.fartHeld = false; });

    el.addEventListener('click', () => { if (!this.playing) this.start(); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousedown', (e) => {
      hands();
      // anything but menus / chat counts (cursor-steer mode can click over HUD elements)
      if (!this.active || (e.target as Element | null)?.closest?.('#overlay, #chat, #lobbybtn')) return;
      if (e.button === 0) this.fartHeld = true;
      if (e.button === 2) this.megaLatch = true;
    });
    window.addEventListener('mouseup', (e) => { if (e.button === 0) this.fartHeld = false; });

    document.addEventListener('pointerlockchange', () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === this.el;
      if (this.locked) { this.fallback = false; this.everLocked = true; }
      if (was && !this.locked) this.pause(); // ESC released the mouse
      this.onStateChange();
    });
    document.addEventListener('pointerlockerror', () => {
      this.fallback = true;
      this.onStateChange();
    });

    window.addEventListener('mousemove', (e) => {
      if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) hands();
      if (this.locked) {
        this.yaw -= e.movementX * C.sensitivity * this.sens;
        this.pitch -= e.movementY * C.sensitivity * this.sens * (this.invertY ? -1 : 1);
        this.clampPitch();
      } else {
        const r = this.el.getBoundingClientRect();
        this.cursorX = ((e.clientX - r.left) / r.width) * 2 - 1;
        this.cursorY = ((e.clientY - r.top) / r.height) * 2 - 1;
      }
    });
  }

  // must be called from a user gesture (click)
  start(): void {
    this.playing = true;
    this.fartHeld = false;
    if (!this.locked && !this.padMode) { // (a pad press is not a gesture the browser grants pointer lock for, and the pad doesn't need it)
      const fail = () => {
        // lock worked before -> browser cooldown after ESC; ask for another click instead of degrading
        if (this.everLocked) this.pause();
        else this.fallback = true;
        this.onStateChange();
      };
      try {
        const p = (this.el.requestPointerLock as (() => Promise<void> | void) | undefined)?.call(this.el);
        (p as Promise<void> | undefined)?.catch?.(fail);
      } catch {
        fail();
      }
      // some frames ignore the request silently
      setTimeout(() => {
        if (this.playing && !this.locked && !this.fallback) { this.fallback = true; this.onStateChange(); }
      }, 500);
    }
    this.onStateChange();
  }

  pause(): void {
    this.playing = false;
    this.fartHeld = false;
    this.keys.clear();
    if (this.locked) document.exitPointerLock?.();
    this.onStateChange();
  }

  private clampPitch(): void {
    if (this.pitch > C.pitchMax) this.pitch = C.pitchMax;
    if (this.pitch < -C.pitchMax) this.pitch = -C.pitchMax;
  }

  update(dt: number): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    let raw: PadLike | null = null;
    for (const g of pads) if (g && g.connected) { raw = g; break; }
    this.readPad(raw, dt);
    if (!this.active) return;
    // arrow keys look around, unless the player has bound them to something
    const arrow = (c: string) => (this.keys.has(c) && !ACTIONS.some((a) => this.binds[a] === c) ? 1 : 0);
    const turn = arrow('ArrowLeft') - arrow('ArrowRight');
    if (turn) this.yaw += turn * 3 * dt;
    const look = arrow('ArrowUp') - arrow('ArrowDown');
    if (look) { this.pitch += look * 2 * dt; this.clampPitch(); }

    if (this.locked || !this.fallback || this.padMode) return;
    const x = this.cursorX;
    const ax = Math.abs(x);
    if (ax > DEADZONE) {
      const t = (ax - DEADZONE) / (1 - DEADZONE);
      this.yaw -= Math.sign(x) * t * t * MAX_TURN_RATE * dt;
    }
    const target = -this.cursorY * C.pitchMax * 0.7;
    this.pitch += (target - this.pitch) * Math.min(1, dt * 10);
    this.clampPitch();
  }

  // (public so tests can feed it a pad)
  readPad(raw: PadLike | null, dt: number): void {
    const f = this.pad = this.padReader.read(raw, dt);
    if (f.used && !this.padMode) { this.padMode = true; this.onStateChange(); }
    if (!this.padMode || !this.active) return;
    this.yaw -= f.lookX * PAD_YAW * this.padSens * dt;
    this.pitch += f.lookY * PAD_PITCH * this.padSens * dt * (this.invertY ? -1 : 1);
    this.clampPitch();
    if (f.mega) this.megaLatch = true;
    if (f.turd) this.turdLatch = true;
    if (f.special) this.specialLatch = true;
    if (f.camera) this.camMode = this.camMode === 'third' ? 'first' : 'third';
    if (f.chat >= 0) this.onQuickChat(f.chat);
    if (f.pause) { f.pause = false; this.pause(); } // (consumed: the menus must not see the same press and resume)
  }

  // scoreboard: held
  get boardHeld(): boolean { return this.keys.has('Tab') || (this.padMode && this.pad.board); }

  get active(): boolean {
    return this.playing && (this.locked || this.fallback || this.padMode);
  }

  sample(): PlayerInput {
    const b = this.binds, pad = this.padMode ? this.pad : null;
    const axis = (v: number) => Math.max(-1, Math.min(1, v));
    const f = axis((this.keys.has(b.forward) ? 1 : 0) + (this.keys.has(b.back) ? -1 : 0) + (pad ? pad.moveY : 0));
    const s = axis((this.keys.has(b.right) ? 1 : 0) + (this.keys.has(b.left) ? -1 : 0) + (pad ? pad.moveX : 0));
    const mega = this.megaLatch, turd = this.turdLatch, special = this.specialLatch;
    this.megaLatch = false;
    this.turdLatch = false;
    this.specialLatch = false;
    return { forward: f, strafe: s, yaw: this.yaw, jump: this.keys.has(b.jump) || !!pad?.jump, fart: this.fartHeld || !!pad?.fart, mega, turd, special, pitch: this.pitch };
  }
}
