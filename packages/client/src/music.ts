// Title-screen music: one looping track (music.mp3, served next to the page), faded in and out.
export class Music {
  private el: HTMLAudioElement | null = null;
  private vol = 0.5;      // target volume while playing
  private want = false;
  private timer = 0;

  constructor() {
    // a play() from before the first click is refused by the browser (an invite link skips the PLAY gate): try again on one
    window.addEventListener('pointerdown', () => {
      if (this.el && this.want && this.el.paused && this.vol > 0 && !document.hidden) this.el.play().catch(() => {});
    });
    // don't keep playing in a background tab
    document.addEventListener('visibilitychange', () => {
      if (!this.el || !this.want) return;
      if (document.hidden) this.el.pause(); else if (this.vol > 0) this.el.play().catch(() => {});
    });
  }

  setVolume(v: number): void {
    this.vol = Math.min(1, Math.max(0, v));
    if (this.el && this.want && !this.timer) this.el.volume = this.vol;
    if (this.want) this.play(true); // (turned up from 0)
  }

  // call from a user gesture the first time: browsers block audio before one
  play(on: boolean): void {
    if (on === this.want && (this.el || !on)) return;
    this.want = on;
    if (on && !this.el) {
      this.el = new Audio('music.mp3');
      this.el.loop = true;
      this.el.volume = 0;
    }
    const el = this.el;
    if (!el) return;
    if (on && this.vol > 0) el.play().catch(() => { /* no file (old server) or blocked: stay silent */ });
    clearInterval(this.timer);
    this.timer = window.setInterval(() => { // ~0.6 s fade
      const to = this.want ? this.vol : 0, d = to - el.volume;
      if (Math.abs(d) < 0.04) {
        el.volume = to;
        if (!this.want || to === 0) el.pause();
        clearInterval(this.timer); this.timer = 0;
      } else el.volume = Math.min(1, Math.max(0, el.volume + Math.sign(d) * 0.04));
    }, 40);
  }
}
