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
  // a small window: software rendering cost goes with the pixel count, and a starved page is slow to answer
  const page = await (await browser.newContext({ viewport: { width: 800, height: 450 } })).newPage();
  page.setDefaultTimeout(90_000);
  const ready = () => page.waitForFunction(() => !!window.__faa && !document.body.classList.contains('boot'), null, { timeout: 90_000 }).then(() => page.waitForTimeout(800));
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
  const res = await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await ready();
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
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 }); await ready();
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
  // (a CI machine draws this in software at a few frames a second: wait for the effect, not for a fixed time)
  const dist = (p, q) => (p && q ? Math.hypot(q.x - p.x, q.z - p.z) : 0);
  const waitFor = async (cond, maxMs = 8000) => { const t0 = Date.now(); let v = await me(); while (!cond(v) && Date.now() - t0 < maxMs) { await page.waitForTimeout(100); v = await me(); } return v; };
  const a = await me();
  await page.keyboard.down('KeyW');
  const b = await waitFor((v) => dist(a, v) > 1);
  await page.keyboard.up('KeyW');
  const movedKeys = dist(a, b);
  expect('e2e-solo-match', !!b && b.phase === 'playing' && b.players >= 2 && !b.online && movedKeys > 1, `phase ${b?.phase}, ${b?.players} players, holding W moved ${movedKeys.toFixed(1)} m`);

  // ---------- controller: stick moves, Start pauses, B resumes ----------
  await page.evaluate(() => { window.__padOn = true; window.__pad.axes = [0, -1, 0, 0]; });
  const c = await waitFor((v) => dist(b, v) > 1);
  await page.evaluate(() => { window.__pad.axes = [0, 0, 0, 0]; });
  const movedPad = dist(b, c);
  // hold the button until the game has seen it, then let go and give it a frame to see that too
  const press = async (i, seen) => {
    await page.evaluate((n) => { window.__pad.buttons[n] = { pressed: true, value: 1 }; }, i);
    const v = await waitFor(seen, 5000);
    await page.evaluate((n) => { window.__pad.buttons[n] = { pressed: false, value: 0 }; }, i);
    await page.waitForTimeout(600);
    return v;
  };
  const paused = await press(9, (v) => !!v && !v.active);
  const resumed = await press(1, (v) => !!v && v.active);
  expect('e2e-controller', !!c && c.pad && movedPad > 1 && !!paused && !paused.active && !!resumed && resumed.active,
    `pad mode ${c?.pad}, stick moved ${movedPad.toFixed(1)} m, Start ${paused && !paused.active ? 'paused' : 'did NOT pause'}, B ${resumed?.active ? 'resumed' : 'did NOT resume'}`);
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
