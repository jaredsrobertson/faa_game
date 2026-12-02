// Free-play coach: teaches the moves nobody finds on their own, one at a time, by having you do them.
import type { SimEvent } from '../../../shared/src/sim';
import type { GameSource } from '../game';
import { $, store } from './dom';
import { audio } from './stage';

interface Step { text: string; done: (s: GameSource, events: SimEvent[], dt: number) => boolean; }
let airFart = 0;
const STEPS: Step[] = [
  { text: 'Hold <kbd>SPACE</kbd> while running: every hop is faster. Chain 3 hops.', done: (s) => s.players[s.me].phys.hop >= 3.5 },
  {
    text: 'Now hold <kbd>LEFT CLICK</kbd> in mid-air: farting boosts you.',
    done: (s, _e, dt) => {
      const me = s.players[s.me];
      airFart = me.farting && !me.phys.grounded ? airFart + dt : 0;
      return airFart > 0.5;
    },
  },
  { text: 'Wait for a full bar, then <kbd>RIGHT CLICK</kbd>: MEGA FART. It launches enemies, and you.', done: (s, e) => e.some((x) => x.type === 'mega' && x.id === s.me) },
  { text: '<kbd>Q</kbd> drops a turd for someone to slip on.', done: (s, e) => e.some((x) => x.type === 'turd' && x.id === s.me) },
];
const KEY = 'faa.coach';
const el = $('coach');
let step = store.get(KEY) === '1' ? STEPS.length : 0;
let shown = -2, tick = 0, bye = 0;

export function resetCoach(): void { el.classList.add('hidden'); shown = -2; bye = 0; tick = 0; }

// call every frame; active = free play, in control
export function updateCoach(s: GameSource | null, events: SimEvent[], dt: number, active: boolean): void {
  if (bye > 0) { // the closing line fades by itself
    bye -= dt;
    if (bye <= 0) el.classList.add('hidden');
    return;
  }
  const on = active && !!s && step < STEPS.length && s.players[s.me].alive;
  if (!on || !s) { if (shown !== -1) { el.classList.add('hidden'); shown = -1; } return; }
  if (tick > 0) { // a beat on the tick before the next step
    tick -= dt;
    if (tick > 0) return;
  }
  if (shown !== step) {
    shown = step;
    el.innerHTML = `<b>${step + 1}/${STEPS.length}</b> ${STEPS[step].text}`;
    el.classList.remove('hidden', 'ok');
  }
  if (!STEPS[step].done(s, events, dt)) return;
  audio.beep(true);
  el.classList.add('ok');
  step++;
  tick = 0.9;
  if (step >= STEPS.length) {
    store.set(KEY, '1');
    el.innerHTML = 'That\'s the lot. Soften them with gas, then MEGA them over the fence.';
    el.classList.remove('ok');
    tick = 0; bye = 6; shown = -1;
  }
}
