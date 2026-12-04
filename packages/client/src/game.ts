// What the renderer/UI needs from a match, solo or online.
import type { World } from '../../shared/src/world';
import type { SimPlayer, Puff, Pickup, SimEvent, Turd } from '../../shared/src/sim';
import type { PlayerInput } from '../../shared/src/physics';
import type { MatchConfig, MatchView, Results } from '../../shared/src/match';
import type { Face } from '../../shared/src/face';
import type { GasField } from '../../shared/src/gasfield';

export interface ShotView { id: number; kind: number; x: number; y: number; z: number; }

export interface RenderPos { x: number; y: number; z: number; yaw: number; }

export interface GameSource {
  readonly ready: boolean;      // world + roster + first state known
  readonly world: World;
  readonly seed: number;
  readonly players: SimPlayer[];
  readonly puffs: Puff[];
  readonly pickups: Pickup[];
  readonly turds: Turd[];
  readonly shots: readonly ShotView[]; // thrown specials in flight
  readonly field: GasField | null; // settled gas (render)
  readonly gscale: number;         // gravity scale (low-gravity mutator)
  readonly faces: Face[];
  readonly me: number;          // local player's id
  readonly rosterVersion: number;
  readonly online: boolean;
  readonly rtt?: number;        // online: s round trip
  readonly rxBytes?: number;    // online: bytes received so far
  readonly match: MatchView;
  readonly config: MatchConfig;
  readonly results: Results | null;
  // advance by frame dt; sample() returns the local input (idle when paused); events out
  update(dt: number, active: boolean, sample: () => PlayerInput, events: SimEvent[]): void;
  // smoothed render position for player i
  pos(i: number, out: RenderPos): void;
  dispose(): void;
}
