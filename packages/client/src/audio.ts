// Sound effects are synthesized with Web Audio; the announcer's lines are recorded clips (vo/*.mp3).
// Positional sounds take a Pos {vol, pan}: distance attenuation + stereo side, computed by the caller.
export interface Pos { vol: number; pan: number; }
const CENTER: Pos = { vol: 1, pan: 0 };

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private voices = new Map<number, { gain: GainNode; pan: StereoPannerNode; vol: number; p: number; stop: () => void }>();
  private lastHit = 0;
  private lastTick = 0;
  private masterVol = 1;
  private voVol = 0.75;
  fartVol = 1;
  // recorded clips: fetched as bytes early, decoded once the audio context exists
  private clipNames: string[] = [];
  private raw = new Map<string, Promise<ArrayBuffer | null>>();
  private clips = new Map<string, AudioBuffer>();
  private clipQueue: { name: string; at: number; late: number }[] = [];
  private clipBusy = false;

  setVolumes(master: number, farts: number, announcer: number): void {
    this.masterVol = master;
    this.fartVol = farts;
    this.voVol = announcer;
    if (this.master) this.master.gain.value = 0.6 * master;
  }

  // call from a user gesture (click)
  ensure(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    try {
      this.ctx = new AudioContext();
      // created outside what the browser counts as a gesture: it starts suspended; the next gesture resumes it
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6 * this.masterVol;
      // levels everything out: loud moments (10 farters + a mega) are held down to where the voice lines sit
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 10;
      comp.ratio.value = 8;
      comp.attack.value = 0.003;
      comp.release.value = 0.2;
      this.master.connect(comp).connect(this.ctx.destination);
      const buf = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;
      this.decodeClips();
    } catch {
      this.ctx = null;
    }
  }

  // the clips there will be; `now` ones are fetched right away (needed on the very first click)
  preload(names: string[], now: string[] = []): void {
    this.clipNames = names;
    for (const n of now) this.fetchClip(n);
    if (this.ctx) this.decodeClips();
  }
  hasClip(name: string): boolean { return this.clips.has(name); }
  private fetchClip(name: string): Promise<ArrayBuffer | null> {
    let p = this.raw.get(name);
    if (!p) {
      p = fetch(`vo/${name}.mp3`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
      this.raw.set(name, p);
    }
    return p;
  }
  private decodeClips(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    for (const name of this.clipNames) {
      if (this.clips.has(name)) continue;
      this.fetchClip(name).then((ab) => (ab ? ctx.decodeAudioData(ab.slice(0)) : null)).then((b) => {
        if (!b || this.clips.has(name)) return;
        this.clips.set(name, b);
        if (!this.clipBusy) this.nextClip(); // it may have been asked for while still loading
      }).catch(() => { /* missing or undecodable: that line stays silent */ });
    }
  }

  // forget lines still waiting their turn (the match just ended: nothing before the result is worth saying now)
  clearClips(): void { this.clipQueue.length = 0; }

  // play a recorded line; lines never talk over each other: they queue, and stale ones are dropped
  clip(name: string, maxLate = 2.5): void {
    if (!this.ctx) return;
    this.clipQueue.push({ name, at: performance.now(), late: maxLate * 1000 });
    if (this.clipQueue.length > 4) this.clipQueue.shift();
    if (!this.clipBusy) this.nextClip();
  }
  private nextClip(): void {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master) return;
    const now = performance.now();
    while (this.clipQueue.length) {
      const q = this.clipQueue[0];
      if (now - q.at > q.late) { this.clipQueue.shift(); continue; } // too late to matter
      const buf = this.clips.get(q.name);
      if (!buf) { // still loading: comes back here when it's decoded (unless it isn't coming)
        if (this.raw.has(q.name) && this.clipNames.includes(q.name)) return;
        this.clipQueue.shift(); continue;
      }
      this.clipQueue.shift();
      const s = ctx.createBufferSource(), g = ctx.createGain();
      s.buffer = buf;
      if (this.voVol <= 0) continue; // announcer muted
      g.gain.value = 2 * this.voVol; // the files are all levelled to -16 LUFS
      s.connect(g).connect(master);
      this.clipBusy = true;
      s.onended = () => { this.clipBusy = false; this.nextClip(); };
      s.start();
      return;
    }
  }

  // a player's launch voice ('wee' / 'aaa'): the one recording, pitched per player so you learn who's screaming
  private screams = new Map<number, AudioBufferSourceNode>();
  scream(kind: 'wee' | 'aaa', id: number, pos: Pos): void {
    const ctx = this.ctx, buf = this.clips.get(kind);
    if (!ctx || !buf) return;
    this.hush(id);
    const g = this.out(pos, 1.2);
    if (!g) return;
    const s = ctx.createBufferSource();
    s.buffer = buf;
    const h = Math.sin((id + 1) * 12.9898) * 43758.5453; // stable per player
    s.playbackRate.value = (0.72 + (h - Math.floor(h)) * 0.62) * (0.97 + Math.random() * 0.06);
    s.connect(g);
    s.onended = () => { if (this.screams.get(id) === s) this.screams.delete(id); };
    this.screams.set(id, s);
    s.start();
  }
  hush(id: number): void {
    const s = this.screams.get(id);
    if (s) { try { s.stop(); } catch { /* already over */ } this.screams.delete(id); }
  }

  // output chain for one positional sound: gain -> panner -> master
  private out(pos: Pos, gain: number): GainNode | null {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master || pos.vol <= 0.02) return null;
    const g = ctx.createGain();
    g.gain.value = gain * pos.vol;
    if (pos.pan !== 0) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pos.pan));
      g.connect(p).connect(master);
    } else g.connect(master);
    return g;
  }

  // sustained per-player fart voice; base pitch seeded by id so players sound distinct.
  // Only touches the audio graph when something actually changed.
  setFarting(id: number, on: boolean, pos: Pos = CENTER): void {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master) return;
    const existing = this.voices.get(id);
    const vol = pos.vol * this.fartVol;
    if (on && existing) {
      if (Math.abs(existing.vol - vol) > 0.03) { existing.gain.gain.setTargetAtTime(0.21 * vol, ctx.currentTime, 0.05); existing.vol = vol; }
      if (Math.abs(existing.p - pos.pan) > 0.05) { existing.pan.pan.setTargetAtTime(pos.pan, ctx.currentTime, 0.05); existing.p = pos.pan; }
      return;
    }
    if (on && !existing) {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.gain.linearRampToValueAtTime(0.21 * vol, ctx.currentTime + 0.05);
      const pan = ctx.createStereoPanner();
      pan.pan.value = pos.pan;
      gain.connect(pan).connect(master);

      const base = 68 + ((id * 37) % 50);
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = base;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 9 + (id % 5);
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = base * 0.25;
      lfo.connect(lfoGain).connect(osc.frequency);

      const noise = this.noise();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 420;
      bp.Q.value = 1.2;
      const noiseGain = ctx.createGain();
      noiseGain.gain.value = 0.5;
      noise.connect(bp).connect(noiseGain).connect(gain);
      osc.connect(gain);
      osc.start(); lfo.start(); noise.start();

      this.voices.set(id, {
        gain, pan, vol, p: pos.pan,
        stop: () => { try { osc.stop(); lfo.stop(); noise.stop(); } catch { /* already stopped */ } },
      });
    } else if (!on && existing) {
      const t = ctx.currentTime;
      existing.gain.gain.cancelScheduledValues(t);
      existing.gain.gain.setValueAtTime(existing.gain.gain.value, t);
      existing.gain.gain.linearRampToValueAtTime(0, t + 0.08);
      const v = existing;
      setTimeout(() => { v.stop(); v.gain.disconnect(); v.pan.disconnect(); }, 120);
      this.voices.delete(id);
    }
  }

  stopAll(): void {
    for (const id of [...this.voices.keys()]) this.setFarting(id, false);
    for (const id of [...this.screams.keys()]) this.hush(id);
  }

  pickup(): void { this.blip('triangle', 660, 1320, 0.12, 0.12); }
  beep(high: boolean): void { this.blip('square', high ? 880 : 440, high ? 880 : 440, high ? 0.35 : 0.12, 0.08); }
  chat(): void { this.blip('sine', 1200, 900, 0.06, 0.05); }
  death(): void { this.blip('sine', 420, 60, 0.18, 0.25); }
  jump(): void { this.blip('sine', 170, 330, 0.09, 0.07); }

  // you got hit
  hit(): void {
    const now = performance.now();
    if (now - this.lastHit < 90) return;
    this.lastHit = now;
    this.blip('square', 300, 160, 0.06, 0.08);
  }

  // your gas landed on someone: crisp tick, pitch rises with damage
  tick(strength = 0.5): void {
    const now = performance.now();
    if (now - this.lastTick < 60) return;
    this.lastTick = now;
    const f = 1400 + strength * 900;
    this.blip('triangle', f, f * 0.8, 0.035, 0.09);
  }

  // you got the kill: two-note ding
  kill(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.blip('triangle', 988, 988, 0.08, 0.16);
    setTimeout(() => this.blip('triangle', 1480, 1480, 0.16, 0.16), 80);
  }

  // special thrown: quick whoosh up
  toss(pos: Pos): void {
    this.noiseBurst(pos, 0.3, 'bandpass', 500, 2600, 0.18);
  }

  // gas ignites: thump + roar
  boom(pos: Pos, size: number): void {
    const ctx = this.ctx;
    const g = this.out(pos, Math.min(0.8, 0.35 + size * 0.004));
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.5);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    osc.connect(g);
    osc.start(t); osc.stop(t + 0.65);
    this.noiseBurst(pos, 0.6, 'lowpass', 3200, 140, 0.7);
  }

  // a curse lands on someone: descending wobble
  curse(pos: Pos): void {
    const ctx = this.ctx;
    const g = this.out(pos, 0.3);
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(700, t);
    osc.frequency.exponentialRampToValueAtTime(140, t + 0.4);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 22;
    const lg = ctx.createGain();
    lg.gain.value = 90;
    lfo.connect(lg).connect(osc.frequency);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    osc.connect(g);
    osc.start(t); lfo.start(t); osc.stop(t + 0.5); lfo.stop(t + 0.5);
  }

  // jump pad: springy boing
  pad(pos: Pos): void {
    const ctx = this.ctx;
    const g = this.out(pos, 0.3);
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(620, t + 0.25);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 28;
    const lg = ctx.createGain();
    lg.gain.value = 40;
    lfo.connect(lg).connect(osc.frequency);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    osc.connect(g);
    osc.start(t); lfo.start(t); osc.stop(t + 0.38); lfo.stop(t + 0.38);
  }

  // body-check: meaty thud
  check(pos: Pos, strength: number): void {
    const ctx = this.ctx;
    const g = this.out(pos, Math.min(0.7, 0.25 + strength * 0.03));
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(40, t + 0.16);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(g);
    osc.start(t); osc.stop(t + 0.22);
    this.noiseBurst(pos, 0.25, 'lowpass', 600, 200, 0.08);
  }

  // turd drop: wet low plop
  plop(pos: Pos): void {
    const ctx = this.ctx;
    const g = this.out(pos, 0.4);
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(240, t);
    osc.frequency.exponentialRampToValueAtTime(55, t + 0.18);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(g);
    osc.start(t); osc.stop(t + 0.25);
  }

  // slipping on a turd: squelchy sweep (slides rise, falls drop)
  squish(pos: Pos, fall = false): void {
    const ctx = this.ctx;
    const g = this.out(pos, 0.5);
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const noise = this.noise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 6;
    bp.frequency.setValueAtTime(fall ? 1600 : 300, t);
    bp.frequency.exponentialRampToValueAtTime(fall ? 180 : 1800, t + 0.35);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 * pos.vol, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    noise.connect(bp).connect(g);
    noise.start(t); noise.stop(t + 0.45);
  }

  // mega: sub drop + crack + rumble tail
  // whoopee cushion: a long, loud, wobbling raspberry
  whoopee(pos: Pos): void {
    const ctx = this.ctx;
    const g = this.out(pos, 0.75);
    if (!ctx || !g) return;
    const t = ctx.currentTime, d = 0.9;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(150, t);
    o.frequency.linearRampToValueAtTime(95, t + d * 0.6);
    o.frequency.linearRampToValueAtTime(70, t + d);
    const lfo = ctx.createOscillator(); // the flutter
    lfo.frequency.setValueAtTime(34, t); lfo.frequency.linearRampToValueAtTime(18, t + d);
    const lg = ctx.createGain(); lg.gain.value = 0.5;
    const am = ctx.createGain(); am.gain.value = 0.5;
    lfo.connect(lg).connect(am.gain);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900; f.Q.value = 4;
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.setValueAtTime(g.gain.value, t + d * 0.75);
    g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(am).connect(f).connect(g);
    o.start(t); lfo.start(t); o.stop(t + d + 0.05); lfo.stop(t + d + 0.05);
    this.noiseBurst(pos, 0.25, 'bandpass', 700, 300, 0.6);
  }

  mega(pos: Pos): void {
    const ctx = this.ctx;
    const g = this.out(pos, 0.6);
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(90, t);
    sub.frequency.exponentialRampToValueAtTime(24, t + 1.1);
    const saw = ctx.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.setValueAtTime(130, t);
    saw.frequency.exponentialRampToValueAtTime(30, t + 0.85);
    const sg = ctx.createGain();
    sg.gain.value = 0.6;
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    sub.connect(g); saw.connect(sg).connect(g);
    sub.start(t); saw.start(t); sub.stop(t + 1.25); saw.stop(t + 1.25);
    this.noiseBurst(pos, 0.55, 'lowpass', 2400, 90, 0.9);
    this.noiseBurst(pos, 0.3, 'highpass', 3000, 1200, 0.07); // crack
  }

  private noiseBurst(pos: Pos, vol: number, type: BiquadFilterType, f0: number, f1: number, dur: number): void {
    const ctx = this.ctx;
    const g = this.out(pos, vol);
    if (!ctx || !g) return;
    const t = ctx.currentTime;
    const n = this.noise();
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f).connect(g);
    n.start(t); n.stop(t + dur + 0.05);
  }

  private blip(type: OscillatorType, f0: number, f1: number, dur: number, vol: number): void {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur + 0.02);
    osc.connect(g).connect(master);
    osc.start(t); osc.stop(t + dur + 0.05);
  }

  // one shared second of noise, looped
  private noise(): AudioBufferSourceNode {
    const src = this.ctx!.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    return src;
  }
}
