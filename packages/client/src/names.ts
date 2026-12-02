// A name for players who haven't picked one: honorific + two-part pun, e.g. "Dr Fartbottom", "Lady Tootworth".
// Every combination fits the 20-character name limit.
import { NAME_MAX } from '../../shared/src/protocol';

const TITLES = ['Mr', 'Mrs', 'Ms', 'Dr', 'Sir', 'Lady', 'Lord', 'Count', 'Duke', 'Baron', 'Chef', 'Coach', 'Uncle', 'Aunt', 'Major', 'Captain', 'Judge', 'Mayor', 'King', 'Queen', 'Agent', 'Big', 'Lil'];
const FIRST = ['Stinky', 'Fart', 'Toot', 'Butt', 'Gas', 'Poot', 'Whiff', 'Cheek', 'Rump', 'Fluff', 'Squeak', 'Stank', 'Honk', 'Rip', 'Bean', 'Fume', 'Windy', 'Brap', 'Parp', 'Bum'];
const LAST = ['butt', 'bottom', 'pants', 'cheeks', 'blast', 'whiff', 'cloud', 'worth', 'face', 'bomb', 'breath', 'puff', 'buns', 'burger', 'nugget', 'wind', 'stein', 'ington', 'son', 'toots'];


export function randomName(rnd: () => number = Math.random): string {
  const pick = (a: string[]) => a[Math.floor(rnd() * a.length)];
  for (;;) {
    const a = pick(FIRST), b = pick(LAST);
    if (a.toLowerCase().replace(/s$/, '') === b.replace(/s$/, '')) continue; // no "Buttbutt"
    const name = `${pick(TITLES)} ${a}${b}`;
    if (name.length <= NAME_MAX) return name;
  }
}

// every name it can make (tests: all of them survive the server's name filter)
export function allNames(): string[] {
  const out: string[] = [];
  for (const t of TITLES) for (const a of FIRST) for (const b of LAST) out.push(`${t} ${a}${b}`);
  return out;
}
