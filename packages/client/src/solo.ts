// Offline match: full authoritative sim + match rules run in the browser, bots fill the room.
import { TUNING } from '../../shared/src/tuning';
import { generateWorld } from '../../shared/src/mapgen';
import type { World } from '../../shared/src/world';
import { createSim, addPlayer, initPickups, simStep, type Sim, type SimEvent } from '../../shared/src/sim';
import { createBrain, botInput, type Brain } from '../../shared/src/bots';
import type { PlayerInput } from '../../shared/src/physics';
import { MatchController, type MatchConfig } from '../../shared/src/match';
import { faceColor, randomFace, type Face } from '../../shared/src/face';
import { mulberry32 } from '../../shared/src/rng';
import { BOT_NAMES } from '../../shared/src/protocol';
import type { GameSource, RenderPos } from './game';

const DT = TUNING.tickDt;

export class SoloGame implements GameSource {
  readonly ready = true;
  readonly online = false;
  readonly me = 0;
  readonly rosterVersion = 0;
  readonly world: World;
  readonly faces: Face[];
  readonly sim: Sim;
  frozenBots = false; // tutorial: the bot stands still as a practice dummy
  private ctl: MatchController;
  private brains: (Brain | null)[];
  private prev: { x: number; y: number; z: number }[];
  private acc = 0;
  private alpha = 1;
  private startEvents: SimEvent[] = [];

  // free: no match — just the arena (and any bots), forever. tutorial: free play driven by app/tutorial.ts
  constructor(readonly seed: number, readonly config: MatchConfig, name: string, face: Face, readonly free = false, readonly tutorial = false) {
    this.frozenBots = tutorial;
    const n = config.bots + 1;
    this.world = generateWorld(seed, n, config.hazards !== false);
    this.sim = createSim(this.world, seed);
    this.faces = [face];
    addPlayer(this.sim, this.world, name, faceColor(face), false);
    const botNames = [...BOT_NAMES];
    const nameRng = mulberry32(seed ^ 0x51ab);
    for (let i = botNames.length - 1; i > 0; i--) { const j = Math.floor(nameRng() * (i + 1)); [botNames[i], botNames[j]] = [botNames[j], botNames[i]]; }
    for (let i = 0; i < config.bots; i++) {
      const f = randomFace(mulberry32(seed + (i + 1) * 7919));
      this.faces.push(f);
      addPlayer(this.sim, this.world, botNames[i], faceColor(f), true);
    }
    initPickups(this.sim, this.world);
    this.brains = this.sim.players.map((p) => (p.isBot ? createBrain(p.phys.yaw, config.difficulty) : null));
    this.ctl = new MatchController(this.sim, this.world, config);
    if (free) this.ctl.warmup(); else this.ctl.start(this.startEvents);
    this.prev = this.sim.players.map((p) => ({ x: p.phys.x, y: p.phys.y, z: p.phys.z }));
  }

  get players() { return this.sim.players; }
  get puffs() { return this.sim.puffs; }
  get pickups() { return this.sim.pickups; }
  get turds() { return this.sim.turds; }
  get shots() { return this.sim.shots; }
  get field() { return this.sim.field; }
  get gscale() { return this.sim.gscale; }
  get match() { return this.ctl; }
  get results() { return this.ctl.phase === 'results' ? this.ctl.results : null; }

  update(dt: number, active: boolean, sample: () => PlayerInput, events: SimEvent[]): void {
    if (this.startEvents.length) { events.push(...this.startEvents); this.startEvents.length = 0; }
    // paused: freeze, except results/countdown/round breaks keep ticking
    const ticking = active || !this.ctl.live();
    if (!ticking) { this.alpha = 1; return; }
    this.acc += dt;
    const inputs: (PlayerInput | null)[] = [];
    while (this.acc >= DT) {
      const live = this.ctl.live();
      for (let i = 0; i < this.sim.players.length; i++) {
        const p = this.sim.players[i];
        this.prev[i].x = p.phys.x; this.prev[i].y = p.phys.y; this.prev[i].z = p.phys.z;
        const b = this.brains[i];
        inputs[i] = !live ? null : b ? (this.frozenBots ? null : botInput(this.sim, this.world, p, b, DT)) : sample();
      }
      const ev: SimEvent[] = [];
      if (live) simStep(this.sim, inputs, this.world, DT, ev);
      this.ctl.update(DT, ev);
      for (const e of ev) {
        if (e.type === 'respawn') {
          const p = this.sim.players[e.id];
          this.prev[e.id] = { x: p.phys.x, y: p.phys.y, z: p.phys.z };
        }
        events.push(e);
      }
      this.acc -= DT;
    }
    this.alpha = this.acc / DT;
  }

  pos(i: number, out: RenderPos): void {
    const p = this.sim.players[i].phys, a = this.alpha, pr = this.prev[i];
    out.x = pr.x + (p.x - pr.x) * a;
    out.y = pr.y + (p.y - pr.y) * a;
    out.z = pr.z + (p.z - pr.z) * a;
    out.yaw = p.yaw;
  }

  dispose(): void { /* nothing to release */ }
}
