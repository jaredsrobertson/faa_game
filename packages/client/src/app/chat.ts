// Text chat.

import { faceColor } from '../../../shared/src/face';
import { NetGame } from '../net';
import { chatBox, chatInput, chatLog, esc, hex } from './dom';
import { netAlive, netOf } from './common';
import { src } from './session';
import { audio, input, popups } from './stage';

function addChat(html: string): void {
  const el = document.createElement('div');
  el.innerHTML = html;
  chatLog.append(el);
  while (chatLog.children.length > 8) chatLog.firstChild!.remove();
  setTimeout(() => el.classList.add('old'), 8000);
}

function openChat(): void {
  chatInput.classList.remove('hidden');
  chatBox.classList.add('open');
  input.keys.clear();
  chatInput.focus();
}

function closeChat(): void {
  chatInput.value = '';
  chatInput.classList.add('hidden');
  chatBox.classList.remove('open');
  chatInput.blur();
}
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.target instanceof HTMLInputElement) return;
  if (!netAlive(netOf(src))) return;
  e.preventDefault();
  openChat();
});
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const text = chatInput.value.trim();
    if (text) netOf(src)?.send({ t: 'chat', text });
    closeChat();
  } else if (e.key === 'Escape') closeChat();
});

// quick chat: number keys 1-4 say one of these (to the room online; over your own head in solo)
export const QUICK = ['You stink!', 'Smell ya later!', 'Who cut the cheese?', 'Nice fart!'];
let quickT = 0;
input.onQuickChat = (n) => {
  if (performance.now() - quickT < 1200) return; // (the server allows 3 per 5 s anyway)
  quickT = performance.now();
  const net = netOf(src);
  if (netAlive(net)) net!.send({ t: 'chat', text: QUICK[n] });
  else if (src) { popups.say(src.me, QUICK[n]); addChat(`<b>you</b>: ${esc(QUICK[n])}`); }
};

export function drainChat(net: NetGame): void {
  while (net.chat.length) {
    const c = net.chat.shift()!;
    if (c.id < 0) addChat(`<span class="sys">${esc(c.text)}</span>`);
    else {
      const color = hex(faceColor(net.faces[c.id] ?? net.faces[0]));
      addChat(`<b style="color:${color}">${esc(c.name)}</b>: ${esc(c.text)}`);
      popups.say(c.id, c.text);
      if (c.id !== net.me) audio.chat();
    }
  }
}

// Browsers keep audio locked until the first click or key press anywhere on the page.
// Unlock on that very first gesture (not only on menu buttons), so the title line-up is heard at once.
audio.ensure();
// browsers only start audio on a real user gesture, and they disagree on which events count: listen to all of them
for (const ev of ['pointerdown', 'pointerup', 'mousedown', 'click', 'keydown'] as const) window.addEventListener(ev, () => audio.ensure(), { capture: true });

// tab hidden: the frame loop stops, so silence every looping voice (otherwise farts drone on)
document.addEventListener('visibilitychange', () => { if (document.hidden) audio.stopAll(); });
