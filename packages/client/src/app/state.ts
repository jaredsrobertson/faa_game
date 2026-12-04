// Mutable state shared between the app modules (everything else is owned by one module).
import type { GasField } from '../../../shared/src/gasfield';
import type { Results } from '../../../shared/src/match';

export type Screen = 'titlemenu' | 'solosetup' | 'multiplayer' | 'creatorpanel' | 'settingspanel' | 'howtopanel';
export type SubPanel = 'creatorpanel' | 'settingspanel' | 'howtopanel';

export const st = {
  gated: true,                         // title shows just PLAY until the first click (that click also unlocks audio)
  screen: 'titlemenu' as Screen,       // where we are in the title flow (no match running)
  sub: null as SubPanel | null,        // character / options / how-to opened from inside a match
  seed: (Math.random() * 1e9) | 0,     // solo arena seed
  lastPhase: '',                       // match phase last frame
  lastResults: null as Results | null, // results already rendered
  fogField: null as GasField | null,   // gas field the fog renderer is sized for
  specId: -1,                          // who the camera follows while dead
  shakeT: 0,                           // camera shake left, s
  hitstopT: 0,                         // solo only: freeze the sim for a beat on big hits
  fovKick: 0,                          // degrees, decays
  fovNow: 90,
  clock: 0,                            // s since page load (render time)
  lockId: -1,                          // the enemy a thrown special will hunt (-1: none)
  lobbyFart: false,                    // holding left click in the lobby: your character farts for everyone
  deathText: '',                       // how you last died (shown while waiting to respawn)
  dt: 0,                               // this frame's length, s
};
