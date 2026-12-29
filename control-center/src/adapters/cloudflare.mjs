// Cloudflare: requests, errors, CPU time, scheduled runs, storage and AI use.
// Read-only calls to the official analytics API.
import { code, num } from '../redact.mjs';
export const API = 'https://api.cloudflare.com/client/v4';
const D = 86400000, day = (t) => new Date(t).toISOString().slice(0, 10);
export const ms = (us) => (num(us) === null ? null : Math.round(us / 10) / 100);
export const problem = (c) => Object.assign(Error(c), { code: c });
const NAME = /^[\w-]{1,64}$/;
// Cloudflare groups some calls under "__unknown__"; that isn't one of the Workers.
const known = (s) => NAME.test(s || '') && s !== '__unknown__';

export async function cf(env, path, fetcher, body) {
  const r = await fetcher(API + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000) });
  if (r.status === 401 || r.status === 403) throw problem('key-refused');
  if (r.status === 429) throw problem('rate-limited');
  if (!r.ok) throw problem('cloudflare-error');
  return r.json();
}

const QUERY = `query($a: string!, $from: Time!, $day: Date!) { viewer { accounts(filter: { accountTag: $a }) {
  hours: workersInvocationsAdaptive(limit: 1000, filter: { datetime_geq: $from }) { dimensions { scriptName datetimeHour status } sum { requests errors } }
  speed: workersInvocationsAdaptive(limit: 50, filter: { datetime_geq: $from }) { dimensions { scriptName } quantiles { cpuTimeP50 cpuTimeP99 wallTimeP50 wallTimeP99 } max { cpuTime } }
  jobs: workersInvocationsScheduled(limit: 400, filter: { datetime_geq: $from }, orderBy: [datetime_DESC]) { scriptName cron status datetime cpuTimeUs }
  days: workersInvocationsAdaptive(limit: 1000, filter: { date_geq: $day }) { dimensions { date scriptName } sum { requests errors } max { cpuTime } }
  kv: kvOperationsAdaptiveGroups(limit: 500, filter: { date_geq: $day }) { dimensions { date actionType } sum { requests } }
  ai: aiInferenceAdaptiveGroups(limit: 500, filter: { date_geq: $day }) { count dimensions { date modelId errorCode } sum { totalInputTokens totalOutputTokens totalNeurons } }
  d1: d1AnalyticsAdaptiveGroups(limit: 100, filter: { date_geq: $day }) { dimensions { date } sum { rowsRead rowsWritten } }
} } }`;

export default {
  id: 'cloudflare', label: 'Cloudflare', every: 15,
  ready: (env) => !!(env.CF_API_TOKEN && /^[0-9a-f]{32}$/.test(env.CF_ACCOUNT_ID || '')),
  async read(env, { now, fetcher }) {
    const body = await cf(env, '/graphql', fetcher, { query: QUERY, variables: { a: env.CF_ACCOUNT_ID, from: new Date(now - D).toISOString(), day: day(now - 13 * D) } });
    const a = body?.data?.viewer?.accounts?.[0];
    if (!a) throw problem(/auth|permission|access/i.test(body?.errors?.[0]?.message || '') ? 'key-refused' : 'cloudflare-error');

    const firstHour = Math.floor(now / 3600000) - 23, workers = {};
    const w = (n) => (workers[n] ||= { requests: 0, errors: 0, stopped: 0, hours: Array(24).fill(0), errorHours: Array(24).fill(0) });
    for (const x of a.hours || []) {
      const n = x.dimensions.scriptName; if (!known(n)) continue;
      const i = Math.floor(Date.parse(x.dimensions.datetimeHour) / 3600000) - firstHour, st = x.dimensions.status || '';
      w(n).requests += x.sum.requests; w(n).errors += x.sum.errors;
      if (/^exceeded/i.test(st)) w(n).stopped += x.sum.requests;
      if (i >= 0 && i < 24) { w(n).hours[i] += x.sum.requests; w(n).errorHours[i] += x.sum.errors; }
    }
    for (const x of a.speed || []) if (known(x.dimensions.scriptName)) Object.assign(w(x.dimensions.scriptName), {
      cpuTypical: ms(x.quantiles.cpuTimeP50), cpuSlowest: ms(x.max.cpuTime), wallTypical: ms(x.quantiles.wallTimeP50), wallSlow: ms(x.quantiles.wallTimeP99) });
    const jobs = (a.jobs || []).filter((x) => known(x.scriptName)).map((x) => ({ w: x.scriptName, at: Date.parse(x.datetime), ok: x.status === 'success', status: code(x.status, 'unknown'), cpu: ms(x.cpuTimeUs) }));

    const daily = {}, add = (d, service, metric, v, max) => { const k = `${d}|${service}|${metric}`; daily[k] = max ? Math.max(daily[k] || 0, v) : (daily[k] || 0) + v; };
    for (const x of a.days || []) {
      const { date, scriptName: n } = x.dimensions;
      add(date, 'workers', 'requests', x.sum.requests); add(date, 'workers', 'errors', x.sum.errors);
      if (known(n)) { add(date, n, 'requests', x.sum.requests); add(date, n, 'errors', x.sum.errors); add(date, n, 'cpu', ms(x.max.cpuTime) || 0, true); }
    }
    for (const x of a.kv || []) if (['read', 'write', 'delete', 'list'].includes(x.dimensions.actionType)) add(x.dimensions.date, 'kv', x.dimensions.actionType, x.sum.requests);
    const models = {};
    for (const x of a.ai || []) {
      const { date, modelId, errorCode } = x.dimensions, bad = Number(errorCode) > 0;
      add(date, 'ai', 'calls', x.count); if (bad) add(date, 'ai', 'errors', x.count);
      add(date, 'ai', 'neurons', x.sum.totalNeurons); add(date, 'ai', 'tokens_in', x.sum.totalInputTokens); add(date, 'ai', 'tokens_out', x.sum.totalOutputTokens);
      if (date === day(now) && /^@[\w./-]{3,90}$/.test(modelId || '')) { const m = (models[modelId] ||= { calls: 0, errors: 0 }); m.calls += x.count; if (bad) m.errors += x.count; }
    }
    for (const x of a.d1 || []) { add(x.dimensions.date, 'd1', 'read', x.sum.rowsRead); add(x.dimensions.date, 'd1', 'written', x.sum.rowsWritten); }
    // Days with no activity are missing from the answer, and mean zero.
    for (let i = 0; i < 14; i++) for (const k of ['workers|requests', 'workers|errors', 'kv|read', 'kv|write', 'kv|delete', 'kv|list', 'ai|calls', 'ai|errors', 'ai|neurons', 'ai|tokens_in', 'ai|tokens_out', 'd1|read', 'd1|written']) daily[`${day(now - i * D)}|${k}`] ??= 0;

    return {
      data: { firstHour: firstHour * 3600000, workers, jobs, models },
      daily: Object.entries(daily).map(([k, value]) => { const [d, service, metric] = k.split('|'); return { day: d, service, metric, value: Math.round(value * 100) / 100 }; })
    };
  }
};
