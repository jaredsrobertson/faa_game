// Character creator: live 3D preview + controls. Saves to this browser.
import * as THREE from 'three';
import { PlayerMesh } from './playerMesh';
import {
  BODY_COLORS, EYE_STYLES, MOUTH_STYLES, DEFAULT_FACE, sanitizeFace, randomFace, type Face,
} from '../../shared/src/face';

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
    canvas.addEventListener('pointerdown', (e) => { this.dragging = true; this.lastX = e.clientX; });
    window.addEventListener('pointerup', () => { this.dragging = false; });
    window.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.spin += (e.clientX - this.lastX) * 0.015;
      this.lastX = e.clientX;
    });
    this.buildControls();
  }

  show(v: boolean): void {
    this.open = v;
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
      `<button class="swatch" data-color="${i}" style="background:#${c.toString(16).padStart(6, '0')}"></button>`).join('');
    const slider = (k: keyof Face, label: string, min: number, max: number) =>
      `<label class="srow"><span>${label}</span><input type="range" data-k="${k}" min="${min}" max="${max}" step="0.01"></label>`;
    const picker = (k: 'eyes' | 'mouth', label: string) =>
      `<div class="srow"><span>${label}</span><span class="picker"><button data-step="${k}" data-d="-1">&#9664;</button><b data-name="${k}"></b><button data-step="${k}" data-d="1">&#9654;</button></span></div>`;
    this.controls.innerHTML = `
      <label class="srow"><span>Name</span><input type="text" id="name" maxlength="16" placeholder="your name" autocomplete="off" spellcheck="false"></label>
      <div class="srow"><span>Color</span><div class="swatches">${swatches}</div></div>
      ${picker('eyes', 'Eyes')}
      ${slider('eyeSpacing', 'Eye spacing', 0, 1)}
      ${slider('eyeHeight', 'Eye position', 0, 1)}
      ${picker('mouth', 'Mouth')}
      ${slider('mouthHeight', 'Mouth position', 0, 1)}
      ${slider('mouthCurve', 'Frown ↔ Smile', -1, 1)}
      ${slider('butt', 'Butt size', 0.6, 1.6)}
      <div class="srow" style="margin-top:8px"><span></span><span class="picker"><button id="randomface">RANDOMIZE</button>
        <label class="spin"><input type="checkbox" id="spintoggle"> spin</label></span></div>
      <div class="note" style="margin-top:4px">drag the preview to turn it</div>`;
    this.controls.querySelector<HTMLInputElement>('#spintoggle')!.addEventListener('change', (e) => {
      this.autoSpin = (e.target as HTMLInputElement).checked;
    });
    this.controls.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      if (b.dataset.color !== undefined) this.set({ color: Number(b.dataset.color) });
      else if (b.dataset.step) {
        const k = b.dataset.step as 'eyes' | 'mouth';
        const n = (k === 'eyes' ? EYE_STYLES : MOUTH_STYLES).length;
        this.set({ [k]: (this.face[k] + Number(b.dataset.d) + n) % n });
      } else if (b.id === 'randomface') this.set(randomFace(Math.random));
    });
    this.controls.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.dataset.k) this.set({ [t.dataset.k]: Number(t.value) });
    });
    this.syncControls();
  }

  private syncControls(): void {
    for (const el of this.controls.querySelectorAll<HTMLInputElement>('input[data-k]')) {
      el.value = String(this.face[el.dataset.k as keyof Face]);
    }
    for (const el of this.controls.querySelectorAll<HTMLElement>('[data-name]')) {
      el.textContent = el.dataset.name === 'eyes' ? EYE_STYLES[this.face.eyes] : MOUTH_STYLES[this.face.mouth];
    }
    for (const el of this.controls.querySelectorAll<HTMLElement>('.swatch')) {
      el.classList.toggle('on', Number(el.dataset.color) === this.face.color);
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
    this.mesh.update(0, 0, 0, this.spin, 0, 0, true, dt, null);
    this.renderer.render(this.scene, this.cam);
  }
}
