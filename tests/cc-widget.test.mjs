// cc-widget Worker and the Scriptable widget, with a fake database and a fake iPhone.
//   node tests/cc-widget.test.mjs
import fs from 'fs';
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(read('workers/cc-widget.js')).toString('base64'))).default;
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || got === undefined ? '' : ': ' + JSON.stringify(got)}`); };

const KEY = 'k'.repeat(64);
const env = { WIDGET_KEY: KEY, SUPABASE_URL: 'https://db.test/', SUPABASE_ANON_KEY: 'anon', SYNC_CODE: 'my code' };
const card = (id, name, balance, more) => ({ id, name, balance, apr: 25, plaidAccountId: 'private-' + id, ...more });
const row = {
  cards: [card('a', 'Chase Sapphire 1234', 513.78), card('b', 'American Express Blue ••1001', 240), card('c', 'Discover it', 90), card('d', 'Citi', 0), card('e', 'Apple Card', -5),
    card('f', 'Old Card', 50, { archived: true }), card('g', 'Gone Card', 60, { deleted: true }), card('h', 'Removed Card', 70)],
  reserves: [{ amount: 700 }, { amount: -50 }, { amount: 99, deleted: true }], deletions: [{ id: 'h', deleted: true }, { id: 'a', deleted: false }],
  bankAt: '2026-12-28T12:00:00Z', updated_at: '2026-12-28T13:00:00Z'
};
let calls = [], answer = () => new Response(JSON.stringify([row]));
globalThis.fetch = async (url, o = {}) => { calls.push({ url: String(url), ...o }); return answer(); };
const logs = [], realLog = console.log;
const call = async (path = '/summary', o = { headers: { 'X-Widget-Key': KEY } }, e = env) => {
  calls = []; console.log = (...a) => logs.push(a.join(' '));
  const r = await worker.fetch(new Request('https://w.test' + path, o), e); console.log = realLog;
  const t = await r.text(); return { status: r.status, text: t, body: JSON.parse(t), headers: r.headers };
};

for (const [name, o] of [['no password', {}], ['a wrong password', { headers: { 'X-Widget-Key': 'x'.repeat(64) } }], ['part of the password', { headers: { 'X-Widget-Key': KEY.slice(1) } }]]) {
  const r = await call('/summary', o); check(`${name} is refused and reads nothing`, r.status === 401 && !calls.length, r.text);
}
check('the password in the address does not work', (await call('/summary?key=' + KEY, {})).status === 401);
for (const k of [undefined, '', '   ', 'short']) check(`WIDGET_KEY ${JSON.stringify(k)} refuses everyone`, (await call('/summary', { headers: { 'X-Widget-Key': k || '' } }, { ...env, WIDGET_KEY: k })).status === 503 && !calls.length);
check('a missing setting is named', /SYNC_CODE/.test((await call('/summary', undefined, { ...env, SYNC_CODE: '' })).body.error));
check('other addresses are a 404', (await call('/')).status === 404 && !calls.length);
for (const method of ['POST', 'PUT', 'DELETE']) check(`${method} is refused`, (await call('/summary', { method, headers: { 'X-Widget-Key': KEY } })).status === 405 && !calls.length);

const r = await call();
check('it reads once, only its four parts, and never writes', calls.length === 1 && (calls[0].method || 'GET') === 'GET' && !calls[0].body && !/select=payload(&|$)/.test(calls[0].url) && calls[0].headers['x-sync-code'] === 'my code', calls);
check('the numbers are right', JSON.stringify(r.body) === JSON.stringify({ cards: [{ name: 'Chase', balance: 513.78 }, { name: 'Amex', balance: 240 }, { name: 'Discover', balance: 90 }], owed: 843.78, reserved: 650, left: 193.78, bankAt: row.bankAt, savedAt: row.updated_at }), r.body);
check('nothing private is in the answer', !/1234|1001|private-|apr|my code|anon/.test(r.text));
check('it is not cached and web pages can\'t read it', r.headers.get('cache-control') === 'no-store' && !r.headers.get('access-control-allow-origin'));
answer = () => new Response('secret detail', { status: 500 });
const bad = await call(); check('a database error says nothing private', bad.status === 502 && !/secret/.test(bad.text));
answer = () => new Response('[]'); check('an unknown sync code is a 404', (await call()).status === 404);
check('the log has no names, amounts or keys', !/Chase|513|kkkk|my code/.test(logs.join('\n')));

// The app's Copy for widget and the Worker must agree
const app = read('index.html'), src = app.slice(app.indexOf('const WIDGET_MAX = '), app.indexOf('let widgetSaid = '));
const appData = new Function('cards', 'reserves', 'isCardDeleted', src + '; return widgetData();');
const some = [row, { ...row, reserves: [], cards: [card('1', 'Chase Freedom 5', 20), card('2', 'Chase Sapphire', 10.05), card('3', 'Chase', 5), card('4', 'Chase', 4)] }, { ...row, cards: [] }];
for (const [i, x] of some.entries()) {
  answer = () => new Response(JSON.stringify([x]));
  const w = (await call()).body, a = appData(x.cards, x.reserves, id => x.deletions.some(d => d.id === id && d.deleted));
  const line = w.cards.map(c => `${c.name} ${Number.isInteger(c.balance) ? c.balance : c.balance.toFixed(2)}`).join(', ');
  check(`the app and the widget agree (${i + 1})`, line === a.line && w.owed === a.owed && w.reserved === a.reserved && w.left === a.left, [line, a]);
}

// The widget script on a fake iPhone
export function phone({ family = 'medium', store = {}, status = 200, body, offline, picks = [], typed = '' } = {}) {
  const words = [], asked = [], copied = [], alerts = []; let shown = null;
  class Node { constructor(t = 'stack') { this.t = t; this.kids = []; }
    add(n) { this.kids.push(n); return n; } addText(s) { words.push(s); const n = this.add(new Node('text')); n.text = s; return n; }
    addSpacer(n) { this.add(Object.assign(new Node('space'), { n })); } addStack() { return this.add(new Node()); }
    layoutVertically() { this.vertical = true; } centerAlignContent() {} rightAlignText() { this.right = true; } setPadding(...p) { this.pad = p; } async presentMedium() { shown = this; } }
  const g = {
    ListWidget: class extends Node { constructor() { super('widget'); this.vertical = true; } }, Size: class { constructor(w, h) { this.width = w; this.height = h; } },
    Color: Object.assign(class { constructor(h) { this.hex = h; } }, { dynamic: (light, dark) => ({ light, dark }) }), Font: new Proxy({}, { get: (_, k) => size => ({ k, size }) }),
    Keychain: { contains: k => k in store, get: k => store[k], set: (k, v) => { store[k] = v; }, remove: k => { delete store[k]; } },
    Request: class { constructor(u) { this.url = u; } async loadJSON() { asked.push({ url: this.url, headers: this.headers }); if (offline) throw new Error('offline'); this.response = { statusCode: status }; return body; } },
    DateFormatter: class { string(d) { return this.dateFormat === 'MMM d' ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); } },
    Alert: class { addAction() {} addDestructiveAction() {} addCancelAction() {} addTextField() {} textFieldValue() { return typed; } async presentAlert() { alerts.push(this.title); return 0; } async presentSheet() { return picks.length ? picks.shift() : -1; } },
    Pasteboard: { copy: s => copied.push(s) }, UUID: { string: () => crypto.randomUUID().toUpperCase() },
    Script: { setWidget: w => { shown = w; }, complete() {} }, config: { runsInWidget: !picks.length, widgetFamily: family }
  };
  const run = new (Object.getPrototypeOf(async function () {}).constructor)(...Object.keys(g), read('widget/payoff-widget.js'));
  return run(...Object.values(g)).then(() => ({ words, asked, copied, alerts, store, shown }));
}
const ready = () => ({ 'payoff-widget-key': KEY, 'payoff-widget-address': 'https://cc-widget.me.workers.dev' });
const good = { ...r.body, savedAt: new Date().toISOString() };
for (const family of ['small', 'medium', 'large']) {
  const p = await phone({ family, store: ready(), body: good });
  check(`${family} shows the totals`, ['$193.78', '$843.78', '$650.00'].every(x => p.words.includes(x)) && (family === 'small' || p.words.includes('Chase')), p.words);
  check(`${family} sends the password only as a header`, p.asked.length === 1 && p.asked[0].headers['X-Widget-Key'] === KEY && !p.asked[0].url.includes(KEY));
}
const many = { ...good, cards: Array.from({ length: 9 }, (_, i) => ({ name: 'Card ' + 'ABCDEFGHI'[i], balance: 10 })) };
check('extra cards are added up, not dropped', (p => p.words.includes('5 more') && p.words.includes('$50.00'))(await phone({ store: ready(), body: many })));
const off = await phone({ store: { ...ready(), 'payoff-widget-last': JSON.stringify(good) }, offline: true });
check('offline shows the last numbers and says so', off.words.includes('$193.78') && off.words.includes('Offline, from'));
const no = await phone({ store: { ...ready(), 'payoff-widget-last': JSON.stringify(good) }, status: 401, body: { error: 'Wrong widget password' } });
check('a refused password clears the old numbers', !no.words.includes('$193.78') && !('payoff-widget-last' in no.store));
check('not set up yet says what to do and asks nothing', (p => /set it up/.test(p.words.join()) && !p.asked.length)(await phone()));
check('the Lock Screen never shows amounts', !(await phone({ family: 'accessoryRectangular', store: ready(), body: good })).words.join().includes('$'));
const made = await phone({ picks: [1] });
check('it makes a long random password and copies it', /^[0-9a-f]{64}$/.test(made.store['payoff-widget-key']) && made.copied[0] === made.store['payoff-widget-key']);
for (const [typed, want] of [['https://cc-widget.me.workers.dev/', 'https://cc-widget.me.workers.dev'], ['cc-widget.me.workers.dev', 'https://cc-widget.me.workers.dev'], ['https://evil.example/x.workers.dev', undefined], ['http://workers.dev.evil.com', undefined]])
  check(`address ${typed}`, (await phone({ picks: [2], typed })).store['payoff-widget-address'] === want);
check('no key or address is written in the script', !/workers\.dev\/?['"]\s*;|[0-9a-f]{32}|supabase/i.test(read('widget/payoff-widget.js')));

if (process.env.WIDGET_TREES) {   // for a picture of the layout
  const six = { ...good, cards: [['Chase', 1276.5], ['Amex', 842.17], ['Discover', 318.9], ['Citi', 210], ['Capital One', 96.4], ['Best Buy', 45]].map(([name, balance]) => ({ name, balance })), owed: 2788.97, reserved: 650, left: 2138.97 };
  const out = {}; for (const family of ['small', 'medium', 'large']) out[family] = (await phone({ family, store: ready(), body: six })).shown;
  fs.writeFileSync(process.env.WIDGET_TREES, JSON.stringify(out));
}
process.exit(failed ? 1 : 0);
