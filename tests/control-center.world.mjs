// Stand-ins shared by the Control Center tests. Everything here is made up:
// fake sign-in keys, fake Cloudflare, fake banks, an in-memory database.
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handle } from '../control-center/src/index.mjs';
import { forgetKeys } from '../control-center/src/auth.mjs';
import { WORKERS } from '../control-center/src/registry.mjs';
import { Admin } from '../rewards-agent/worker.mjs';
import { Health } from '../plaid-bridge.js';

export const TEAM = 'https://example.cloudflareaccess.com', AUD = 'a'.repeat(64), ME = 'owner@example.com', SITE = 'https://control-center.example.workers.dev';
export const NOW = Date.parse('2026-12-29T15:35:00Z');
// Every one of these is planted somewhere a careless dashboard would show it.
export const PLANTED = ['access-production-FAKE-1111', 'FAKE_CF_TOKEN_abcdefghijkl12345', 'FAKE_SB_KEY_0987654321abcdef', 'FAKE_MONITOR_KEY_12345678901234567890', 'fakecode-sync-123', '4321.09', '000123456789', 'Fake Coffee Shop', ME, 'FAKE_CLIENT_ID_VALUE', 'someone@else.example'];

// ---- Stand-ins ----
export function d1() {
  const db = new DatabaseSync(':memory:');
  const plain = (r) => r && { ...r };
  const make = (sql, args = []) => {
    const run = (how) => { const p = Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v === undefined ? null : v])); const st = db.prepare(sql); return args.length ? st[how](p) : st[how](); };
    return { bind: (...a) => make(sql, a), all: async () => ({ results: run('all').map(plain) }), first: async () => plain(run('get')) ?? null, run: async () => run('run'), go: () => run(/RETURNING|^\s*SELECT/i.test(sql) ? 'all' : 'run') };
  };
  db.exec(fs.readFileSync(new URL('../control-center/schema.sql', import.meta.url), 'utf8'));
  return { raw: db, prepare: (s) => make(s), batch: async (list) => { db.exec('BEGIN'); try { const r = list.map((s) => s.go()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } };
}
export function kv(init = {}) {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return { m, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, String(v)); }, delete: async (k) => { m.delete(k); } };
}
export const enc = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
export const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
export const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
export async function pass(claims = {}, head = {}, key = pair.privateKey) {
  const t = NOW / 1000, input = `${enc({ alg: 'RS256', kid: 'k1', ...head })}.${enc({ iss: TEAM, aud: [AUD], email: ME, sub: 'person-1', iat: t - 60, nbf: t - 60, exp: t + 3600, ...claims })}`;
  return `${input}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(input))).toString('base64url')}`;
}
const cfHour = new Date(NOW - 3600000).toISOString().slice(0, 13) + ':00:00Z';
export function cloud(over = {}) {
  const calls = [];
  const reply = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  const f = async (u, o = {}) => {
    const url = String(u); calls.push({ url, method: o.method || 'GET', headers: o.headers || {} });
    for (const [k, v] of Object.entries(over)) if (url.includes(k)) { if (v instanceof Error) throw v; return typeof v === 'number' ? reply({ message: `denied for ${PLANTED[1]}` }, v) : reply(v); }
    if (url.includes('/cdn-cgi/access/certs')) return reply({ keys: [jwk] });
    if (url.endsWith('/graphql')) return reply({ data: { viewer: { accounts: [{
      hours: [{ dimensions: { scriptName: 'plaid-bridge', datetimeHour: cfHour, status: 'success' }, sum: { requests: 40, errors: 0 } }, { dimensions: { scriptName: '__unknown__', datetimeHour: cfHour, status: 'success' }, sum: { requests: 9, errors: 0 } }],
      speed: [{ dimensions: { scriptName: 'plaid-bridge' }, quantiles: { cpuTimeP50: 400, cpuTimeP99: 9000, wallTimeP50: 6000, wallTimeP99: 90000 }, max: { cpuTime: 19800 } }],
      jobs: [{ scriptName: 'plaid-bridge', cron: '47 12 * * *', status: 'success', datetime: '2026-12-29T12:47:30Z', cpuTimeUs: 19800 }, { scriptName: 'cc-reminder', status: 'success', datetime: '2026-12-29T13:00:30Z', cpuTimeUs: 6000 }, { scriptName: 'cc-push', status: 'success', datetime: '2026-12-29T15:00:20Z', cpuTimeUs: 900 }, { scriptName: 'rewards-agent', status: 'success', datetime: '2026-12-29T15:17:20Z', cpuTimeUs: 900 }, { scriptName: 'control-center', status: 'success', datetime: '2026-12-29T15:30:20Z', cpuTimeUs: 900 }],
      days: [{ dimensions: { date: '2026-12-29', scriptName: 'plaid-bridge' }, sum: { requests: 40, errors: 0 }, max: { cpuTime: 19800 } }],
      kv: [{ dimensions: { date: '2026-12-29', actionType: 'write' }, sum: { requests: 60 } }],
      ai: [{ count: 5, dimensions: { date: '2026-12-29', modelId: '@cf/google/gemma-4-26b-a4b-it', errorCode: 0 }, sum: { totalInputTokens: 9000, totalOutputTokens: 400, totalNeurons: 100 } }], d1: [{ dimensions: { date: '2026-12-29' }, sum: { rowsRead: 5000, rowsWritten: 900 } }] }] } } });
    if (url.endsWith('/workers/scripts')) return reply({ result: Object.keys(WORKERS).map((id) => ({ id, modified_on: '2026-12-25T20:03:00Z' })) });
    if (url.endsWith('/settings')) { const n = url.split('/').at(-2); return reply({ result: { bindings: WORKERS[n].needs.map((name) => (name === 'PLAID_CLIENT_ID' ? { name, type: 'plain_text', text: PLANTED[9] } : { name, type: 'secret_text' })) } }); }
    if (url.endsWith('/schedules')) return reply({ result: { schedules: WORKERS[url.split('/').at(-2)].crons.map((cron) => ({ cron })) } });
    if (url.endsWith('/deployments')) return reply({ result: { deployments: [{ id: 'x', source: 'dash', author_email: PLANTED[10], created_on: '2026-12-25T20:03:00Z', annotations: { 'workers/triggered_by': 'deployment', 'workers/message': PLANTED[0] }, versions: [{ version_id: '029735d1-9dee-4c24-9160-ff9061ef1f32' }] }] } });
    if (url.startsWith('https://api.github.com/')) return reply([{ commit: { author: { email: PLANTED[10] }, committer: { date: '2026-12-24T10:00:00Z' } } }]);
    if (url.includes('.supabase.co/')) return reply({ version: '17.6', database_bytes: 11500000, connections: 5, commits: 10, rollbacks: 0, tracker_saved_at: '2026-12-29T15:20:00Z', payload: { balance: 4321.09 }, tables: [{ schema: 'public', name: 'tracker_sync', rls: true, exposed: true, bytes: 10, sample: PLANTED[4], policies: [{ name: 'read own row', command: 'SELECT', open: false }] }], definer_functions: [], queries: [{ shape: `select x where owner = ${PLANTED[10]}`, calls: 9, avg_ms: 2 }] });
    if (url.includes('github.io')) return new Response('ok');
    throw Error(`Unexpected request to ${url}`);
  };
  f.calls = calls; return f;
}
export const door = (d, env) => ({ fetch: (u, o) => d.fetch(new Request(u, o), env, {}) });
export function world(over = {}) {
  forgetKeys();
  const banksKv = kv({ connections: [{ item_id: 'item-SECRET-1', access_token: PLANTED[0], institution_name: 'Example Bank A' }, { item_id: 'item-SECRET-2', access_token: PLANTED[0], institution_name: 'Example Bank B' }], 'bank-transactions': { t1: { name: PLANTED[7], amount: 4321.09 } },
    'bank-status': { 'item-SECRET-1': { transactions: 'ok' }, 'item-SECRET-2': { transactions: 'ok', error: `login failed for ${PLANTED[6]}` } },
    'sync-health': { runs: [{ id: 'sync-aaaa1111', trigger: 'schedule', at: '2026-12-29T12:47:30.000Z', ms: 5600, ok: true, calls: 7, failedCalls: 1, received: 14, banks: 2, banksFailed: 1 }], banks: { 'item-SECRET-1': { ok: true, goodAt: '2026-12-29T12:47:30.000Z', received: 14, recordAt: '2026-12-29T12:47:30.000Z' }, 'item-SECRET-2': { ok: false, code: 'ITEM_LOGIN_REQUIRED', goodAt: '2026-12-27T12:47:30.000Z' } }, months: { '2026-12': { calls: 30, failed: 1, live: 1 } } } });
  const agentKv = kv(), offer = 'Members earn 2x points on eligible stays through 2027-01-31. Register before arrival.';
  const agentEnv = { REWARDS_KV: agentKv, AI: { run: async () => ({ choices: [{ message: { content: JSON.stringify({ offers: [{ title: 'Winter stay bonus', benefit: '2x points', terms: 'Register before arrival for eligible stays.', expires_on: '2027-01-31', evidence: offer, category: 'hotel' }] }), reasoning: 'PRIVATE-REASONING' } }], usage: { prompt_tokens: 1700, completion_tokens: 200, neurons: 21.4 } }) } };
  let agentNow = new Date(NOW);
  const agentFetch = async (u) => (String(u).includes('github.io') ? new Response('no', { status: 404 }) : new Response(`<main>${offer} More official hotel information for members, registration and eligibility. Multiple qualifying stays and terms apply here.${' Members can read the general program information in this section.'.repeat(16)}</main>`, { headers: { 'content-type': 'text/html' } }));
  const env = { DB: d1(), TEAM_DOMAIN: TEAM, POLICY_AUD: AUD, ALLOWED_EMAIL: ME, CF_ACCOUNT_ID: 'b'.repeat(32), CF_API_TOKEN: PLANTED[1], GITHUB_REPO: 'example/repo', SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_PUBLIC_KEY: PLANTED[2], SUPABASE_MONITOR_KEY: PLANTED[3],
    BANKS: door(Health, { PLAID_TOKENS: banksKv }), REWARDS: { fetch: (u, o) => Admin.fetch(new Request(u, o), agentEnv, {}, agentNow, agentFetch) }, CC_PUSH: { fetch: async () => new Response('{}') }, CC_REMINDER: { fetch: async () => new Response('Not found', { status: 404 }) },
    ASSETS: { fetch: async (r) => new Response(fs.readFileSync(new URL(`../control-center/public/${new URL(r.url).pathname.slice(1) || 'index.html'}`, import.meta.url))) }, ...over.env };
  const fetcher = cloud(over.cloud);
  const call = async (path, { jwt, method = 'GET', headers = {}, body, now = NOW } = {}) => {
    const h = new Headers(headers); if (jwt !== null) h.set('Cf-Access-Jwt-Assertion', jwt || (await pass()));
    return handle(new Request(SITE + path, { method, headers: h, body }), env, { now, fetcher });
  };
  const post = async (action, input = {}, { token, headers, now, jwt } = {}) => call(`/api/do/${action}`, { method: 'POST', now, jwt, headers: { Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ token: token ?? (await (await call(`/api/token?action=${action}`, { now })).json()).token, ...input }) });
  return { env, fetcher, call, post, agentKv, banksKv, agentEnv, at: (d) => { agentNow = new Date(d); } };
}
