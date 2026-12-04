// Dynamic resolution: drop the render scale when frames run long, bring it back when the machine keeps up.
//
// "Keeps up" can't be a fixed frame time: with vsync a 60 Hz screen never shows a frame under 16.7 ms, however
// much headroom there is. So the display's own frame time is learned (the best steady average seen) and
// holding close to it is the sign to try one step up. If that step then proves too much it is taken back,
// and the next try waits longer each time, so a machine that can't hold full resolution isn't made to
// stutter every few seconds finding that out again.
export interface ResState {
  scale: number;    // render scale, MIN..1
  avg: number;      // smoothed frame time, ms
  period: number;   // the display's frame time as far as we know, ms
  t: number;        // s since the last decision
  sinceUp: number;  // s since the last step up
  wait: number;     // s to wait before the next step up
  backoff: number;  // s the wait grows to after a failed step up
  trying: boolean;  // a step up is on trial
}

const MIN = 0.6, STEP = 0.1;
const CHECK = 2;        // s between decisions
const SLOW = 24;        // ms: frames this long (under ~41 fps) cost a step
const NEAR = 1.12;      // within this of the display's frame time counts as keeping up
const BACKOFF0 = 10, BACKOFF_MAX = 160;

export const createRes = (): ResState => ({ scale: 1, avg: 16, period: 16.7, t: 0, sinceUp: 1e9, wait: 0, backoff: BACKOFF0, trying: false });

// feed every frame; true when the scale changed
export function stepRes(s: ResState, dt: number): boolean {
  if (!(dt > 0) || dt > 1) return false; // tab was hidden / debugger: not a frame time
  dt = Math.min(dt, 0.1);                // (a very slow frame is still a frame: one sample, not the whole average)
  s.avg += (dt * 1000 - s.avg) * 0.05;
  s.t += dt; s.sinceUp += dt; s.wait -= dt;
  if (s.t < CHECK) return false;
  s.t = 0;
  // the best steady average is the display's frame time (it drifts up slowly, in case the display changed)
  s.period = Math.max(4, Math.min(s.avg, s.period * 1.01));
  if (s.avg > SLOW && s.scale > MIN) {
    if (s.trying) { s.trying = false; s.wait = s.backoff; s.backoff = Math.min(BACKOFF_MAX, s.backoff * 2); } // that step up was too much
    s.scale = Math.max(MIN, s.scale - STEP);
    return true;
  }
  if (s.trying && s.sinceUp > BACKOFF0) { s.trying = false; s.backoff = BACKOFF0; } // the last step up held
  if (s.scale < 1 && s.wait <= 0 && s.avg < Math.max(13, s.period * NEAR)) {
    s.scale = Math.min(1, s.scale + STEP);
    s.sinceUp = 0;
    s.trying = true;
    return true;
  }
  return false;
}
