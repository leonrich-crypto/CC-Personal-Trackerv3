// Turns the saved numbers into a short list of things that need attention.
import { WORKERS, QUOTAS } from './registry.mjs';
const H = 3600000, D = 24 * H;
const n = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 });

// Minutes since a simple cron line should last have run. Supports numbers, *, lists and */n.
export function lastDue(cron, now) {
  const f = cron.trim().split(/\s+/); if (f.length !== 5) return null;
  const hit = (s, v) => s === '*' || s.split(',').some((x) => (x.startsWith('*/') ? v % Number(x.slice(2)) === 0 : Number(x) === v));
  for (let t = Math.floor(now / 60000) * 60000, i = 0; i < 1441; i++, t -= 60000) {
    const d = new Date(t);
    if (hit(f[0], d.getUTCMinutes()) && hit(f[1], d.getUTCHours()) && hit(f[2], d.getUTCDate()) && hit(f[3], d.getUTCMonth() + 1) && hit(f[4], d.getUTCDay())) return t;
  }
  return null;
}

// What today's use would cost beyond the free allowance, at the public rate.
export function spend(today) {
  let usd = 0;
  for (const [k, q] of Object.entries(QUOTAS)) if (q.usdPerUnit && today[k] > q.limit) usd += (today[k] - q.limit) * q.usdPerUnit;
  return Math.round(usd * 10000) / 10000;
}

// snaps: { id: { ok, error, fails, data, good_at } }, days: [{day, service, metric, value}]
export function findAlerts({ snaps, days, runs, refusals, limits, now }) {
  const out = [], add = (key, level, title, detail, page) => out.push({ key, level, title, detail, page });
  const today = new Date(now).toISOString().slice(0, 10), d = (id) => snaps[id]?.data;

  for (const s of Object.values(snaps)) if (s.fails >= 2) add(`adapter:${s.id}`, 'warn', `${s.label} can't be read`, `${{ 'key-refused': 'Its key was refused.', 'function-missing': 'The database function is missing.', 'rate-limited': 'It asked us to slow down.' }[s.error] || 'It did not answer.'} ${s.fails} checks in a row.`, s.id === 'supabase' ? 'database' : s.id === 'banks' ? 'banks' : s.id === 'rewards' ? 'agents' : 'workers');

  const cf = d('cloudflare'), setup = d('setup')?.workers || {};
  if (cf) for (const [name, w] of Object.entries(WORKERS)) {
    const x = cf.workers[name], mine = cf.jobs.filter((j) => j.w === name).sort((a, b) => b.at - a.at);
    if (mine[0] && !mine[0].ok && name !== 'rewards-agent') add(`job:${name}`, 'bad', `${w.label}: the last scheduled run failed`, `${name}, ${mine[0].status}.`, 'workers');
    if (x?.stopped) add(`stopped:${name}`, 'bad', `${w.label} was stopped by a Cloudflare limit`, `${n(x.stopped)} times in 24 hours.`, 'workers');
    const recent = x ? x.errorHours.slice(-2).reduce((a, b) => a + b, 0) : 0;
    if (recent && name !== 'rewards-agent' && (!mine[0] || mine[0].ok)) add(`errors:${name}`, 'warn', `${w.label} had ${n(recent)} ${recent === 1 ? 'error' : 'errors'} in the last 2 hours`, name, 'workers');
    // Cloudflare's numbers arrive a few minutes late, so wait 40 before calling a run missed.
    const info = setup[name], crons = info?.crons || (info?.deployed ? w.crons : []);
    const due = Math.max(0, ...crons.map((c) => lastDue(c, now - 40 * 60000) || 0));
    if (due && Date.parse(info?.published || 0) < due && (!mine[0] || mine[0].at < due - 5 * 60000)) add(`missed:${name}`, 'warn', `${w.label} missed a scheduled run`, `Expected at ${new Date(due).toISOString().slice(11, 16)} UTC.`, 'workers');
  }
  for (const [name, s] of Object.entries(setup)) {
    if (s.missing?.length) add(`missing:${name}`, 'bad', `${name} is missing a setting`, s.missing.join(', '), 'workers');
    if (s.plain?.length) add(`plain:${name}`, 'warn', `${name} keeps a credential as plain text`, `${s.plain.join(', ')}. Save it as a secret in Cloudflare.`, 'security');
  }

  const agent = d('rewards'), mineRuns = runs.filter((r) => r.service === 'rewards-agent').sort((a, b) => b.at - a.at);
  if (agent && !agent.paused) { let k = 0; while (mineRuns[k] && mineRuns[k].status !== 'ok') k++; if (k >= 3) add('agent:rewards', 'bad', 'Rewards Agent keeps failing', `${k} scans in a row. Saved offers are kept.`, 'agents'); }

  for (const b of d('banks')?.banks || []) {
    if (b.state === 'sign-in') add(`bank:${b.ref}`, 'bad', `${b.institution} wants you to sign in again`, 'Reconnect it in the tracker, under Settings.', 'banks');
    else if (b.state === 'error' || b.state === 'sync-failed') add(`bank:${b.ref}`, 'warn', `${b.institution} did not sync`, 'It is tried again at the next sync.', 'banks');
    else if (b.lastGoodSync && now - Date.parse(b.lastGoodSync) > 36 * H) add(`bank:${b.ref}`, 'warn', `${b.institution} has not synced for ${Math.floor((now - Date.parse(b.lastGoodSync)) / D) || 1} days`, 'The daily sync should have updated it.', 'banks');
  }

  for (const t of d('supabase')?.tables || []) {
    if (!t.exposed) continue;
    if (!t.rls) add(`table:${t.name}`, 'bad', `${t.name} has no access rules`, 'Anyone with the public key can reach it.', 'database');
    else if (t.policies.some((p) => p.open)) add(`table:${t.name}`, 'bad', `${t.name} is open to anyone with the public key`, 'Its access rule allows everything.', 'database');
  }

  const val = {}, past = {};
  for (const r of days) { const k = `${r.service}.${r.metric}`; if (r.day === today) val[k] = r.value; else (past[k] ||= []).push(r); }
  if (snaps.setup?.data) val.crons = Object.values(setup).reduce((a, s) => a + (s.crons?.length || 0), 0);
  for (const [k, q] of Object.entries(QUOTAS)) {
    const pct = (val[k] / q.limit) * 100;
    if (k !== 'crons' && pct >= limits.quotaPct) add(`quota:${k}`, pct >= 95 ? 'bad' : 'warn', `${q.label} is at ${Math.floor(pct)}% of the free limit`, `${n(val[k])} of ${n(q.limit)} ${q.unit}.`, 'usage');
    // An unusual day: well above the middle of the last two weeks, and big enough to matter.
    const base = (past[k] || []).map((r) => r.value).sort((a, b) => a - b), mid = base[Math.floor(base.length / 2)];
    if (q.per === 'day' && base.length >= 7 && mid > 0 && val[k] > mid * limits.spikeTimes && pct >= 5) add(`spike:${k}`, 'warn', `${q.label} is much higher than usual`, `${n(val[k])} today. A usual day is ${n(mid)}.`, 'usage');
  }
  const usd = spend(val);
  if (usd > limits.spendUsd) add('spend', 'bad', `Estimated spend today is $${usd.toFixed(2)}`, 'Only charged if a paid plan is on.', 'usage');

  if (refusals >= 5) add('refusals', 'warn', `${n(refusals)} requests without a valid sign-in in the last hour`, 'All were refused.', 'security');
  return out;
}
