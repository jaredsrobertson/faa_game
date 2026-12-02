// Character creator: live 3D preview + controls. Saves to this browser.
import * as THREE from 'three';
import { NAME_MAX } from '../../shared/src/protocol';
import { PlayerMesh } from './playerMesh';
import {
  BODY_COLORS, EYE_STYLES, MOUTH_STYLES, DEFAULT_FACE, BUTT_MIN, BUTT_MAX, SIZE_MIN, SIZE_MAX, sanitizeFace, randomFace, faceColor, type Face,
} from '../../shared/src/face';
import { drawThumb } from './faceTexture';

const KEY = 'faa.face';

export function loadFace(): Face {
  try { return sanitizeFace(JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? DEFAULT_FACE); } catch { return { ...DEFAULT_FACE }; }
}
function saveFace(f: Face): void {
  try { localStorage.setItem(KEY, JSON.stringify(f)); } catch { /* storage unavailable */ }
}

export class Creator {
  face: Face;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(35, 1, 0.1, 20);
  private mesh: PlayerMesh;
  private open = false;
  private spin = Math.PI;   // facing the camera
  private spinTo: number | null = null; // easing toward this view (front for face edits, back for the butt)
  private root: HTMLElement;
  private tab: 'eyes' | 'mouth' = 'eyes';
  private thumbColor = -1;
  autoSpin = false;
  private dragging = false;
  private lastX = 0;

  constructor(private canvas: HTMLCanvasElement, private controls: HTMLElement, private onChange: (f: Face) => void) {
    this.face = loadFace();
    this.scene.add(new THREE.AmbientLight(0xcfd8e6, 1.2));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(2, 4, 3);
    this.scene.add(sun);
    this.cam.position.set(0, 0.25, 2.6);
    this.cam.lookAt(0, 0, 0);
    this.mesh = new PlayerMesh(this.scene, this.face, undefined, false);
    this.root = controls.parentElement!;
    canvas.addEventListener('pointerdown', (e) => { this.dragging = true; this.spinTo = null; this.lastX = e.clientX; });
    window.addEventListener('pointerup', () => { this.dragging = false; });
    window.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.spin += (e.clientX - this.lastX) * 0.015;
      this.lastX = e.clientX;
    });
    this.buildControls();
  }

  show(v: boolean): void {
    const opened = v && !this.open;
    this.open = v;
    if (opened) this.syncControls();
    if (v && !this.renderer) {
      try {
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
        this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      } catch { this.renderer = null; }
    }
  }

  private set(patch: Partial<Face>): void {
    this.face = sanitizeFace({ ...this.face, ...patch });
    this.mesh.setFace(this.face);
    saveFace(this.face);
    this.onChange(this.face);
    this.syncControls();
  }

  private buildControls(): void {
    const swatches = BODY_COLORS.map((c, i) =>
      `<button class="swatch" data-color="${i}" aria-label="color ${i + 1}" style="background:#${c.toString(16).padStart(6, '0')}"></button>`).join('');
    const slider = (k: keyof Face, label: string, min: number, max: number) =>
      `<label class="srow" data-row="${k}"><span>${label}</span><input type="range" data-k="${k}" min="${min}" max="${max}" step="0.01"></label>`;
    const options = (k: 'eyes' | 'mouth', names: string[]) =>
      `<div class="optgrid">${names.map((n, i) => (n ? `<button class="opt" data-opt="${k}" data-i="${i}" title="${n}" aria-label="${n}"></button>` : '')).join('')}</div>`; // (retired styles have no name)
    // under the preview: who you are
    this.canvas.insertAdjacentHTML('afterend', '<label class="spin"><input type="checkbox" id="spintoggle"> spin</label>');
    this.canvas.parentElement!.insertAdjacentHTML('afterend', `
      <div class="namebox"><input type="text" id="name" maxlength="${NAME_MAX}" placeholder="your name" aria-label="name" autocomplete="off" spellcheck="false"><button id="rollname" title="random name" aria-label="random name">&#9861;</button></div>
      <div class="srow"><span>Color</span><div class="swatches">${swatches}</div></div>
      ${slider('butt', 'Butt size', BUTT_MIN, BUTT_MAX)}
      <button id="randomface" class="choice">RANDOMIZE</button>`);
    // beside it: the face, one tab per feature
    this.controls.innerHTML = `
      <div class="ctabs" role="tablist" aria-orientation="vertical">
        <button role="tab" data-tab="eyes">EYES</button>
        <button role="tab" data-tab="mouth">MOUTH</button>
      </div>
      <div class="ctab" role="tabpanel" data-panel="eyes">
        ${options('eyes', EYE_STYLES)}
        ${slider('eyeSize', 'Size', SIZE_MIN, SIZE_MAX)}
        ${slider('eyeSpacing', 'Spacing', 0, 1)}
        ${slider('eyeHeight', 'Position', 0, 1)}
      </div>
      <div class="ctab" role="tabpanel" data-panel="mouth">
        ${options('mouth', MOUTH_STYLES)}
        ${slider('mouthSize', 'Size', SIZE_MIN, SIZE_MAX)}
        ${slider('mouthHeight', 'Position', 0, 1)}
        <div class="srow blank"></div>
      </div>`;
    this.root.querySelector<HTMLInputElement>('#spintoggle')!.addEventListener('change', (e) => {
      this.autoSpin = (e.target as HTMLInputElement).checked;
      this.spinTo = null;
    });
    this.root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      if (b.dataset.color !== undefined) this.set({ color: Number(b.dataset.color) });
      else if (b.dataset.opt) { this.set({ [b.dataset.opt]: Number(b.dataset.i) }); this.look(Math.PI); }
      else if (b.dataset.tab) { this.tab = b.dataset.tab as 'eyes' | 'mouth'; this.syncControls(); this.look(Math.PI); }
      else if (b.id === 'randomface') this.set(randomFace(Math.random));
    });
    this.root.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (!t.dataset.k) return;
      this.set({ [t.dataset.k]: Number(t.value) });
      this.look(t.dataset.k === 'butt' ? 0 : Math.PI); // show what's being changed
    });
    this.syncControls();
  }

  // turn the preview to the front (PI) or the back (0), unless it's spinning by itself
  private look(yaw: number): void {
    if (!this.autoSpin) this.spinTo = yaw;
  }

  private syncControls(): void {
    for (const el of this.root.querySelectorAll<HTMLInputElement>('input[data-k]')) {
      el.value = String(this.face[el.dataset.k as keyof Face]);
    }
    for (const el of this.root.querySelectorAll<HTMLElement>('.swatch')) {
      el.classList.toggle('on', Number(el.dataset.color) === this.face.color);
    }
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-tab]')) {
      const on = el.dataset.tab === this.tab;
      el.classList.toggle('on', on);
      el.setAttribute('aria-selected', String(on));
    }
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-panel]')) el.classList.toggle('hidden', el.dataset.panel !== this.tab);
    // thumbnails wear the body color; drawn only while the creator is open (37 canvases: not at page load)
    const redraw = this.open && this.thumbColor !== this.face.color;
    if (redraw) this.thumbColor = this.face.color;
    for (const el of this.root.querySelectorAll<HTMLElement>('.opt')) {
      const k = el.dataset.opt as 'eyes' | 'mouth', i = Number(el.dataset.i);
      el.classList.toggle('on', this.face[k] === i);
      el.setAttribute('aria-pressed', String(this.face[k] === i));
      if (redraw) el.replaceChildren(drawThumb(k, i, faceColor(this.face)));
    }
  }

  frame(dt: number): void {
    if (!this.open || !this.renderer) return;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * this.renderer.getPixelRatio())) {
      this.renderer.setSize(w, h, false);
      this.cam.aspect = w / h;
      this.cam.updateProjectionMatrix();
    }
    if (!this.dragging && this.autoSpin) this.spin += dt * 0.6;
    else if (this.spinTo !== null) {
      let d = this.spinTo - this.spin;
      d -= Math.PI * 2 * Math.round(d / (Math.PI * 2));
      if (Math.abs(d) < 0.01) this.spinTo = null;
      else this.spin += d * Math.min(1, dt * 8);
    }
    this.mesh.update(0, 0, 0, this.spin, 0, 0, true, dt, null);
    this.renderer.render(this.scene, this.cam);
  }
}
