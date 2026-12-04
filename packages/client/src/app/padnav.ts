// Menus with a gamepad: d-pad / left stick moves a highlight between the controls on screen, A chooses,
// B goes back, Start resumes. Sliders and drop-downs change with left / right while highlighted.
import { pickNext } from '../gamepad';
import { input } from './stage';

let cur: HTMLElement | null = null;

const SELECTOR = 'button, input, select, [data-go], [data-act]';
function controls(): HTMLElement[] {
  const root = document.getElementById('overlay');
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(SELECTOR)].filter((e) => {
    if ((e as HTMLButtonElement).disabled || e.offsetParent === null) return false;
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

function highlight(e: HTMLElement | null): void {
  if (cur === e) return;
  cur?.classList.remove('padfocus');
  cur = e;
  if (!e) return;
  e.classList.add('padfocus');
  e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const fire = (e: HTMLElement, type: string) => e.dispatchEvent(new Event(type, { bubbles: true }));

// left / right on a slider or drop-down changes it; true if it did
function adjust(e: HTMLElement, d: number): boolean {
  if (e instanceof HTMLInputElement && e.type === 'range') {
    const step = Number(e.step) || 1, lo = Number(e.min), hi = Number(e.max);
    e.value = String(Math.min(hi, Math.max(lo, Number(e.value) + d * step)));
    fire(e, 'input'); fire(e, 'change');
    return true;
  }
  if (e instanceof HTMLSelectElement) {
    e.selectedIndex = Math.min(e.options.length - 1, Math.max(0, e.selectedIndex + d));
    fire(e, 'input'); fire(e, 'change');
    return true;
  }
  return false;
}

export function padNav(): void {
  const f = input.pad;
  if (!input.padMode || input.active) { if (cur) highlight(null); return; }
  if (!f.navX && !f.navY && !f.accept && !f.back && !f.pause && cur?.isConnected && cur.offsetParent !== null) return;
  const list = controls();
  if (cur && !list.includes(cur)) highlight(null); // the panel changed under us
  if (!cur) { highlight(list.find((e) => e.classList.contains('primary')) ?? list[0] ?? null); if (!f.accept && !f.back && !f.pause) return; }
  if (!cur) return;
  if (f.pause) { list.find((e) => e.id === 'resume' || e.id === 'netresume')?.click(); return; }
  if (f.back) {
    const panel = list.find((e) => e.dataset.go === 'back') ?? list.find((e) => e.id === 'resume' || e.id === 'netresume');
    panel?.click();
    return;
  }
  if (f.accept) {
    if (cur instanceof HTMLInputElement && (cur.type === 'text' || cur.type === 'range')) cur.focus();
    else if (cur instanceof HTMLSelectElement) { cur.selectedIndex = (cur.selectedIndex + 1) % cur.options.length; fire(cur, 'input'); fire(cur, 'change'); }
    else cur.click();
    return;
  }
  if (f.navX && adjust(cur, f.navX)) return;
  if (f.navX || f.navY) {
    const rects = list.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    highlight(list[pickNext(rects, list.indexOf(cur), f.navX, f.navY)] ?? cur);
  }
}
