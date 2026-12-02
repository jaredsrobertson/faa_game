// Player settings, kept in this browser.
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
  announcer: boolean; // big callouts (FIRST WHIFF, DOUBLE DUTCH…) and their voice lines
  quality: Quality;   // render resolution + effects
  speedFx: boolean;   // FOV kick + speed lines
  ink: boolean;       // cel-shading outlines (medium/high graphics)
  retro: Retro;       // old tube TV look: curved glass and frame, scanlines, fringing, banded sky
}

export const DEFAULT_SETTINGS: Settings = {
  sens: 1, invertY: false, fov: 90, master: 0.8, farts: 1, music: 0.5,
  announcer: true, quality: 'high', speedFx: true, ink: true, retro: 'full',
};

const KEY = 'faa.settings';
const QUALITIES: Quality[] = ['low', 'medium', 'high'];

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...DEFAULT_SETTINGS, ...raw };
    s.sens = Math.min(3, Math.max(0.2, Number(s.sens) || 1));
    s.fov = Math.min(110, Math.max(70, Number(s.fov) || 90));
    s.master = Math.min(1, Math.max(0, Number(s.master)));
    s.farts = Math.min(1, Math.max(0, Number(s.farts)));
    s.music = Math.min(1, Math.max(0, Number(s.music)));
    s.invertY = !!s.invertY;
    s.announcer = s.announcer !== false;
    s.speedFx = s.speedFx !== false;
    s.ink = s.ink !== false;
    if (!QUALITIES.includes(s.quality)) s.quality = 'high';
    if (!RETROS.includes(s.retro)) s.retro = 'full';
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
  el.innerHTML = [
    row('Mouse sensitivity', `<input type="range" data-k="sens" min="0.2" max="3" step="0.05" value="${s.sens}"><b data-v="sens"></b>`),
    row('Invert Y', check('invertY')),
    row('Field of view', `<input type="range" data-k="fov" min="70" max="110" step="1" value="${s.fov}"><b data-v="fov"></b>`),
    row('Master volume', `<input type="range" data-k="master" min="0" max="1" step="0.05" value="${s.master}"><b data-v="master"></b>`),
    row('Fart volume', `<input type="range" data-k="farts" min="0" max="1" step="0.05" value="${s.farts}"><b data-v="farts"></b>`),
    row('Music volume', `<input type="range" data-k="music" min="0" max="1" step="0.05" value="${s.music}"><b data-v="music"></b>`),
    row('Announcer', check('announcer')),
    row('Speed effects', check('speedFx')),
    row('Cartoon outlines', check('ink')),
    row('Retro filter', `<select data-k="retro">${RETROS.map((q) => `<option value="${q}"${q === s.retro ? ' selected' : ''}>${q}</option>`).join('')}</select>`),
    row('Graphics', `<select data-k="quality">${QUALITIES.map((q) => `<option value="${q}"${q === s.quality ? ' selected' : ''}>${q}</option>`).join('')}</select>`),
  ].join('');
  const show = () => {
    for (const b of el.querySelectorAll<HTMLElement>('[data-v]')) {
      const k = b.dataset.v as keyof Settings;
      const v = s[k] as number;
      b.textContent = k === 'fov' ? `${v}°` : k === 'sens' ? `${v.toFixed(2)}x` : `${Math.round(v * 100)}%`;
    }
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
  show();
}
