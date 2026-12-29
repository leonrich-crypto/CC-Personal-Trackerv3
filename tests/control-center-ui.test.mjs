// Opens the Control Center in a real browser against its real backend code with
// made-up services: every page, phone to desktop, dark and light.
//
//   node tests/control-center-ui.test.mjs          (SHOTS=folder also saves pictures)
import http from 'node:http';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { HEADERS } from '../control-center/src/guard.mjs';
import { handle } from '../control-center/src/index.mjs';
import { collect } from '../control-center/src/collect.mjs';
import { NOW, pass, world } from './control-center.world.mjs';
const require = createRequire(import.meta.url), { chromium } = require('playwright');
const axe = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
let failed = 0; const check = (name, ok, extra = '') => { if (!ok) { failed++; console.log(`FAIL ${name} ${extra}`); } else if (process.env.VERBOSE) console.log(`ok   ${name}`); };
const PAGES = ['overview', 'workers', 'agents', 'banks', 'database', 'usage', 'security', 'deploys', 'logs', 'more'], SHOTS = process.env.SHOTS;

async function serve(w) {
  const server = http.createServer(async (q, a) => {
    const chunks = []; for await (const c of q) chunks.push(c);
    const headers = new Headers(); for (const [k, v] of Object.entries(q.headers)) headers.set(k, v);
    const r = await handle(new Request(`http://${q.headers.host}${q.url}`, { method: q.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), w.env, { now: w.now, fetcher: w.fetcher });
    const type = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[q.url.split('.').pop()] || 'text/html';
    a.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || type, ...HEADERS, ...(r.headers.get('content-type') ? {} : { 'Content-Type': type }) }); a.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, stop: () => server.close() };
}
// Two weeks of made-up history, so charts and lists have something to draw.
async function busy() {
  const w = world(); w.now = NOW; const db = w.env.DB.raw;
  await collect(w.env, { now: NOW - 900000, fetcher: w.fetcher, force: true });
  await handle(new Request('http://x/'), w.env, { now: NOW, fetcher: w.fetcher });
  const row = db.prepare('INSERT OR REPLACE INTO daily VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 14; i++) { const d = new Date(NOW - i * 864e5).toISOString().slice(0, 10), wave = 6 + (i * 5) % 7; for (const [s, m, v] of [['workers', 'requests', wave * 22], ['plaid-bridge', 'cpu', 12 + wave / 2], ['rewards-agent', 'cpu', i < 4 ? wave : 0], ['ai', 'neurons', i < 6 ? wave * 210 : 0], ['plaid', 'received', wave * 2], ['plaid', 'calls', 7], ['plaid', 'failedCalls', i % 6 ? 0 : 1]]) row.run(d, s, m, v); }
  const step = (t, name, x = {}) => ({ t, name, ok: true, ...x });
  const good = [step(0, 'started', { trigger: 'schedule' }), step(8, 'page-request', { host: 'www.example.com' }), step(910, 'page-response', { status: 200 }), step(934, 'page-trimmed', { chars_before: 41200, chars_after: 6100 }), step(935, 'model-request', { model: '@cf/google/gemma-4-26b-a4b-it', chars: 6100 }), step(4210, 'model-response', { candidates: 2, tokens_in: 1702, tokens_out: 214, neurons: 21.3 }), step(4215, 'verified', { verified: 1, rejected: 1 }), step(4260, 'saved', { offers: 4 })];
  const bad = [step(0, 'started', { trigger: 'schedule' }), step(9, 'page-request', { host: 'offers.example.com' }), { ...step(700, 'page-retry', { status: 503 }), ok: false }, { ...step(1500, 'page-response', { status: 403 }), ok: false }, step(1510, 'kept-previous', { offers: 4 })];
  const run = db.prepare('INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 22; i++) { const no = i === 3 || i === 9; run.run(`run-0000${String(i).padStart(4, '0')}`, 'rewards-agent', NOW - 18 * 6e4 - i * 36e5, no ? 'failed' : 'ok', no ? 1510 : 4260, JSON.stringify({ program: `Example Rewards ${1 + (i % 12)}`, host: 'www.example.com', model: '@cf/google/gemma-4-26b-a4b-it', retries: no ? 1 : 0, tokens_in: no ? null : 1702, tokens_out: no ? null : 214, neurons: no ? null : 21.3, verified: no ? null : 1, rejected: no ? null : 1, trigger: i === 5 ? 'manual' : 'schedule', cid: null, problem: no ? 'page-unavailable' : null, steps: no ? bad : good, offers: no ? [] : [{ title: 'Example winter bonus', benefit: '2x points', expires_on: '2027-01-31' }] })); }
  const jobs = JSON.parse(db.prepare("SELECT data FROM snapshots WHERE adapter = 'cloudflare'").get().data);
  jobs.jobs = jobs.jobs.filter((j) => j.w === 'plaid-bridge' || j.w === 'cc-reminder'); for (let i = 0; i < 24; i++) { jobs.jobs.push({ w: 'cc-push', at: NOW - 35 * 6e4 - i * 36e5, ok: true, status: 'success', cpu: 1 }, { w: 'rewards-agent', at: NOW - 18 * 6e4 - i * 36e5, ok: i !== 3 && i !== 9, status: 'success', cpu: 4 }); }
  const x = (r, e, a) => ({ requests: r, errors: e, stopped: 0, hours: a, errorHours: a.map(() => 0), cpuTypical: 0.7, cpuSlowest: 6.1, wallTypical: 182, wallSlow: 900 }), curve = (k) => Array.from({ length: 24 }, (_, i) => Math.round((3 + ((i * 5) % 9)) * k));
  jobs.workers = { 'plaid-bridge': { ...x(75, 0, curve(0.6)), cpuSlowest: 16.4 }, 'cc-push': x(25, 0, curve(0.2)), 'cc-reminder': x(3, 0, curve(0.02)), 'rewards-agent': x(26, 2, curve(0.3)), 'control-center': x(96, 0, curve(0.8)) };
  db.prepare("UPDATE snapshots SET data = ? WHERE adapter = 'cloudflare'").run(JSON.stringify(jobs));
  db.prepare("UPDATE snapshots SET data = json_set(data, '$.workers', json(?)) WHERE adapter = 'cloudflare'").run(JSON.stringify(jobs.workers));
  return w;
}
const browser = await chromium.launch(), jwt = await pass();
async function open(site, width, theme, { signedIn = true } = {}) {
  const phone = width < 760, ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: phone, timezoneId: 'America/New_York', reducedMotion: 'reduce', extraHTTPHeaders: signedIn ? { 'Cf-Access-Jwt-Assertion': jwt } : {} });
  const page = await ctx.newPage(), errors = []; page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error' && !/status of (4|5)/.test(m.text())) errors.push(m.text()); });
  await page.clock.setFixedTime(NOW); await page.addInitScript((t) => { try { localStorage.setItem('control-center-theme', t); } catch { /* fine */ } }, theme);
  await page.goto(site.url, { waitUntil: 'load' }); if (signedIn) await page.waitForSelector('.upd:not(:empty)'); return { page, errors, ctx };
}

const w = await busy(), site = await serve(w);
await Promise.all([[1440, 'dark'], [1440, 'light'], [768, 'dark'], [390, 'dark'], [390, 'light'], [320, 'light']].map(async ([width, theme]) => {
  const { page, errors, ctx } = await open(site, width, theme);
  // Another device can have a wider font, so the narrow layouts are checked with one.
  if (width === 768 || width === 320 || theme === 'light' && width === 390) await page.evaluate(() => { document.body.style.letterSpacing = '.045em'; });
  for (const p of PAGES) {
    await page.evaluate((h) => { location.hash = h; }, p); await page.waitForFunction((h) => document.querySelector(`[aria-current=page][href="#${h}"]`) && document.querySelector('#main .page'), p); await page.waitForTimeout(120);
    if (p === 'agents') await page.locator('details.run summary').first().click();
    const r = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth - innerWidth, out: [...document.querySelectorAll('#main *:not(.sr-only, .sr-only *, svg *, .scroll *, .track *)')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1); }).map((e) => e.className || e.tagName).slice(0, 3), cut: [...document.querySelectorAll('.scroll')].filter((e) => e.scrollWidth > e.clientWidth + 1).length, small: innerWidth < 760 ? [...document.querySelectorAll('button, .tabs a, summary, a.bt')].filter((e) => { const b = e.getBoundingClientRect(); return b.height && b.height < 40; }).map((e) => e.textContent.slice(0, 20)) : [], bad: /undefined|NaN|\[object|Invalid Date/.exec(document.getElementById('main').innerText)?.[0] }));
    const where = `${p} ${width} ${theme}`;
    check(`${where}: fits the screen`, r.wide <= 0 && !r.out.length && !r.cut, JSON.stringify(r)); check(`${where}: easy to tap`, !r.small.length, r.small.join()); check(`${where}: no broken values`, !r.bad, r.bad);
    if (width !== 768 && width !== 320) { await page.evaluate(axe); const v = await page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')}`)); check(`${where}: accessible`, !v.length, v.join('; ')); }
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-${width}-${theme}.png`, fullPage: true });
  }
  check(`${width} ${theme}: no script or policy errors`, !errors.length, errors.slice(0, 3).join(' | ')); await ctx.close();
}));

// Actions ask first, then report back.
{ const { page, errors, ctx } = await open(site, 390, 'dark'); await page.evaluate(() => { location.hash = 'agents'; }); await page.getByRole('button', { name: 'Run scan' }).click();
  check('run asks first', await page.locator('dialog[open]').isVisible() && !w.agentKv.m.size); if (SHOTS) await page.screenshot({ path: `${SHOTS}/confirm-390-dark.png` });
  await page.getByRole('button', { name: 'Cancel' }).click(); check('cancel runs nothing', !w.agentKv.m.size);
  await page.getByRole('button', { name: 'Run scan' }).click(); await page.getByLabel('Page to check').selectOption('hyatt'); await page.locator('dialog .bt.p').click(); await page.waitForSelector('dialog:not([open])', { state: 'attached' }); await page.waitForFunction(() => /World of Hyatt: 1 verified offer/.test(document.getElementById('say').textContent)); check('run worked', w.agentKv.m.has('runs-v1'));
  await page.getByRole('button', { name: 'Run scan' }).click(); await page.locator('dialog .bt.p').click(); await page.waitForSelector('dialog .err:not([hidden])'); check('a second run too soon explains why', /cooldown/i.test(await page.locator('dialog .err').textContent())); await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Pause agent' }).click(); await page.locator('dialog .bt.p').click(); await page.getByRole('button', { name: 'Resume agent' }).waitFor(); check('pause shows', true);
  await page.evaluate(() => { location.hash = 'usage'; }); await page.getByRole('button', { name: 'Edit limits' }).click(); const f = page.getByLabel(/Percent of a free limit/); await f.fill('500'); await page.locator('dialog .bt.p').click(); await page.waitForSelector('dialog .err:not([hidden])'); await f.fill('60'); await page.locator('dialog .bt.p').click(); await page.waitForFunction(() => /60%/.test(document.getElementById('main').innerText)); check('limits saved', true);
  await page.evaluate(() => { location.hash = 'security'; }); await page.waitForFunction(() => /Changed the alert limits/.test(document.getElementById('main').innerText)); check('actions: no errors', !errors.length, errors.join()); await ctx.close(); }

// Missing, hostile, out of date and signed out.
{ const e = world({ env: { CF_API_TOKEN: '', SUPABASE_MONITOR_KEY: '', BANKS: undefined, REWARDS: undefined, CC_PUSH: undefined, CC_REMINDER: undefined } }); e.now = NOW; await collect(e.env, { now: NOW, fetcher: e.fetcher }); const s2 = await serve(e), { page, errors, ctx } = await open(s2, 390, 'dark');
  for (const p of PAGES) { await page.evaluate((h) => { location.hash = h; }, p); await page.waitForTimeout(80); const t = await page.locator('#main').innerText(); check(`not set up, ${p}: claims nothing`, !/Healthy|All clear|Answering\b.*rewards|undefined|NaN/.test(p === 'security' ? t.replace(/All clear/, '') : t), t.slice(0, 200)); }
  await page.evaluate(() => { location.hash = 'overview'; }); check('not set up: says so', /Not set up yet/.test(await page.locator('#main').innerText())); if (SHOTS) await page.screenshot({ path: `${SHOTS}/empty-390-dark.png` }); check('not set up: no errors', !errors.length, errors.join()); await ctx.close(); s2.stop(); }
{ const x = world({ env: { BANKS: { fetch: async () => Response.json({ banks: [{ ref: 'bank-1', institution: '<img src=x onerror=window.hit=1><b>Bank</b>', state: 'ok' }], runs: [], months: {} }) } } }); x.now = NOW; await collect(x.env, { now: NOW - 5 * 36e5, fetcher: x.fetcher }); const s3 = await serve(x), { page, ctx } = await open(s3, 390, 'dark');
  check('old numbers are marked', /Out of date/.test(await page.locator('#main').innerText())); await page.evaluate(() => { location.hash = 'banks'; }); await page.waitForTimeout(100); check('hostile name shows as text', (await page.locator('#main').innerText()).includes('<img src=x') && !(await page.evaluate(() => window.hit || document.querySelectorAll('#main img').length))); await ctx.close(); s3.stop(); }
{ const { page, ctx } = await open(site, 390, 'dark', { signedIn: false }); check('signed out: only a plain message', /need to sign in/.test(await page.locator('body').innerText()) && !(await page.locator('script').count())); await ctx.close(); }

site.stop(); await browser.close(); console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
