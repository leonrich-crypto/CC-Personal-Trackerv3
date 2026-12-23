// cc-push Worker with throwaway keys, a fake KV and a fake push service (nothing real is contacted).
//   node tests/cc-push.test.mjs
import fs from 'fs';
const src = fs.readFileSync(new URL('../workers/cc-push.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).default;
let failed = 0;
const check = (name, ok, extra) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`); };
const b64u = x => Buffer.from(x).toString('base64url');
const pair = async (name, use) => { const k = await crypto.subtle.generateKey({ name, namedCurve: 'P-256' }, true, use); return { pub: b64u(await crypto.subtle.exportKey('raw', k.publicKey)), d: (await crypto.subtle.exportKey('jwk', k.privateKey)).d }; };
const vapid = await pair('ECDSA', ['sign', 'verify']), phone = await pair('ECDH', ['deriveBits']);
const sub = n => ({ endpoint: `https://push.test/${n}`, keys: { p256dh: phone.pub, auth: b64u(crypto.getRandomValues(new Uint8Array(16))) } });
const now = Date.now(), rem = (id, title) => ({ id, at: now - 60000, title, body: 'b', url: './' });
const kv = new Map([
  ['sub:1', '{broken json'],
  ['sub:2', JSON.stringify({ subscription: { endpoint: 'https://push.test/bad', keys: { p256dh: 'AAAA', auth: 'AAAA' } }, reminders: [rem('x', 'X')] })],
  ['sub:3', JSON.stringify({ subscription: sub('down'), reminders: [rem('x', 'X')] })],
  ['sub:4', JSON.stringify({ subscription: sub('gone'), reminders: [rem('x', 'X')] })],
  ['sub:5', JSON.stringify({ subscription: sub('good'), reminders: [rem('a', 'Card A'), rem('b', 'Recap')] })]
]);
const env = { APP_SECRET: 's', VAPID_PUBLIC_KEY: vapid.pub, VAPID_PRIVATE_KEY: vapid.d, PUSH_KV: {
  get: async (k, t) => { const v = kv.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); },
  list: async () => ({ keys: [...kv.keys()].map(name => ({ name })), list_complete: true }) } };
const hits = [];
globalThis.fetch = async u => { hits.push(String(u).split('/').pop()); if (/down/.test(u)) throw new TypeError('network'); return new Response('', { status: /gone/.test(u) ? 410 : 201 }); };
const run = async () => { const w = [], log = console.log, lines = []; console.log = (...a) => lines.push(a.join(' ')); await worker.scheduled({}, env, { waitUntil: p => w.push(p) }); await Promise.all(w); console.log = log; return lines; };
const lines = await run();
check('broken devices do not stop the others', hits.includes('good') && JSON.parse(kv.get('sub:5')).sent.length === 2, hits);
check('a phone that unsubscribed is removed', !kv.has('sub:4'));
check('a failed one is kept for the next hour', !(JSON.parse(kv.get('sub:3')).sent || []).length);
check('logs hold no names', lines.length === 3 && !lines.join().includes('Card A'), lines);
hits.length = 0; await run();
check('nothing is sent twice', !hits.includes('good') && hits.includes('down'), hits);
process.exit(failed ? 1 : 0);
