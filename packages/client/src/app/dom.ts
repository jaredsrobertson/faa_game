// Small DOM / storage helpers and the page's elements.

export const $ = (id: string) => document.getElementById(id)!;

export const store = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* unavailable */ } },
};

export const session = {
  get(): { code: string; token: string; t: number } | null {
    try { return JSON.parse(sessionStorage.getItem('faa.session') ?? 'null'); } catch { return null; }
  },
  set(code: string, token: string): void {
    try { sessionStorage.setItem('faa.session', JSON.stringify({ code, token, t: Date.now() })); } catch { /* unavailable */ }
  },
  clear(): void { try { sessionStorage.removeItem('faa.session'); } catch { /* unavailable */ } },
};

export const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
export const fmtTime = (s: number) => { const t = Math.max(0, Math.ceil(s)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

// ---------- elements (all static in index.html) ----------
// menus
export const overlay = $('overlay'), lookBadge = $('lookmode'), seedEl = $('seed');
export const menuStatus = $('menustatus'), centerEl = $('center'), roomEl = $('room');
export const lobbyEl = $('lobby'), resultsEl = $('results');

export const hintEl = $('hint');

// chat
export const chatBox = $('chat'), chatLog = $('chatlog'), chatInput = $('chatinput') as HTMLInputElement;

// HUD
export const hpFill = $('hpfill'), fartFill = $('fartfill'), fartBar = $('fartbar');
export const feedEl = $('feed'), scoreEl = $('score'), deathEl = $('death'), buffsEl = $('buffs');
export const boardEl = $('board'), matchBar = $('matchbar'), bannerEl = $('banner'), spectateEl = $('spectate');
export const ringWarn = $('ringwarn'), dmgDir = $('dmgdir'), lobbyBtn = $('lobbybtn');
export const turdSlot = $('turdslot'), turdCd = $('turdcd'), specSlot = $('specslot'), specIcon = $('specicon') as HTMLImageElement;

export const hitEl = $('hitmark'), popsEl = $('pops');

// ---------- highlight reel (results screen) ----------
export const killcamEl = $('killcam'), reelFade = $('reelfade');

// DOM writes are the slow part of a HUD: remember what each element shows and skip no-ops
const shown = new Map<HTMLElement, string>();

export function put(el: HTMLElement, v: string, html = false): void {
  if (shown.get(el) === v) return;
  shown.set(el, v);
  if (html) el.innerHTML = v; else el.textContent = v;
}

export function width(el: HTMLElement, pct: number): void {
  const v = `${Math.round(pct * 2) / 2}%`;
  if (shown.get(el) === v) return;
  shown.set(el, v);
  el.style.width = v;
}

export const speedEl = $('speedlines'), vignetteEl = $('vignette');
