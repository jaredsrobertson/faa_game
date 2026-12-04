import { TUNING } from '../../shared/src/tuning';
import type { PlayerInput } from '../../shared/src/physics';

const C = TUNING.camera;
const MAX_TURN_RATE = 5.2; // rad/s at screen edge (fallback look)
const DEADZONE = 0.06;     // center deadzone, fraction of half-width

// Look modes:
// - locked: pointer lock granted -> raw mouse deltas, true FPS feel
// - fallback: lock unavailable (sandboxed iframe) -> cursor-steer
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
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement;
    window.addEventListener('keydown', (e) => {
      if (typing(e)) return;
      if (e.code === 'Space' || e.code === 'Tab' || e.code.startsWith('Arrow')) e.preventDefault();
      if (e.code === 'KeyV' && !e.repeat) this.camMode = this.camMode === 'third' ? 'first' : 'third';
      if (e.code === 'KeyQ' && !e.repeat && this.active) this.turdLatch = true;
      if (e.code === 'KeyE' && !e.repeat && this.active) this.specialLatch = true;
      if (/^Digit[1-4]$/.test(e.code) && !e.repeat && this.active) this.onQuickChat(Number(e.code[5]) - 1);
      if (e.code === 'Escape' && this.playing && !this.locked) this.pause();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => { if (!typing(e)) this.keys.delete(e.code); });
    window.addEventListener('blur', () => { this.keys.clear(); this.fartHeld = false; });

    el.addEventListener('click', () => { if (!this.playing) this.start(); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('mousedown', (e) => {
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
    if (!this.locked) {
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
    if (!this.active) return;
    const turn = (this.keys.has('ArrowLeft') ? 1 : 0) - (this.keys.has('ArrowRight') ? 1 : 0);
    if (turn) this.yaw += turn * 3 * dt;
    const look = (this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('ArrowDown') ? 1 : 0);
    if (look) { this.pitch += look * 2 * dt; this.clampPitch(); }

    if (this.locked || !this.fallback) return;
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

  get active(): boolean {
    return this.playing && (this.locked || this.fallback);
  }

  sample(): PlayerInput {
    const f = (this.keys.has('KeyW') ? 1 : 0) + (this.keys.has('KeyS') ? -1 : 0);
    const s = (this.keys.has('KeyD') ? 1 : 0) + (this.keys.has('KeyA') ? -1 : 0);
    const mega = this.megaLatch, turd = this.turdLatch, special = this.specialLatch;
    this.megaLatch = false;
    this.turdLatch = false;
    this.specialLatch = false;
    return { forward: f, strafe: s, yaw: this.yaw, jump: this.keys.has('Space'), fart: this.fartHeld, mega, turd, special, pitch: this.pitch };
  }
}
