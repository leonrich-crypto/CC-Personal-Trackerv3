// Runs the adapters, saves what they found, and works out alerts.
// The page only reads what is saved here, so opening it costs nothing.
import cloudflare from './adapters/cloudflare.mjs';
import setup from './adapters/setup.mjs';
import rewards from './adapters/rewards.mjs';
import banks from './adapters/banks.mjs';
import supabase from './adapters/supabase.mjs';
import uptime from './adapters/uptime.mjs';
import { findAlerts } from './alerts.mjs';
import { code, redact } from './redact.mjs';
import { DEFAULT_LIMITS, KEEP } from './registry.mjs';

export const ADAPTERS = [cloudflare, setup, rewards, banks, supabase, uptime];
const D = 86400000, day = (t) => new Date(t).toISOString().slice(0, 10);
export const newId = (kind) => `${kind}-${crypto.randomUUID().slice(0, 8)}`;

export async function readLimits(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'limits'").first();
  try { return { ...DEFAULT_LIMITS, ...JSON.parse(row?.value || '{}') }; } catch { return { ...DEFAULT_LIMITS }; }
}
export async function readSnaps(db) {
  const { results } = await db.prepare('SELECT adapter, at, good_at, ms, error, fails, data FROM snapshots').all();
  const out = {};
  for (const a of ADAPTERS) {
    const r = results.find((x) => x.adapter === a.id);
    let data = null; try { data = r?.data ? JSON.parse(r.data) : null; } catch { /* treated as missing */ }
    out[a.id] = { id: a.id, label: a.label, every: a.every, at: r?.at ?? null, good_at: r?.good_at ?? null, ms: r?.ms ?? null, error: r?.error ?? null, fails: r?.fails ?? 0, data };
  }
  const up = results.find((x) => x.adapter === 'uptime-summary');
  try { out.uptime.data = up ? JSON.parse(up.data) : null; } catch { /* missing */ }
  return out;
}

export async function collect(env, { now = Date.now(), fetcher = fetch, only = null, force = false, cid = newId('c') } = {}) {
  const db = env.DB, before = await readSnaps(db);
  const due = ADAPTERS.filter((a) => (only ? only.includes(a.id) : force || !before[a.id].at || now - before[a.id].at >= a.every * 60000 - 5 * 60000));
  const logs = [], checks = [], snaps = [], runs = [], daily = [];
  await Promise.all(due.map(async (a) => {
    const t = Date.now(), was = before[a.id];
    const save = (error, data) => {
      const ms = Date.now() - t;
      snaps.push({ a: a.id, at: now, good: error ? was.good_at : now, ms, error, fails: !error || error === 'not-set-up' ? 0 : was.fails + 1, data: JSON.stringify(data ?? was.data ?? null) });
      if (error && error !== was.error) logs.push({ level: error === 'not-set-up' ? 'info' : 'error', service: a.service || 'control-center', kind: 'collect', message: error === 'not-set-up' ? `${a.label}: not set up yet` : `${a.label} could not be read (${error})` });
      if (!error && was.error) logs.push({ level: 'info', service: a.service || 'control-center', kind: 'collect', message: `${a.label} can be read again` });
      if (a.service && error !== 'not-set-up') checks.push({ service: a.service, ok: !error, ms });
    };
    if (!a.ready(env)) return save('not-set-up');
    try {
      const r = await a.read(env, { now, fetcher, cid });
      save(null, r.data); checks.push(...(r.checks || [])); runs.push(...(r.runs || []));
      // Older days are settled, so rewrite them once a day only.
      const all = !was.good_at || day(was.good_at) !== day(now);
      for (const x of r.daily || []) if (!x.day || all || x.day >= day(now - D)) daily.push({ ...x, day: x.day || day(now) });
    } catch (e) { save(code(e?.code, e?.name === 'TimeoutError' ? 'timed-out' : 'failed')); }
  }));

  const put = [], json = (rows) => JSON.stringify(rows);
  if (snaps.length) put.push(db.prepare("INSERT INTO snapshots (adapter, at, good_at, ms, error, fails, data) SELECT value->>'$.a', value->>'$.at', value->>'$.good', value->>'$.ms', value->>'$.error', value->>'$.fails', value->>'$.data' FROM json_each(?1) WHERE true ON CONFLICT(adapter) DO UPDATE SET at = excluded.at, good_at = excluded.good_at, ms = excluded.ms, error = excluded.error, fails = excluded.fails, data = excluded.data").bind(json(snaps)));
  if (checks.length) put.push(db.prepare("INSERT OR REPLACE INTO checks (at, service, ok, ms) SELECT ?2, value->>'$.service', value->>'$.ok', value->>'$.ms' FROM json_each(?1)").bind(json(checks.map((c) => ({ ...c, ok: c.ok ? 1 : 0 }))), now));
  if (daily.length) put.push(db.prepare("INSERT INTO daily (day, service, metric, value) SELECT value->>'$.day', value->>'$.service', value->>'$.metric', value->>'$.value' FROM json_each(?1) WHERE true ON CONFLICT(day, service, metric) DO UPDATE SET value = excluded.value WHERE value <> excluded.value").bind(json(daily)));
  let fresh = [];
  if (runs.length) {
    const r = await db.prepare("INSERT OR IGNORE INTO runs (id, service, at, status, ms, data) SELECT value->>'$.id', value->>'$.service', value->>'$.at', value->>'$.status', value->>'$.ms', value->>'$.data' FROM json_each(?1) WHERE value->>'$.at' > ?2 RETURNING id").bind(json(runs), now - KEEP.runs).all();
    const ids = new Set(r.results.map((x) => x.id)); fresh = runs.filter((x) => ids.has(x.id));
    for (const x of fresh.slice(0, 40)) logs.push({ at: x.at, level: x.status === 'ok' ? 'info' : x.status === 'partial' ? 'warn' : 'error', service: x.service, kind: 'run', cid: x.id, message: runLine(x) });
    if (fresh.some((x) => x.service === 'plaid-bridge')) put.push(db.prepare("INSERT INTO daily (day, service, metric, value) SELECT date(r.at / 1000, 'unixepoch') d, 'plaid', m.value, SUM(COALESCE(r.data->>('$.' || m.value), 0)) FROM runs r, json_each('[\"calls\",\"failedCalls\",\"received\"]') m WHERE r.service = 'plaid-bridge' AND r.at >= ?1 GROUP BY 1, 3 ON CONFLICT(day, service, metric) DO UPDATE SET value = excluded.value").bind(Date.parse(day(now - D))));
  }
  if (put.length) await db.batch(put);

  const [after, days, lastRuns, up, refusals, open, limits] = await Promise.all([
    readSnaps(db),
    db.prepare('SELECT day, service, metric, value FROM daily WHERE day >= ?1').bind(day(now - 14 * D)).all(),
    db.prepare("SELECT id, service, at, status FROM runs WHERE at >= ?1").bind(now - 3 * D).all(),
    db.prepare('SELECT service, SUM(at >= ?1) n1, SUM(CASE WHEN at >= ?1 THEN ok END) ok1, COUNT(*) n7, SUM(ok) ok7, MIN(at) since, ROUND(AVG(CASE WHEN at >= ?1 AND ok THEN ms END)) ms, MAX(CASE WHEN ok THEN at END) last_ok FROM checks WHERE at >= ?2 GROUP BY service').bind(now - D, now - 7 * D).all(),
    db.prepare('SELECT SUM(n) n FROM refusals WHERE hour >= ?1').bind(Math.floor(now / 3600000) - 1).first(),
    db.prepare('SELECT key, title FROM alerts').all(), readLimits(db)]);
  const alerts = findAlerts({ snaps: after, days: days.results, runs: lastRuns.results, refusals: refusals?.n || 0, limits, now });
  const wasOpen = new Set(open.results.map((x) => x.key)), isOpen = new Set(alerts.map((x) => x.key));
  for (const a of alerts) if (!wasOpen.has(a.key)) logs.push({ level: a.level === 'bad' ? 'error' : 'warn', service: 'control-center', kind: a.page === 'security' ? 'security' : 'alert', message: `Alert: ${a.title}` });
  for (const x of open.results) if (!isOpen.has(x.key)) logs.push({ level: 'info', service: 'control-center', kind: 'alert', message: `Resolved: ${x.title}` });

  const end = [
    db.prepare("INSERT INTO snapshots (adapter, at, good_at, data) VALUES ('uptime-summary', ?1, ?1, ?2) ON CONFLICT(adapter) DO UPDATE SET at = ?1, good_at = ?1, data = ?2").bind(now, json(up.results)),
    db.prepare("INSERT INTO alerts (key, level, title, detail, page, opened_at, seen_at) SELECT value->>'$.key', value->>'$.level', value->>'$.title', value->>'$.detail', value->>'$.page', ?2, ?2 FROM json_each(?1) WHERE true ON CONFLICT(key) DO UPDATE SET level = excluded.level, title = excluded.title, detail = excluded.detail, seen_at = excluded.seen_at").bind(json(alerts), now),
    db.prepare('DELETE FROM alerts WHERE key NOT IN (SELECT value FROM json_each(?1))').bind(json([...isOpen]))];
  if (logs.length) end.push(writeLogs(db, logs, now, cid));
  if (!before.uptime.at || day(before.uptime.at) !== day(now)) end.push(...tidy(db, now));
  await db.batch(end);
  return { cid, checked: due.map((a) => a.id), alerts: alerts.length };
}

const PROBLEM = { 'page-unavailable': 'the page refused the request', 'page-incomplete': 'the page had no readable text', 'page-unreachable': 'the page could not be reached', 'redirect-blocked': 'the page sent us to another site', 'too-many-redirects': 'the page redirected too often', 'model-failed': 'the AI model call failed', 'model-reply-unreadable': "the AI model's reply could not be read", 'supabase-pull': 'the saved data could not be read', 'supabase-push': 'the result could not be saved', 'no-bank': 'no bank is connected' };
function runLine(x) {
  const d = x.data, why = d.problem ? `: ${PROBLEM[d.problem] || d.problem}` : '';
  if (x.service === 'rewards-agent') return x.status === 'ok' ? `${d.program}: ${d.verified ?? 0} verified, ${d.rejected ?? 0} rejected${d.backup ? `, read from ${d.host}` : ''}` : `${d.program} scan failed${why}`;
  return x.status === 'failed' ? `Bank sync failed${why}` : `Bank sync finished, ${d.banks - (d.banksFailed || 0)} of ${d.banks} banks, ${d.received} records`;
}
export function writeLogs(db, logs, now, cid) {
  const rows = logs.slice(0, 200).map((l) => ({ at: l.at || now, level: l.level, service: code(l.service, 'unknown'), kind: code(l.kind, 'other'), message: redact(l.message), cid: l.cid || cid }));
  return db.prepare("INSERT INTO logs (at, level, service, kind, message, cid) SELECT value->>'$.at', value->>'$.level', value->>'$.service', value->>'$.kind', value->>'$.message', value->>'$.cid' FROM json_each(?1)").bind(JSON.stringify(rows));
}
function tidy(db, now) {
  return [['logs', 'at', KEEP.logs], ['runs', 'at', KEEP.runs], ['checks', 'at', KEEP.checks], ['audit', 'at', KEEP.audit]].map(([t, c, keep]) => db.prepare(`DELETE FROM ${t} WHERE ${c} < ?1`).bind(now - keep)).concat([
    db.prepare('DELETE FROM refusals WHERE hour < ?1').bind(Math.floor((now - KEEP.refusals) / 3600000)),
    db.prepare('DELETE FROM daily WHERE day < ?1').bind(day(now - KEEP.dailyDays * D)),
    db.prepare('DELETE FROM limits WHERE until < ?1').bind(now), db.prepare('DELETE FROM tokens WHERE until < ?1').bind(now)]);
}
