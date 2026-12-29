// Control Center: a private page that watches the tracker's services.
// Every request, including the page itself, needs a valid Cloudflare Access sign-in.
import { signedIn } from './auth.mjs';
import { audit, json, newToken, protect, refused, sameSite, under, useToken } from './guard.mjs';
import { collect, newId, readLimits, readSnaps, writeLogs } from './collect.mjs';
import { CPU_GUIDE_MS, KEEP, LIMIT_RANGES, QUOTAS, WORKERS } from './registry.mjs';
import { code } from './redact.mjs';

const FILES = new Set(['/', '/app.js', '/style.css', '/icon.svg']);
const ACTIONS = new Set(['run', 'pause', 'resume', 'limits', 'refresh']);
const D = 86400000;

async function body(request) {
  const raw = await request.text();
  if (raw.length > 2000) return null;
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}

async function read(path, url, env, who, now) {
  const db = env.DB;
  if (path === '/api/state') {
    const [snaps, alerts, limits] = await Promise.all([readSnaps(db), db.prepare('SELECT key, level, title, detail, page, opened_at FROM alerts ORDER BY level, opened_at').all(), readLimits(db)]);
    return json({ now, until: who.until, snaps, alerts: alerts.results, limits, ranges: LIMIT_RANGES, quotas: QUOTAS, cpuGuide: CPU_GUIDE_MS, keep: KEEP,
      registry: Object.fromEntries(Object.entries(WORKERS).map(([k, w]) => [k, { label: w.label, crons: w.crons }])) });
  }
  if (path === '/api/history') return json({ days: (await db.prepare('SELECT day, service, metric, value FROM daily WHERE day >= ?1 ORDER BY day').bind(new Date(now - 62 * D).toISOString().slice(0, 10)).all()).results });
  if (path === '/api/runs') {
    const { results } = await db.prepare('SELECT id, service, at, status, ms, data FROM runs ORDER BY at DESC LIMIT 80').all();
    return json({ runs: results.map((r) => ({ ...r, data: JSON.parse(r.data) })) });
  }
  if (path === '/api/logs') {
    const kind = url.searchParams.get('show'), before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
    const where = kind === 'errors' ? "AND level IN ('error', 'warn')" : kind === 'security' ? "AND kind = 'security'" : '';
    return json({ logs: (await db.prepare(`SELECT id, at, level, service, kind, message, cid FROM logs WHERE id < ?1 ${where} ORDER BY id DESC LIMIT 100`).bind(before).all()).results });
  }
  if (path === '/api/security') {
    const [a, r] = await Promise.all([db.prepare('SELECT at, actor, action, detail, result, cid FROM audit ORDER BY id DESC LIMIT 60').all(), db.prepare('SELECT hour, reason, n FROM refusals WHERE hour >= ?1 ORDER BY hour DESC LIMIT 100').bind(Math.floor((now - 7 * D) / 3600000)).all()]);
    return json({ audit: a.results, refusals: r.results });
  }
  if (path === '/api/token') {
    const action = url.searchParams.get('action');
    if (!ACTIONS.has(action)) return json({ error: 'unknown-action' }, 400);
    return json({ token: await newToken(db, who.actor, action, now) });
  }
  return json({ error: 'not-found' }, 404);
}

function goodLimits(v) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(LIMIT_RANGES)) {
    if (typeof v?.[k] !== 'number' || !Number.isFinite(v[k]) || v[k] < lo || v[k] > hi) return null;
    out[k] = Math.round(v[k] * 100) / 100;
  }
  return out;
}

async function act(path, request, env, who, now, cid, fetcher) {
  const db = env.DB, action = path.slice('/api/do/'.length);
  if (!ACTIONS.has(action)) return json({ error: 'not-found' }, 404);
  if (!sameSite(request)) { await refused(db, 'other-site', now); return json({ error: 'other-site' }, 403); }
  const input = await body(request);
  if (!input) return json({ error: 'bad-request' }, 400);
  if (!(await useToken(db, input.token, who.actor, action, now))) { await refused(db, 'bad-token', now); return json({ error: 'expired', message: 'That took too long. Try again.' }, 403); }

  if (action === 'refresh') {
    if (!(await under(db, 'refresh', 1, 120, now))) return json({ ok: true, skipped: true });
    return json({ ok: true, ...(await collect(env, { now, fetcher, cid, force: true })) });
  }
  if (!(await under(db, `do:${who.actor}`, 20, 3600, now))) return json({ error: 'slow-down', message: 'Too many changes this hour. Try again later.' }, 429);

  let detail = '';
  const limits = action === 'limits' ? goodLimits(input.limits) : null;
  if (action === 'limits') { if (!limits) return json({ error: 'bad-limits', message: 'One of the numbers is out of range.' }, 400); detail = JSON.stringify(limits); }
  if (action === 'run' && input.source !== undefined && !/^[a-z-]{2,30}$/.test(input.source)) return json({ error: 'bad-request' }, 400);
  if (action === 'run') detail = `source ${input.source || 'auto'}`;

  // The log entry comes first: if it can't be written, nothing is done.
  await audit(db, { actor: who.actor, action, detail, result: 'asked', cid }, now);
  const done = async (result, res) => { await audit(db, { actor: who.actor, action, detail, result, cid }, Date.now()); return res; };

  if (action === 'limits') {
    await db.prepare("INSERT INTO settings (key, value) VALUES ('limits', ?1) ON CONFLICT(key) DO UPDATE SET value = ?1").bind(JSON.stringify(limits)).run();
    await collect(env, { now, fetcher, cid, only: [] });
    return done('saved', json({ ok: true, limits }));
  }
  if (!env.REWARDS) return done('failed', json({ error: 'not-set-up', message: 'The Rewards Agent is not connected yet.' }, 503));
  let r = null, answer = {};
  try {
    r = await env.REWARDS.fetch(`https://agent.internal/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-correlation-id': cid }, body: JSON.stringify(action === 'run' ? { source: input.source || 'auto' } : {}) });
    answer = await r.json();
  } catch { /* handled below */ }
  await collect(env, { now, fetcher, cid, only: ['rewards'] }).catch(() => {});
  if (r?.status === 429) return done('wait', json({ error: 'wait', message: String(answer.message || 'Try again in a few minutes.').slice(0, 160) }, 429));
  if (!r?.ok) return done('failed', json({ error: 'agent-unavailable', message: 'The Rewards Agent did not answer.' }, 502));
  if (action !== 'run') return done('done', json({ ok: true, paused: !!answer.paused }));
  return done(answer.ok ? 'worked' : 'failed', json({ ok: !!answer.ok, run: code(answer.run_id, null), program: String(answer.program || '').slice(0, 60), verified: Number(answer.verified) || 0, problem: answer.problem ? code(answer.problem) : null }));
}

export async function handle(request, env, { now = Date.now(), fetcher = fetch } = {}) {
  const url = new URL(request.url), path = url.pathname, cid = newId('q');
  const who = await signedIn(request, env, now, fetcher);
  if (!who.ok) {
    if (env.DB) await refused(env.DB, who.reason, now);
    const text = who.reason === 'not-set-up' ? 'Sign-in is not set up yet. Nothing can be opened until it is.' : 'You need to sign in to open this.';
    return path.startsWith('/api/') ? json({ error: 'signed-out' }, 401) : new Response(text, { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (!path.startsWith('/api/')) {
    if (request.method !== 'GET' || !FILES.has(path)) return new Response('Not found', { status: 404 });
    return env.ASSETS.fetch(new Request(url.origin + path));
  }
  try {
    if (!(await under(env.DB, `read:${who.actor}`, 180, 60, now))) return json({ error: 'slow-down', message: 'Too many requests. Wait a minute.' }, 429);
    if (path.startsWith('/api/do/')) return request.method === 'POST' ? await act(path, request, env, who, now, cid, fetcher) : json({ error: 'not-found' }, 404);
    return request.method === 'GET' ? await read(path, url, env, who, now) : json({ error: 'not-found' }, 404);
  } catch {
    // Details stay out of the answer. The code is enough to find the log line.
    try { await writeLogs(env.DB, [{ level: 'error', service: 'control-center', kind: 'request', message: 'A request failed' }], now, cid).run(); } catch { /* database is down */ }
    return json({ error: 'failed', message: 'Something went wrong.', cid }, 500);
  }
}

export default {
  async fetch(request, env) { return protect(await handle(request, env)); },
  async scheduled(event, env, ctx) { ctx.waitUntil(collect(env, { now: event.scheduledTime || Date.now() })); }
};
