// Player settings, kept in this browser.
import { ACTIONS, ACTION_NAMES, DEFAULT_BINDS, RESERVED, type Action, type Binds } from './input';
export type Quality = 'low' | 'medium' | 'high';
export type Retro = 'off' | 'light' | 'full';
export const RETROS: Retro[] = ['off', 'light', 'full'];

export interface Settings {
  sens: number;       // mouse sensitivity multiplier
  invertY: boolean;
  fov: number;        // degrees
  master: number;     // 0..1
  farts: number;      // 0..1 fart voice volume
  music: number;      // 0..1 title music volume
  announcer: number;  // 0..1 announcer voice volume (the banners always show)
  quality: Quality;   // render resolution + effects
  speedFx: boolean;   // FOV kick + speed lines
  retro: Retro;       // old tube TV look: curved glass and frame, scanlines, fringing, banded sky
  padSens: number;    // gamepad look sensitivity multiplier
  binds: Binds;       // keyboard bindings
  shake: number;      // 0..1 camera shake strength
  calmFlashes: boolean; // soften hit flashes and blast flashes
  colorblind: boolean;  // team colours orange / blue instead of red / blue
  hudScale: number;   // HUD text size multiplier
}

export const DEFAULT_SETTINGS: Settings = {
  sens: 1, invertY: false, fov: 90, master: 1, farts: 1, music: 0.5,
  announcer: 0.75, quality: 'high', speedFx: true, retro: 'full',
  padSens: 1, binds: { ...DEFAULT_BINDS }, shake: 1, calmFlashes: false, colorblind: false, hudScale: 1,
};

const KEY = 'faa.settings';
const QUALITIES: Quality[] = ['low', 'medium', 'high'];

// saved bindings: only known actions, only usable keys, no key on two actions (else the default)
export function cleanBinds(raw: unknown): Binds {
  const want = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const out = {} as Binds, used = new Set<string>();
  for (const a of ACTIONS) {
    const k = want[a];
    if (typeof k === 'string' && k.length > 0 && k.length < 24 && !RESERVED.has(k) && !used.has(k)) { out[a] = k; used.add(k); }
  }
  for (const a of ACTIONS) {
    if (out[a]) continue;
    out[a] = used.has(DEFAULT_BINDS[a]) ? Object.values(DEFAULT_BINDS).find((k) => !used.has(k))! : DEFAULT_BINDS[a];
    used.add(out[a]);
  }
  return out;
}

// bind `code` to `action`; the action that had that key takes the old one (so nothing is ever left unbound)
export function rebind(binds: Binds, action: Action, code: string): boolean {
  if (RESERVED.has(code)) return false;
  const other = ACTIONS.find((a) => a !== action && binds[a] === code);
  if (other) binds[other] = binds[action];
  binds[action] = code;
  return true;
}

// 'KeyW' -> 'W', 'ArrowUp' -> 'Up', 'ShiftLeft' -> 'L Shift'
export function keyName(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Arrow/.test(code)) return code.slice(5);
  if (/^Numpad/.test(code)) return `Num ${code.slice(6)}`;
  const m = /^(Shift|Control|Alt)(Left|Right)$/.exec(code);
  if (m) return `${m[2][0]} ${m[1] === 'Control' ? 'Ctrl' : m[1]}`;
  return code.replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...DEFAULT_SETTINGS, ...raw };
    const an = raw.announcer as unknown; // used to be an on/off switch
    s.announcer = an === false ? 0 : typeof an === 'number' ? Math.min(1, Math.max(0, an)) : DEFAULT_SETTINGS.announcer;
    s.sens = Math.min(3, Math.max(0.2, Number(s.sens) || 1));
    s.fov = Math.min(110, Math.max(70, Number(s.fov) || 90));
    s.master = Math.min(1, Math.max(0, Number(s.master)));
    s.farts = Math.min(1, Math.max(0, Number(s.farts)));
    s.music = Math.min(1, Math.max(0, Number(s.music)));
    s.invertY = !!s.invertY;
    s.speedFx = s.speedFx !== false;
    if (!QUALITIES.includes(s.quality)) s.quality = 'high';
    if (!RETROS.includes(s.retro)) s.retro = 'full';
    const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    s.padSens = num(s.padSens, 0.2, 3, 1);
    s.shake = num(s.shake, 0, 1, 1);
    s.hudScale = num(s.hudScale, 0.85, 1.5, 1);
    s.calmFlashes = s.calmFlashes === true;
    s.colorblind = s.colorblind === true;
    s.binds = cleanBinds(raw.binds);
    return s;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
}

// Builds the settings panel; calls onChange live as controls move.
export function buildSettingsPanel(el: HTMLElement, s: Settings, onChange: (s: Settings) => void): void {
  const row = (label: string, input: string) => `<label class="srow"><span>${label}</span>${input}</label>`;
  const check = (k: keyof Settings) => `<input type="checkbox" data-k="${k}" ${s[k] ? 'checked' : ''}>`;
  const vol = (k: keyof Settings) => `<input type="range" data-k="${k}" min="0" max="1" step="0.05" value="${s[k]}"><b data-v="${k}"></b>`;
  const show = () => {
    for (const b of el.querySelectorAll<HTMLElement>('[data-v]')) {
      const k = b.dataset.v as keyof Settings;
      const v = s[k] as number;
      b.textContent = k === 'fov' ? `${v}°` : k === 'sens' || k === 'padSens' ? `${v.toFixed(2)}x` : `${Math.round(v * 100)}%`;
    }
  };
  const render = () => {
    el.innerHTML = [
      row('Mouse sensitivity', `<input type="range" data-k="sens" min="0.2" max="3" step="0.05" value="${s.sens}"><b data-v="sens"></b>`),
      row('Controller sensitivity', `<input type="range" data-k="padSens" min="0.2" max="3" step="0.05" value="${s.padSens}"><b data-v="padSens"></b>`),
      row('Invert Y', check('invertY')),
      row('Field of view', `<input type="range" data-k="fov" min="70" max="110" step="1" value="${s.fov}"><b data-v="fov"></b>`),
      row('Master volume', vol('master')),
      row('Fart volume', vol('farts')),
      row('Music volume', vol('music')),
      row('Announcer volume', vol('announcer')),
      row('Speed effects', check('speedFx')),
      row('Retro filter', `<select data-k="retro">${RETROS.map((q) => `<option value="${q}"${q === s.retro ? ' selected' : ''}>${q}</option>`).join('')}</select>`),
      row('Graphics', `<select data-k="quality">${QUALITIES.map((q) => `<option value="${q}"${q === s.quality ? ' selected' : ''}>${q}</option>`).join('')}</select>`),
      row('Screen shake', vol('shake')),
      row('Calm flashes', check('calmFlashes')),
      row('Colorblind team colors', check('colorblind')),
      row('HUD size', `<input type="range" data-k="hudScale" min="0.85" max="1.5" step="0.05" value="${s.hudScale}"><b data-v="hudScale"></b>`),
      `<div class="srow bindrow"><span>Keys</span><div class="binds">${ACTIONS.map((a) => `<button type="button" data-bind="${a}"><small>${ACTION_NAMES[a]}</small>${keyName(s.binds[a])}</button>`).join('')}</div></div>`,
      '<div class="srow"><span></span><button type="button" data-reset>DEFAULT</button></div>',
    ].join('');
    show();
  };
  const apply = (e: Event) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    const k = t.dataset.k as keyof Settings | undefined;
    if (!k) return;
    const rec = s as unknown as Record<string, unknown>;
    if (t instanceof HTMLInputElement && t.type === 'checkbox') rec[k] = t.checked;
    else if (k === 'quality') s.quality = t.value as Quality;
    else if (k === 'retro') s.retro = t.value as Retro;
    else rec[k] = Number(t.value);
    show();
    saveSettings(s);
    onChange(s);
  };
  el.addEventListener('input', apply);
  el.addEventListener('change', apply);
  el.addEventListener('click', (e) => { // DEFAULT: everything back to how it shipped
    const bind = (e.target as HTMLElement).closest<HTMLElement>('[data-bind]');
    if (bind) { // rebinding: the next key pressed becomes this action's key (Escape cancels)
      const action = bind.dataset.bind as Action;
      bind.classList.add('listening');
      bind.lastChild!.textContent = 'press a key';
      const onKey = (k: KeyboardEvent) => {
        k.preventDefault(); k.stopImmediatePropagation();
        window.removeEventListener('keydown', onKey, true);
        if (k.code !== 'Escape' && rebind(s.binds, action, k.code)) { saveSettings(s); onChange(s); }
        render();
      };
      window.addEventListener('keydown', onKey, true);
      return;
    }
    if (!(e.target as HTMLElement).closest('[data-reset]')) return;
    Object.assign(s, DEFAULT_SETTINGS, { binds: { ...DEFAULT_BINDS } });
    render();
    saveSettings(s);
    onChange(s);
  });
  render();
}
