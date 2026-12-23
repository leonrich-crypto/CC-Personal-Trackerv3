// cc-reminder Worker, with fake Supabase, Resend and KV (nothing real is contacted).
//   node tests/cc-reminder.test.mjs
import fs from 'fs';
const src = fs.readFileSync(new URL('../workers/cc-reminder.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))).default;

let failed = 0, emails = [], reads = 0;
const check = (name, ok) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); };
const due = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
globalThis.fetch = async (url, o = {}) => {
  if (String(url).includes('resend.com')) { emails.push(JSON.parse(o.body)); return new Response('{}'); }
  reads++;
  return new Response(JSON.stringify([{ payload: { cards: [{ id: 'a', name: 'Test card', balance: 100, min: 25, dueDate: due }], history: [], reserves: [] } }]));
};
const kv = new Map();
const env = {
  SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'k', SYNC_CODE: 'c', RESEND_API_KEY: 'r', REMINDER_EMAIL: 'me@example.com', APP_SECRET: 's',
  UNLOCK_KV: { get: async (k, t) => { const v = kv.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, put: async (k, v) => { kv.set(k, v); }, delete: async k => { kv.delete(k); } }
};
const wait = []; const ctx = { waitUntil: p => wait.push(p) };
const log = console.log, lines = []; 
const call = (path, o) => worker.fetch(new Request('https://w.test' + path, o), env, ctx);

for (const [path, method] of [['/', 'GET'], ['/', 'POST'], ['/anything?x=1', 'GET']]) {
  const r = await call(path, { method });
  check(`${method} ${path} is a 404 that sends and reads nothing`, r.status === 404 && (await r.text()) === 'Not found' && !emails.length && !reads);
}
console.log = (...a) => lines.push(a.join(' '));
await worker.scheduled({}, env, ctx); await Promise.all(wait);
console.log = log;
check('the daily schedule still sends the reminder', emails.length === 1 && emails[0].subject.includes('Test card'));
check('the log has no card names', lines.length === 1 && !lines[0].includes('Test card'));

const h = { 'X-App-Secret': 's', 'Content-Type': 'application/json' };
check('an unlock code needs the app secret', (await call('/unlock-code/send', { method: 'POST' })).status === 401 && emails.length === 1);
check('the app can still get an unlock code', (await (await call('/unlock-code/send', { method: 'POST', headers: h, body: '{}' })).json()).ok && emails.length === 2);
const code = emails[1].subject.slice(0, 6);
check('and the code unlocks', (await (await call('/unlock-code/verify', { method: 'POST', headers: h, body: JSON.stringify({ code }) })).json()).ok);
// Autopay and "I paid"
const day = n => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const run = async extra => {
  emails = []; const w = []; const dueDate = extra.dueDate;
  const card = { id: 'a', name: 'Test card', balance: 100, min: 25, minDue: 25, minDueFor: dueDate, plaidAccountId: 'p', ...extra };
  if (extra.paidAgo != null) { card.payWaitAt = new Date(Date.now() - extra.paidAgo * 864e5).toISOString(); card.payWaitFor = dueDate; }
  globalThis.fetch = async (url, o = {}) => String(url).includes('resend.com') ? (emails.push(JSON.parse(o.body)), new Response('{}'))
    : new Response(JSON.stringify([{ payload: { cards: [card], history: [], lastPlaidSyncAt: new Date().toISOString() } }]));
  console.log = () => {}; await worker.scheduled({}, env, { waitUntil: p => w.push(p) }); await Promise.all(w); console.log = log;
  return emails[0] ? emails[0].text : '';
};
check('a linked card says to pay at the bank, not to log it', /Pay in your bank's app/.test(await run({ dueDate: day(5) })) && !/log it in the app/.test(emails[0].text + emails[0].html));
check('autopay is quiet 5 days before', !(await run({ dueDate: day(5), autopay: true })));
check('autopay gets one heads-up 3 days before', /Autopay is on/.test(await run({ dueDate: day(3), autopay: true })));
check('a missed autopay is flagged 4 days late', /has not shown a payment/.test(await run({ dueDate: day(-4), autopay: true })) && /4 days ago/.test(emails[0].text));
check('"I paid" is quiet while it waits', !(await run({ dueDate: day(3), paidAgo: 1 })));
check('"I paid" still asks on the due day', /marked this as paid/.test(await run({ dueDate: day(0), paidAgo: 1 })));
check('"I paid" that never lands goes back to normal', /Test card/.test(await run({ dueDate: day(3), paidAgo: 6 })));
check('other late cards are not emailed as before', !(await run({ dueDate: day(-4) })));
process.exit(failed ? 1 : 0);
