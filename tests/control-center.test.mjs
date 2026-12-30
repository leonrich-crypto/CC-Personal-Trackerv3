// Security and behaviour tests for the Control Center. Everything here is made
// up: fake sign-in keys, fake Cloudflare, fake banks, an in-memory database.
//
//   node --test tests/control-center.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import app from '../control-center/src/index.mjs';
import { collect, readSnaps } from '../control-center/src/collect.mjs';
import { findAlerts, lastDue, spend } from '../control-center/src/alerts.mjs';
import { redact, pick } from '../control-center/src/redact.mjs';
import { DEFAULT_LIMITS, KEEP } from '../control-center/src/registry.mjs';
import { SOURCES } from '../rewards-agent/worker.mjs';
import bridge from '../plaid-bridge.js';
import { AUD, ME, NOW, PLANTED, SITE, TEAM, cloud, enc, other, pass, world } from './control-center.world.mjs';

const everything = (db) => JSON.stringify(['snapshots', 'checks', 'daily', 'runs', 'logs', 'audit', 'refusals', 'alerts', 'settings', 'limits', 'tokens'].map((t) => db.raw.prepare(`SELECT * FROM ${t}`).all()));
const API = ['/api/state', '/api/history', '/api/runs', '/api/logs', '/api/security', '/api/token?action=run'];

// ---- Sign-in ----
test('nothing opens without a valid sign-in', async () => {
  const w = world(), t = NOW / 1000;
  const bad = { 'no pass': null, 'not a pass': 'abc', 'signed by someone else': await pass({}, {}, other.privateKey), 'other app': await pass({ aud: ['c'.repeat(64)] }), 'other team': await pass({ iss: 'https://evil.cloudflareaccess.com' }), expired: await pass({ exp: t - 1 }), 'not started': await pass({ nbf: t + 600 }), 'other person': await pass({ email: 'someone@else.example' }), 'no person (service key)': await pass({ email: undefined }), 'unknown key': await pass({}, { kid: 'k9' }), 'no expiry': await pass({ exp: undefined }) };
  const good = await pass(), [h, b] = good.split('.');
  bad['algorithm none'] = `${enc({ alg: 'none', kid: 'k1' })}.${b}.`;
  bad['HS256 swap'] = `${enc({ alg: 'HS256', kid: 'k1' })}.${b}.${good.split('.')[2]}`;
  bad['edited after signing'] = `${h}.${enc({ iss: TEAM, aud: [AUD], email: ME, sub: 'x', exp: t + 9999999 })}.${good.split('.')[2]}`;
  for (const [name, jwt] of Object.entries(bad)) for (const path of ['/', '/app.js', '/anything', ...API]) {
    const r = await w.call(path, { jwt }); assert.ok([401, 403].includes(r.status), `${name} ${path}`);
    assert.ok(!/<html|snaps|token/i.test(await r.text()), name);
  }
  assert.equal((await w.post('run', {}, { token: 'f'.repeat(48), jwt: null })).status, 401);
  assert.equal(w.fetcher.calls.filter((c) => !c.url.includes('/certs')).length, 0);
  assert.equal((await w.call('/')).status, 200);
});
test('fails closed when sign-in is not set up, or its keys cannot be read', async () => {
  for (const env of [{ TEAM_DOMAIN: '' }, { POLICY_AUD: '' }, { ALLOWED_EMAIL: '' }, { TEAM_DOMAIN: 'https://evil.example' }, { TEAM_DOMAIN: 'http://example.cloudflareaccess.com' }]) assert.equal((await world({ env }).call('/')).status, 403);
  assert.equal((await world({ cloud: { '/certs': 500 } }).call('/')).status, 403);
  assert.equal((await world({ cloud: { '/certs': Error('down') } }).call('/api/state')).status, 401);
});
test('repeated refusals are counted without addresses, and raise an alert', async () => {
  const w = world(), t = NOW + 600000; // its own minute: the flood cap is shared by a whole running copy
  for (let i = 0; i < 7; i++) await w.call('/', { jwt: null, now: t, headers: { 'CF-Connecting-IP': '203.0.113.9' } });
  assert.deepEqual({ ...w.env.DB.raw.prepare('SELECT reason, n FROM refusals').get() }, { reason: 'no-pass', n: 7 });
  await collect(w.env, { now: t, fetcher: w.fetcher });
  const s = await (await w.call('/api/state')).json(); assert.ok(s.alerts.some((a) => /without a valid sign-in/.test(a.title)));
  assert.ok(!everything(w.env.DB).includes('203.0.113.9'));
  for (let i = 0; i < 60; i++) await w.call('/', { jwt: null, now: t });
  assert.ok(w.env.DB.raw.prepare('SELECT SUM(n) n FROM refusals').get().n <= 30, 'a flood is capped');
});

// ---- Private data ----
test('no secret, balance, email or transaction is stored or shown', async () => {
  const w = world(); await collect(w.env, { now: NOW, fetcher: w.fetcher, force: true }); await w.post('run');
  let shown = everything(w.env.DB);
  for (const p of API) shown += await (await w.call(p)).text();
  for (const secret of [...PLANTED, 'item-SECRET', 'PRIVATE-REASONING']) assert.ok(!shown.includes(secret), `found ${secret}`);
  assert.ok(shown.includes('Example Bank A') && shown.includes('Winter stay bonus'));
  for (const c of w.fetcher.calls) { // each key goes to its own service only
    const s = JSON.stringify(c);
    if (s.includes(PLANTED[1])) assert.ok(c.url.startsWith('https://api.cloudflare.com/client/v4/'));
    if (s.includes(PLANTED[2])) assert.ok(c.url.startsWith('https://abc.supabase.co/'));
    assert.ok(c.method === 'GET' || /graphql$|control_center_summary$/.test(c.url), `only reads: ${c.method} ${c.url}`);
  }
});
test('page files hold no credentials, no inline code, and no HTML built from data', () => {
  const dir = new URL('../control-center/public/', import.meta.url), files = fs.readdirSync(dir), all = files.map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join('\n');
  assert.ok(!/(CF_API_TOKEN|MONITOR_KEY|APP_SECRET|SUPABASE|PLAID_|Bearer |workers\.dev|supabase\.co)/.test(all));
  const js = fs.readFileSync(new URL('app.js', dir), 'utf8'), html = fs.readFileSync(new URL('index.html', dir), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|DOMParser/.test(js));
  assert.ok(!/<style|<script(?![^>]*\ssrc=)|\sstyle=|\son\w+=|https?:/i.test(html));
  assert.ok(!/Math\.random|sample data|mockup/i.test(js), 'no made-up numbers');
});
test('log cleaning', () => {
  const cases = { 'mail bob@x.com from 10.2.3.4': 'mail [email removed] from [address removed]', 'Authorization: Bearer abc123def456': null, 'access-production-1234-abcd failed': '[token removed] failed', 'paid $1,234.56 today': 'paid [amount removed] today', 'balance 193.16': 'balance [amount removed]', 'Visa ••4321': 'Visa [account removed]', '4111 1111 1111 1111': '[number removed]', 'open https://x.com/cb?code=abc now': 'open https://x.com/cb now', 'took 12.55 s, 1,204 rows': 'took 12.55 s, 1,204 rows', 'run-7f3a11bc at 12:47:59': 'run-7f3a11bc at 12:47:59' };
  for (const [a, b] of Object.entries(cases)) b === null ? assert.ok(!redact(a).includes('abc123def456')) : assert.equal(redact(a), b);
  for (const s of PLANTED.filter((x) => !['Fake Coffee Shop', '4321.09', 'FAKE_CLIENT_ID_VALUE'].includes(x) && !x.startsWith('fakecode'))) assert.ok(!redact(`x ${s} y`).includes(s), s);
  assert.equal(redact('a\r\nINFO forged line\u0000').includes('\n'), false); assert.equal(redact('x'.repeat(9000)).length, 300);
  assert.deepEqual(pick({ a: 1, b: { c: 1 }, d: 'x', e: 'no' }, ['a', 'b', 'd']), { a: 1, d: 'x' });
});
test('every answer is protected, and errors say nothing about the inside', async () => {
  const w = world();
  const r = await app.fetch(new Request(SITE + '/'), w.env); assert.equal(r.status, 403);
  const csp = r.headers.get('content-security-policy'); assert.match(csp, /default-src 'none'/); assert.match(csp, /frame-ancestors 'none'/); assert.ok(!/unsafe|\*/.test(csp));
  assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('access-control-allow-origin'), null);
  w.env.DB.raw.exec('DROP TABLE runs'); const e = await w.call('/api/runs'); assert.equal(e.status, 500); assert.ok(!/no such table|SELECT/i.test(await e.text()));
  for (const p of ['/schema.sql', '/src/index.mjs', '/..%2fsrc/index.mjs', '/index.html', '/api/nope']) assert.equal((await w.call(p)).status, 404, p);
});

// ---- Actions ----
test('manual run: needs the page, a fresh token and a sign-in, then leaves a full trail', async () => {
  const w = world();
  assert.equal((await w.call('/api/do/run')).status, 404, 'a link cannot start it');
  assert.equal((await w.post('run', {}, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await w.post('run', {}, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await w.post('run', {}, { headers: { 'Content-Type': 'text/plain' } })).status, 403);
  assert.equal((await w.post('run', {}, { token: '' })).status, 403);
  const { token: pauseToken } = await (await w.call('/api/token?action=pause')).json();
  assert.equal((await w.post('run', {}, { token: pauseToken })).status, 403, 'a token for one action does not fit another');
  const { token: old } = await (await w.call('/api/token?action=run')).json();
  assert.equal((await w.post('run', {}, { token: old, now: NOW + 301000 })).status, 403, 'expired token');
  assert.equal(w.agentKv.m.size, 0, 'nothing ran');
  assert.equal(w.env.DB.raw.prepare('SELECT COUNT(*) n FROM audit').get().n, 0);

  const { token } = await (await w.call('/api/token?action=run')).json();
  const r = await (await w.post('run', { source: 'hyatt' }, { token })).json(); assert.equal(r.ok, true); assert.equal(r.verified, 1);
  assert.equal((await w.post('run', { source: 'hyatt' }, { token })).status, 403, 'a token works once');
  const run = (await (await w.call('/api/runs')).json()).runs.find((x) => x.id === r.run);
  assert.deepEqual(run.data.steps.map((s) => s.name), ['started', 'page-request', 'page-response', 'page-trimmed', 'model-request', 'model-response', 'verified', 'saved']);
  assert.equal(run.data.tokens_in, 1700); assert.equal(run.data.neurons, 21.4); assert.equal(run.data.trigger, 'manual');
  const audit = w.env.DB.raw.prepare('SELECT action, result, cid FROM audit ORDER BY id').all(); assert.deepEqual(audit.map((a) => a.result), ['asked', 'worked']);
  assert.equal(run.data.cid, audit[0].cid, 'one id links the click, the audit log and the run');

  const again = await w.post('run', { source: 'hyatt' }); assert.equal(again.status, 429); assert.match((await again.json()).message, /cooldown/i);
  assert.equal((await w.post('run', { source: 'https://evil.example' })).status, 400);
  assert.equal((await w.post('run', { source: 'not-listed' })).status, 502);
});
test('if the audit log cannot be written, nothing runs', async () => {
  const w = world(); const { token } = await (await w.call('/api/token?action=run')).json(); w.env.DB.raw.exec('DROP TABLE audit');
  assert.equal((await w.post('run', {}, { token })).status, 500); assert.equal(w.agentKv.m.size, 0);
});
test('pause, resume, and hourly scans respect it', async () => {
  const w = world(), agent = (await import('../rewards-agent/worker.mjs')).default;
  assert.equal((await (await w.post('pause')).json()).paused, true); assert.ok(w.agentKv.m.has('paused-v1'));
  await agent.scheduled({ scheduledTime: NOW }, w.agentEnv); assert.ok(!w.agentKv.m.has('public-offers-v1'), 'paused: no scan');
  assert.equal((await readSnaps(w.env.DB)).rewards.data.paused, true);
  assert.equal((await (await w.post('resume')).json()).paused, false); assert.ok(!w.agentKv.m.has('paused-v1'));
});
test('request limits', async () => {
  const w = world(); let last; for (let i = 0; i < 181; i++) last = await w.call('/api/logs'); assert.equal(last.status, 429);
  const later = NOW + 120000; for (let i = 0; i < 20; i++) await w.post('pause', {}, { now: later + i * 6000 }); assert.equal((await w.post('pause', {}, { now: later + 130000 })).status, 429);
});
test('there is no way to delete, deploy, disconnect or move money', async () => {
  const w = world(); for (const a of ['delete', 'deploy', 'disconnect', 'sync', 'pay', 'secrets', '../run', 'run/../../x']) assert.ok([400, 404].includes((await w.call(`/api/token?action=${encodeURIComponent(a)}`)).status));
  for (const m of ['POST', 'PUT', 'DELETE']) assert.equal((await w.env.BANKS.fetch('https://banks.internal/health', { method: m })).status, 404);
  for (const p of ['/disconnect?item_id=x', '/sync-balances', '/connections', '/exchange-public-token']) assert.equal((await w.env.BANKS.fetch('https://banks.internal' + p)).status, 404);
  const src = fs.readdirSync(new URL('../control-center/src/adapters/', import.meta.url)).map((f) => fs.readFileSync(new URL(`../control-center/src/adapters/${f}`, import.meta.url), 'utf8')).join(''); assert.ok(!/['"](PUT|DELETE|PATCH)['"]/.test(src));
});
test('hostile text stays text', async () => {
  const nasty = `<img src=x onerror=alert(1)>'); DROP TABLE logs;--`, w = world({ env: { BANKS: { fetch: async () => Response.json({ banks: [{ ref: nasty, institution: nasty, state: nasty, lastGoodSync: nasty }], runs: [{ id: nasty, at: nasty }], months: { [nasty]: { calls: 1 } } }) } } });
  await collect(w.env, { now: NOW, fetcher: w.fetcher }); const b = (await readSnaps(w.env.DB)).banks.data;
  assert.equal(b.banks[0].institution.slice(0, 4), '<img'); assert.equal(b.banks[0].state, 'not-measured'); assert.deepEqual(b.months, {});
  for (const q of ["1' OR 1=1", '-1; DROP TABLE logs', 'NaN']) assert.equal((await w.call(`/api/logs?before=${encodeURIComponent(q)}&show=${encodeURIComponent(q)}`)).status, 200);
  assert.ok(w.env.DB.raw.prepare('SELECT COUNT(*) n FROM logs').get().n > 0);
});

// ---- Failed services ----
test('a failed service keeps its last good numbers, says so, and does not stop the others', async () => {
  const w = world(); await collect(w.env, { now: NOW, fetcher: w.fetcher, force: true });
  const down = cloud({ '/graphql': 403, 'supabase.co': Error('down') });
  for (let i = 1; i <= 2; i++) await collect(w.env, { now: NOW + i * 900000, fetcher: down, force: true });
  const s = await readSnaps(w.env.DB); assert.equal(s.cloudflare.error, 'key-refused'); assert.equal(s.cloudflare.good_at, NOW); assert.equal(s.cloudflare.fails, 2); assert.equal(s.cloudflare.data.workers['plaid-bridge'].requests, 40);
  assert.equal(s.supabase.error, 'failed'); assert.equal(s.rewards.error, null); assert.equal(s.setup.error, null);
  const titles = w.env.DB.raw.prepare('SELECT title FROM alerts').all().map((a) => a.title); assert.ok(titles.includes("Cloudflare can't be read") && titles.includes("Supabase can't be read"));
  await collect(w.env, { now: NOW + 2700000, fetcher: w.fetcher, force: true }); assert.ok(!w.env.DB.raw.prepare('SELECT title FROM alerts').all().some((a) => /can't be read/.test(a.title)));
  assert.ok(w.env.DB.raw.prepare("SELECT COUNT(*) n FROM logs WHERE message LIKE 'Resolved:%'").get().n >= 2);
});
test('nothing set up yet reads as missing, never as healthy or zero', async () => {
  const w = world({ env: { CF_API_TOKEN: '', SUPABASE_MONITOR_KEY: '', BANKS: undefined, REWARDS: undefined, CC_PUSH: undefined, CC_REMINDER: undefined } });
  await collect(w.env, { now: NOW, fetcher: w.fetcher }); const s = await readSnaps(w.env.DB);
  for (const k of ['cloudflare', 'setup', 'supabase', 'banks', 'rewards']) { assert.equal(s[k].error, 'not-set-up'); assert.equal(s[k].data, null); assert.equal(s[k].good_at, null); }
  assert.deepEqual(s.uptime.data.map((x) => x.service), ['tracker-site']); assert.equal(w.env.DB.raw.prepare('SELECT COUNT(*) n FROM daily').get().n, 0);
  assert.equal((await w.post('run')).status, 503);
});
test('only what is due is checked again', async () => {
  const w = world(); await collect(w.env, { now: NOW, fetcher: w.fetcher }); const r = await collect(w.env, { now: NOW + 900000, fetcher: w.fetcher });
  assert.ok(r.checked.includes('cloudflare') && !r.checked.includes('setup')); assert.deepEqual((await collect(w.env, { now: NOW + 960000, fetcher: w.fetcher })).checked, []);
});
test('old records are removed on schedule', async () => {
  const w = world(), db = w.env.DB.raw, old = NOW - 91 * 86400000;
  db.exec(`INSERT INTO logs (at, level, service, kind, message) VALUES (${NOW - KEEP.logs - 1}, 'info', 'x', 'x', 'old'), (${NOW - KEEP.logs + 9e6}, 'info', 'x', 'x', 'recent'); INSERT INTO audit (at, actor, action, result) VALUES (${old}, 'x', 'x', 'x'); INSERT INTO daily VALUES ('2025-10-01', 'x', 'x', 1), ('2026-01-01', 'x', 'x', 1)`);
  await collect(w.env, { now: NOW, fetcher: w.fetcher });
  assert.deepEqual(db.prepare("SELECT message FROM logs WHERE service = 'x'").all().map((r) => r.message), ['recent']); assert.equal(db.prepare('SELECT COUNT(*) n FROM audit').get().n, 0); assert.equal(db.prepare("SELECT COUNT(*) n FROM daily WHERE service = 'x'").get().n, 1);
});

// ---- Limits and alerts ----
const facts = (o = {}) => ({ snaps: {}, days: [], runs: [], refusals: 0, limits: DEFAULT_LIMITS, now: NOW, ...o });
const today = (service, metric, value) => ({ day: '2026-12-29', service, metric, value });
test('quota alerts at the chosen level, spikes, and spend', () => {
  const keys = (o) => findAlerts(facts(o)).map((a) => `${a.key}:${a.level}`);
  assert.deepEqual(keys({ days: [today('ai', 'neurons', 7499)] }), []);
  assert.deepEqual(keys({ days: [today('ai', 'neurons', 7500)] }), ['quota:ai.neurons:warn']);
  assert.deepEqual(keys({ days: [today('ai', 'neurons', 9500)] }), ['quota:ai.neurons:bad']);
  assert.deepEqual(keys({ days: [today('ai', 'neurons', 5000)], limits: { ...DEFAULT_LIMITS, quotaPct: 50 } }), ['quota:ai.neurons:warn']);
  const usual = Array.from({ length: 10 }, (_, i) => ({ day: `2026-12-${18 + i}`, service: 'kv', metric: 'write', value: 60 }));
  assert.deepEqual(keys({ days: [...usual, today('kv', 'write', 170)] }), []); assert.deepEqual(keys({ days: [...usual, today('kv', 'write', 200)] }), ['spike:kv.write:warn']);
  assert.deepEqual(keys({ days: [...usual.slice(0, 5), today('kv', 'write', 200)] }), [], 'too little history to judge');
  assert.equal(spend({ 'ai.neurons': 10000 }), 0); assert.equal(spend({ 'ai.neurons': 20000 }), 0.11); assert.ok(keys({ days: [today('ai', 'neurons', 20000)] }).includes('spend:bad'));
});
test('missed and failed runs, open tables, missing settings, banks', async () => {
  assert.equal(new Date(lastDue('47 12 * * *', NOW)).toISOString(), '2026-12-29T12:47:00.000Z'); assert.equal(new Date(lastDue('*/15 * * * *', NOW)).toISOString(), '2026-12-29T15:30:00.000Z');
  const w = world(); await collect(w.env, { now: NOW, fetcher: w.fetcher, force: true });
  const titles = () => w.env.DB.raw.prepare('SELECT title FROM alerts').all().map((a) => a.title);
  assert.deepEqual(titles().sort(), ['Example Bank B wants you to sign in again', 'plaid-bridge keeps a credential as plain text']);
  const snaps = await readSnaps(w.env.DB); snaps.cloudflare.data.jobs = snaps.cloudflare.data.jobs.filter((j) => j.w !== 'cc-reminder'); snaps.cloudflare.data.jobs[0].ok = false;
  snaps.supabase.data.tables.push({ name: 'open_table', exposed: true, rls: true, policies: [{ open: true }] }, { name: 'bare_table', exposed: true, rls: false, policies: [] }, { name: 'hidden', exposed: false, rls: false, policies: [] }); snaps.setup.data.workers['cc-push'].missing = ['PUSH_KV'];
  const k = findAlerts(facts({ snaps, runs: [1, 2, 3].map((i) => ({ service: 'rewards-agent', at: NOW - i, status: 'failed' })) })).map((a) => a.key);
  for (const x of ['missed:cc-reminder', 'job:plaid-bridge', 'table:open_table', 'table:bare_table', 'missing:cc-push', 'agent:rewards']) assert.ok(k.includes(x), x); assert.ok(!k.includes('table:hidden'));
});
test('changing limits is checked and logged', async () => {
  const w = world(); for (const limits of [{ quotaPct: 0, spikeTimes: 3, spendUsd: 0 }, { quotaPct: '75', spikeTimes: 3, spendUsd: 0 }, {}, null]) assert.equal((await w.post('limits', { limits })).status, 400);
  assert.equal((await w.post('limits', { limits: { quotaPct: 60, spikeTimes: 4, spendUsd: 1, extra: 'x' } })).status, 200);
  assert.deepEqual((await (await w.call('/api/state')).json()).limits, { quotaPct: 60, spikeTimes: 4, spendUsd: 1 }); assert.equal(w.env.DB.raw.prepare("SELECT result FROM audit WHERE action = 'limits' ORDER BY id DESC").get().result, 'saved');
});

// ---- The private doors ----
test('the doors are not on the public addresses', async () => {
  const w = world(), agent = (await import('../rewards-agent/worker.mjs')).default, u = 'https://rewards-agent.example.workers.dev';
  for (const p of ['/status', '/run', '/pause', '/resume']) for (const method of ['GET', 'POST']) assert.ok([404, 405].includes((await agent.fetch(new Request(u + p, { method }), w.agentEnv)).status));
  assert.equal((await bridge.fetch(new Request('https://plaid-bridge.example.workers.dev/health'), { APP_SECRET: 'x', PLAID_TOKENS: w.banksKv })).status, 401);
});
test('agent run records: a failed model, one retry, no page text, a short history', async () => {
  const w = world(); w.agentEnv.AI.run = async () => { throw Error('5028: 410 model was deprecated for account FAKE'); };
  const r = await (await w.post('run', { source: 'hyatt' })).json(); assert.equal(r.ok, false); assert.equal(r.problem, 'model-failed');
  const stored = JSON.parse(w.agentKv.m.get('runs-v1')); assert.equal(stored[0].steps.find((s) => s.name === 'model-response').status, 410); assert.ok(!JSON.stringify(stored).includes('FAKE') && !JSON.stringify(stored).includes('Register before arrival'));
  const { scanOne } = await import('../rewards-agent/worker.mjs'); let n = 0;
  await scanOne(w.agentEnv, SOURCES[1], new Date(NOW), async (u) => (String(u).includes('github.io') ? new Response('', { status: 404 }) : (String(u) === SOURCES[1].url && n++, new Response('', { status: 503 })))); assert.equal(n, 2);
  const [run] = JSON.parse(w.agentKv.m.get('runs-v1')); assert.equal(run.retries, 1); assert.equal(run.problem, 'page-unavailable');
  for (let i = 0; i < 40; i++) await scanOne(w.agentEnv, SOURCES[2], new Date(NOW), async () => new Response('', { status: 403 })); assert.equal(JSON.parse(w.agentKv.m.get('runs-v1')).length, 30);
});
test('bank health says only what is known', async () => {
  const w = world(), get = async () => (await w.env.BANKS.fetch('https://banks.internal/health')).json(); let h = await get();
  assert.deepEqual(h.banks.map((b) => [b.ref, b.state, b.balances, b.transactions]), [['bank-1', 'ok', 'ok', 'ok'], ['bank-2', 'sign-in', 'stopped', 'error']]);
  assert.equal(h.webhooks, 'not-used'); for (const s of PLANTED) assert.ok(!JSON.stringify(h).includes(s), s); assert.ok(!JSON.stringify(h).includes('item-SECRET'));
  w.banksKv.m.delete('sync-health'); h = await get(); assert.equal(h.banks[0].state, 'not-measured'); assert.equal(h.banks[0].balances, 'not-measured');
});
