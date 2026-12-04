// Small things several app modules need, kept in a module that imports none of them (so they don't
// have to import each other in circles).
import type { Mode } from '../../../shared/src/match';
import type { GameSource } from '../game';
import { NetGame } from '../net';
import { randomName } from '../names';
import { nameEl } from './stage';

export const netOf = (s: GameSource | null) => (s instanceof NetGame ? s : null);
export const netAlive = (n: NetGame | null) => !!n && (n.status === 'live' || n.status === 'connecting' || n.status === 'reconnecting');

export const playerName = () => nameEl.value.trim() || randomName();

// match setup steppers (solo setup and the online lobby)
export const KILL_STEPS: Record<Mode, number[]> = {
  ffa: [5, 10, 15, 20, 25, 30, 40, 50], tdm: [10, 20, 30, 40, 50, 60, 80, 100], lss: [0],
};
export const TIME_STEPS = [60, 90, 120, 180, 240, 300, 360, 480, 600, 900];
export const ROUND_STEPS = [1, 3, 5, 7, 9];
export const step = (list: number[], v: number, d: number) => {
  let i = list.findIndex((x) => x >= v);
  if (i < 0) i = list.length - 1;
  return list[Math.max(0, Math.min(list.length - 1, i + d))];
};

// "show the right panel for where we are now": menus.ts owns it, everything else asks through here
let refresh: () => void = () => { /* menus not loaded yet */ };
export const refreshMenu = (): void => refresh();
export const onRefreshMenu = (f: () => void): void => { refresh = f; };
