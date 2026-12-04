// Browser smoke test: the built game, in a real (headless) browser, against the real server.
// Run after `npm run build`:  npm run test:e2e
// Covers what the sim and network tests cannot see: the page loads under its content policy, menus lead where
// they should, a solo match runs and takes keyboard and controller input, settings survive a reload, and a
// room can be created online.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import net from 'node:net';

const freePort = () => new Promise((done) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => done(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
function expect(name, ok, detail) {
  console.log(`${ok ? 'pass' : 'FAIL'} ${name} (${detail})`);
  if (!ok) failed++;
}

const port = await freePort();
const server = spawn('node', ['dist/server.cjs'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
const base = `http://localhost:${port}/`;
for (let i = 0; i < 50; i++) { try { if ((await fetch(base + 'health')).ok) break; } catch { /* not up yet */ } await sleep(100); }

// software WebGL, so this runs the same on a laptop and on a CI machine with no GPU
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  await page.addInitScript(() => {
    window.__blocked = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__blocked.push(`${e.violatedDirective} ${String(e.blockedURI).slice(0, 60)}`));
    // a standard-layout controller the test can press
    const pad = { connected: true, mapping: 'standard', id: 'test pad', index: 0, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    window.__pad = pad; window.__padOn = false;
    navigator.getGamepads = () => (window.__padOn ? [pad] : []);
    try { localStorage.setItem('faa.tutorial', '1'); localStorage.setItem('faa.hints', '2'); } catch { /* first load */ }
  });

  const click = async (sel, wait = 350) => { const ok = await page.evaluate((q) => { const e = document.querySelector(q); if (!e) return false; e.click(); return true; }, sel); await page.waitForTimeout(wait); return ok; };
  const PANELS = ['titlemenu', 'solosetup', 'multiplayer', 'creatorpanel', 'settingspanel', 'howtopanel', 'pausemenu', 'lobby', 'netmenu', 'results'];
  const panel = () => page.evaluate((ids) => ids.filter((id) => { const e = document.getElementById(id); return e && !e.classList.contains('hidden') && getComputedStyle(e).display !== 'none'; }).join('+'), PANELS);
  const me = () => page.evaluate(() => { const f = window.__faa, s = f?.src; if (!s) return null; const p = s.players[s.me]; return { x: p.phys.x, z: p.phys.z, phase: s.match.phase, online: s.online, players: s.players.length, active: f.input.active, pad: f.input.padMode }; });

  // ---------- the page loads, under its content policy ----------
  const res = await page.goto(base, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  const csp = res.headers()['content-security-policy'] ?? '';
  expect('e2e-page-loads', res.status() === 200 && /script-src 'sha256-/.test(csp) && !!(await page.$('canvas')) && (await page.evaluate(() => !!window.__faa)),
    `status ${res.status()}, policy names the script by hash, canvas up`);

  // ---------- menus ----------
  const walk = [];
  await click('#playbtn'); walk.push(await panel());
  for (const [go, want] of [['solo', 'solosetup'], ['multi', 'multiplayer'], ['creator', 'creatorpanel'], ['options', 'settingspanel']]) {
    await click(`#titlemenu [data-go="${go}"]`); walk.push(await panel());
    await click(`#${want} [data-go="back"]`); walk.push(await panel());
  }
  const wantWalk = 'titlemenu,solosetup,titlemenu,multiplayer,titlemenu,creatorpanel,titlemenu,settingspanel,titlemenu';
  expect('e2e-menus', walk.join(',') === wantWalk, walk.join(' > '));

  // ---------- settings: rebind a key, it survives a reload ----------
  await click('#titlemenu [data-go="options"]');
  await click('[data-bind="turd"]', 100);
  await page.keyboard.press('KeyF'); await page.waitForTimeout(200);
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1200);
  await click('#playbtn'); await click('#titlemenu [data-go="options"]');
  const turdKey = await page.evaluate(() => document.querySelector('[data-bind="turd"]')?.textContent ?? '');
  expect('e2e-settings-persist', /F\s*$/.test(turdKey.trim()), `drop turd shows "${turdKey.replace(/\s+/g, ' ').trim()}" after a reload`);
  await click('#settingspanel [data-go="back"]');

  // ---------- a solo match: starts, runs, takes the keyboard ----------
  await click('#titlemenu [data-go="solo"]');
  await click('#startsolo', 2500);
  let m = await me();
  for (let i = 0; i < 30 && m && m.phase === 'countdown'; i++) { await page.waitForTimeout(500); m = await me(); }
  if (m && !m.active) { await page.evaluate(() => window.__faa.input.start()); await page.waitForTimeout(200); }
  const a = await me();
  await page.keyboard.down('KeyW'); await page.waitForTimeout(900); await page.keyboard.up('KeyW');
  const b = await me();
  const movedKeys = a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0;
  expect('e2e-solo-match', !!b && b.phase === 'playing' && b.players >= 2 && !b.online && movedKeys > 0.5, `phase ${b?.phase}, ${b?.players} players, W for 0.9 s moved ${movedKeys.toFixed(1)} m`);

  // ---------- controller: stick moves, Start pauses, B resumes ----------
  await page.evaluate(() => { window.__padOn = true; window.__pad.axes = [0, -1, 0, 0]; });
  await page.waitForTimeout(900);
  await page.evaluate(() => { window.__pad.axes = [0, 0, 0, 0]; });
  const c = await me();
  const movedPad = b && c ? Math.hypot(c.x - b.x, c.z - b.z) : 0;
  const press = async (i) => { await page.evaluate((n) => { window.__pad.buttons[n] = { pressed: true, value: 1 }; }, i); await page.waitForTimeout(120); await page.evaluate((n) => { window.__pad.buttons[n] = { pressed: false, value: 0 }; }, i); await page.waitForTimeout(300); };
  await press(9); const paused = await me();
  await press(1); const resumed = await me();
  expect('e2e-controller', !!c && c.pad && movedPad > 0.5 && paused && !paused.active && resumed && resumed.active, `stick for 0.9 s moved ${movedPad.toFixed(1)} m, Start paused, B resumed`);
  await page.evaluate(() => { window.__padOn = false; });

  // ---------- online: create a private room ----------
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.evaluate(() => { window.__faa.input.pause?.(); }); await page.waitForTimeout(300);
  await click('#quittitle', 900);
  await click('#titlemenu [data-go="multi"]');
  await click('#create', 2500);
  const room = await page.evaluate(() => { const s = window.__faa.src; return s ? { online: !!s.online, code: String(s.code ?? ''), phase: s.match.phase } : null; });
  expect('e2e-online-room', (await panel()).includes('lobby') && !!room && room.online && room.code.length === 5, `lobby open, room code has ${room?.code.length} letters, phase ${room?.phase}`);

  const blocked = await page.evaluate(() => window.__blocked);
  expect('e2e-clean', errors.length === 0 && blocked.length === 0, `${errors.length} page errors, ${blocked.length} content policy refusals${errors.length ? ': ' + errors[0] : ''}${blocked.length ? ': ' + blocked[0] : ''}`);
} finally {
  await browser.close();
  server.kill('SIGKILL');
}
console.log(failed ? `${failed} FAILED` : 'ALL E2E PASS');
process.exit(failed ? 1 : 0);
