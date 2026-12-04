// F3: a small readout for tracking down "it feels slow" reports: frame rate, frame times, render scale,
// GPU objects alive, and online the ping and bytes coming down. Costs nothing while hidden.
import type { GameSource } from '../game';
import { renderer, renderScale } from './stage';

let el: HTMLDivElement | null = null;
let on = false;
let t = 0, frames = 0, worst = 0, lastRx = 0;

window.addEventListener('keydown', (e) => {
  if (e.code !== 'F3') return;
  e.preventDefault();
  on = !on;
  if (!el) {
    el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:6px;top:6px;z-index:50;padding:5px 8px;border-radius:6px;background:rgba(0,0,0,.6);color:#d8ffd0;font:11px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre;pointer-events:none';
    document.body.appendChild(el);
  }
  el.style.display = on ? 'block' : 'none';
  t = frames = worst = 0;
});

export function debugLines(fps: number, worstMs: number, scale: number, geometries: number, textures: number, net: { rttMs: number; kbps: number } | null): string {
  const lines = [
    `${fps.toFixed(0)} fps   worst frame ${worstMs.toFixed(0)} ms`,
    `render scale ${(scale * 100).toFixed(0)}%   gpu: ${geometries} geometries, ${textures} textures`,
  ];
  if (net) lines.push(`ping ${net.rttMs.toFixed(0)} ms   down ${net.kbps.toFixed(1)} KB/s`);
  return lines.join('\n');
}

export function debugFrame(dt: number, src: GameSource | null): void {
  if (!on || !el) return;
  t += dt; frames++; worst = Math.max(worst, dt * 1000);
  if (t < 0.5) return;
  const rx = src?.rxBytes ?? 0;
  const net = src && src.online ? { rttMs: (src.rtt ?? 0) * 1000, kbps: Math.max(0, rx - lastRx) / t / 1024 } : null;
  lastRx = rx;
  el.textContent = debugLines(frames / t, worst, renderScale(), renderer.info.memory.geometries, renderer.info.memory.textures, net);
  t = frames = worst = 0;
}
