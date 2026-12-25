// Tests for plaid-bridge's balance sync: sync lock, repeat entries, and
// balance drops that match a payment already logged in the app.
// Fake Plaid, fake Supabase, in-memory KV. All numbers are made up.
//
//   node tests/plaid-bridge.test.mjs

import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const worker = (await import(pathToFileURL(path.join(here, '..', 'plaid-bridge.js')).href)).default;

const DAY = 86400000;
const NOTE = 'Auto-detected from bank sync';
let failed = 0;
const check = (name, ok, extra) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`); if (!ok) failed++; };

function makeKV() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, String(v)); },
    async delete(k) { m.delete(k); }
  };
}

// One fake bank with one fake card. `bank.balance` is what Plaid reports.
function setup(payload, accounts, bankFake) {
  const bank = { balance: 900, min: 35 };
  const db = { payload: JSON.parse(JSON.stringify(payload)) };
  const kv = makeKV();
  kv.m.set('connections', JSON.stringify([{ item_id: 'item1', access_token: 'fake-token', institution_name: 'Test Bank' }]));
  const env = {
    PLAID_TOKENS: kv, PLAID_CLIENT_ID: 'id', PLAID_SECRET: 'secret', PLAID_ENV: 'sandbox',
    SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SYNC_CODE: 'code', APP_SECRET: 'app'
  };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (bankFake && u.endsWith('/accounts/get')) return ok(bankFake.accounts());
    if (bankFake && u.endsWith('/transactions/sync')) {
      const r = bankFake.sync(JSON.parse(opts.body));
      return r.error ? new Response(JSON.stringify(r.error), { status: 400 }) : ok(r);
    }
    if (u.endsWith('/liabilities/get') && accounts) {
      return ok({
        accounts: accounts.map(a => ({ account_id: a.id, name: a.name === undefined ? 'Test Card' : a.name, official_name: a.official, mask: a.mask, type: 'credit', subtype: 'credit card', balances: { current: a.balance, limit: 5000 } })),
        liabilities: { credit: accounts.map(a => ({ account_id: a.id, minimum_payment_amount: 35, next_payment_due_date: '2027-01-01', aprs: [] })) }
      });
    }
    if (u.endsWith('/liabilities/get')) {
      return ok({
        accounts: [{ account_id: 'acct-1234567890', name: 'Test Card', type: 'credit', subtype: 'credit card', balances: { current: bank.balance, limit: 5000 } }],
        liabilities: { credit: [{ account_id: 'acct-1234567890', minimum_payment_amount: bank.min, next_payment_due_date: '2027-01-01', aprs: [{ apr_type: 'purchase_apr', apr_percentage: 20 }], last_statement_issue_date: '2026-11-20' }] }
      });
    }
    if (u.startsWith('https://db.test') && (opts.headers || {})['x-sync-code'] !== 'code') return new Response('missing x-sync-code', { status: 401 });
    if (u.startsWith('https://db.test') && (opts.method || 'GET') === 'GET') return ok([{ payload: db.payload }]);
    if (u.startsWith('https://db.test') && opts.method === 'POST') { db.payload = JSON.parse(opts.body)[0].payload; return new Response('', { status: 201 }); }
    throw new Error('unexpected fetch ' + u);
  };
  const sync = async () => (await worker.fetch(new Request('https://w.test/sync-balances', { headers: { 'x-app-secret': 'app' } }), env)).json();
  return { bank, db, kv, env, sync };
}

const card = { id: 'c1', name: 'Test Card', plaidAccountId: 'acct-1234567890', balance: 1000, lastPlaidBalance: 1000 };
const bankEntries = (db) => db.payload.history.filter(h => h.note === NOTE && !h.deleted);

// 1. A plain balance drop is logged once, with a stable id. The secret is dropped.
{
  const t = setup({ cards: [card], history: [], plaidAppSecret: 'should-go' });
  const r = await t.sync();
  const e = bankEntries(t.db);
  check('drop with nothing logged is recorded', r.ok && e.length === 1 && e[0].type === 'payment' && e[0].amount === 100, { r, e });
  check('entry id is stable', typeof e[0].id === 'string' && e[0].id.startsWith('bank_c1_1000_900_'), e[0]?.id);
  check('plaidAppSecret removed from payload', !('plaidAppSecret' in t.db.payload));
  check('lastPlaidSyncAt and syncedAt set', !!t.db.payload.lastPlaidSyncAt && r.syncedAt === t.db.payload.lastPlaidSyncAt);
  check('lock released after sync', !t.kv.m.has('sync-lock'));
  check('creditAccountBalances returned', r.connectionDetails[0].creditAccountBalances[0].balanceFromPlaid === 900);
  check('details name the connection', r.connectionDetails[0].item_id === 'item1');

  // Same change seen again (e.g. a stale card got written back): no second entry.
  t.db.payload.cards[0].lastPlaidBalance = 1000;
  await t.sync();
  check('same change seen again is not logged twice', bankEntries(t.db).length === 1, bankEntries(t.db));
}

// 2. A sync while another holds the lock is turned away and changes nothing.
{
  const t = setup({ cards: [card], history: [] });
  t.kv.m.set('sync-lock', `${Date.now() + 60000}:other-run`);
  const r = await t.sync();
  check('second sync while locked is refused', r.ok === false && r.busy === true, r);
  check('refused sync wrote nothing', t.db.payload.history.length === 0);
  t.kv.m.set('sync-lock', `${Date.now() - 1000}:stale`);
  const r2 = await t.sync();
  check('stale lock does not block', r2.ok === true && bankEntries(t.db).length === 1, r2);
}

// 3. Two runs that both read the same old payload (lock slipped): one entry.
{
  const t = setup({ cards: [card], history: [] });
  const stale = JSON.parse(JSON.stringify(t.db.payload));
  await t.sync();
  const afterFirst = t.db.payload;
  t.db.payload = JSON.parse(JSON.stringify(stale));
  await t.sync();
  const ids = new Set([...afterFirst.history, ...t.db.payload.history].map(h => h.id));
  check('overlapping runs produce the same entry id', ids.size === 1, [...ids]);
}

// 4. A payment logged in the app, then posted at the bank 3 days later: skipped.
{
  const manual = { id: 1700000000000.5, cardId: 'c1', type: 'payment', amount: 100, note: '', date: new Date(Date.now() - 3 * DAY).toISOString() };
  const t = setup({ cards: [card], history: [manual] });
  t.bank.balance = 899.98; // posts 2 cents off
  const r = await t.sync();
  check('drop matching a logged payment is skipped', bankEntries(t.db).length === 0 && r.skippedAlreadyLogged?.length === 1, { r, h: t.db.payload.history });
  check('balance still updated from the bank', t.db.payload.cards[0].balance === 899.98);
  check('match remembered', JSON.parse(t.kv.m.get('bank-matched'))[String(manual.id)] > 0);

  // A second, separate $100 drop is real: the logged payment was already used.
  t.bank.balance = 799.98;
  await t.sync();
  check('one logged payment cannot hide a second drop', bankEntries(t.db).length === 1 && bankEntries(t.db)[0].amount === 100, bankEntries(t.db));
}

// 5. Things that must NOT be treated as already logged.
{
  const old = { id: 11, cardId: 'c1', type: 'payment', amount: 100, note: '', date: new Date(Date.now() - 15 * DAY).toISOString() };
  const other = { id: 12, cardId: 'c2', type: 'payment', amount: 100, note: '', date: new Date(Date.now() - 1 * DAY).toISOString() };
  const deleted = { id: 13, cardId: 'c1', type: 'payment', amount: 100, note: '', date: new Date(Date.now() - 1 * DAY).toISOString(), deleted: true };
  const off = { id: 14, cardId: 'c1', type: 'payment', amount: 100.5, note: '', date: new Date(Date.now() - 1 * DAY).toISOString() };
  const t = setup({ cards: [card, { id: 'c2', name: 'Other' }], history: [old, other, deleted, off] });
  await t.sync();
  check('old, other-card, deleted or 50-cent-off payments do not match', bankEntries(t.db).length === 1, t.db.payload.history);

  const charge = { id: 21, cardId: 'c1', type: 'payment', amount: 100, note: '', date: new Date(Date.now() - 1 * DAY).toISOString() };
  const t2 = setup({ cards: [card], history: [charge] });
  t2.bank.balance = 1100;
  await t2.sync();
  check('a charge is never hidden by a logged payment', bankEntries(t2.db).length === 1 && bankEntries(t2.db)[0].type === 'charge', bankEntries(t2.db));
}

// 6. Live-Worker behavior that must survive the merge.
{
  // A card deleted in the app is not brought back by a sync.
  const t = setup({ cards: [], history: [], cardDeletions: [{ id: 'plaid_acct-123', deleted: true }] });
  const r = await t.sync();
  check('deleted card stays deleted', r.cardsSkippedAsDeleted === 1 && t.db.payload.cards.length === 0, r);

  // CORS: app routes only allow the app's site; bookmarklet routes allow any site.
  const call = (path, init = {}) => worker.fetch(new Request('https://w.test' + path, { ...init, headers: { 'x-app-secret': 'app', 'Content-Type': 'application/json', ...(init.headers || {}) } }), t.env);
  const appRes = await call('/connections');
  check('app routes only allow the app site', appRes.headers.get('Access-Control-Allow-Origin') === 'https://leonrich-crypto.github.io');
  const pre = await worker.fetch(new Request('https://w.test/sync-balances', { method: 'OPTIONS' }), t.env);
  check('preflight answers with the app site', pre.status === 204 && pre.headers.get('Access-Control-Allow-Origin') === 'https://leonrich-crypto.github.io');
  const bad = await worker.fetch(new Request('https://w.test/connections', { headers: { 'x-app-secret': 'nope' } }), t.env);
  check('wrong secret still refused', bad.status === 401);

  // Bookmarklet write also drops an old synced secret, and gets an open CORS header.
  t.db.payload.plaidAppSecret = 'should-go';
  const lr = await call('/loyalty-update', { method: 'POST', body: JSON.stringify({ program: 'Example Rewards', balance: 1000 }) });
  const lj = await lr.clone().json();
  check('loyalty update works and allows any site', lj.ok && lr.headers.get('Access-Control-Allow-Origin') === '*', lj);
  check('loyalty update drops the secret', !('plaidAppSecret' in t.db.payload));
}

// 7. A bank that needs a new sign-in is reported with its connection id and code.
{
  const t = setup({ cards: [card], history: [] });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => String(url).endsWith('/liabilities/get')
    ? new Response(JSON.stringify({ error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'login required' }), { status: 400 })
    : realFetch(url, opts);
  const r = await t.sync();
  const e = (r.connectionErrors || [])[0] || {};
  check('login error names the connection and code', e.item_id === 'item1' && e.code === 'ITEM_LOGIN_REQUIRED', r.connectionErrors);
}

// 9. Reconnecting a bank: Plaid gives the same card a new account id. Match it by
//    last 4 digits at the same bank instead of adding a copy.
{
  const old = { id: 'plaid_oldacct1', name: 'My Card', color: '#123456', plaidAccountId: 'oldacct1xyz', plaidMask: '1111', plaidInstitution: 'Test Bank', balance: 500, lastPlaidBalance: 500 };
  const t = setup({ cards: [old], history: [] }, [{ id: 'newacct9xyz', mask: '1111', balance: 450 }]);
  const r = await t.sync();
  const cs = t.db.payload.cards;
  check('reconnect does not add a copy', r.ok && cs.length === 1, cs.map(c => c.id));
  check('account list in KV filled in by the sync', JSON.parse(t.kv.m.get('account-aliases') || '{}').newacct9xyz === 'plaid_oldacct1', t.kv.m.get('account-aliases'));
  check('reconnect updates the original card and keeps its name', cs[0].id === 'plaid_oldacct1' && cs[0].name === 'My Card' && cs[0].balance === 450, cs[0]);
  check('new account id remembered on the card', (cs[0].plaidAltIds || []).includes('newacct9xyz'), cs[0].plaidAltIds);
  check('reconnect drop logged once on the original card', bankEntries(t.db).length === 1 && bankEntries(t.db)[0].cardId === 'plaid_oldacct1', bankEntries(t.db));
}

// 10. After a copy is removed (its id tombstoned) and its account moved onto the
//     original card, the original keeps updating; the old account id still works too.
{
  const orig = { id: 'plaid_oldacct1', name: 'My Card', plaidAccountId: 'newacct9xyz', plaidAltIds: ['oldacct1xyz'], balance: 500, lastPlaidBalance: 500 };
  const t = setup({ cards: [orig], history: [], cardDeletions: [{ id: 'plaid_newacct9', deleted: true, updatedAt: '2026-12-06T00:00:00Z', name: 'Copy' }] },
    [{ id: 'newacct9xyz', mask: '1111', balance: 480 }, { id: 'oldacct1xyz', mask: '1111', balance: 480 }]);
  const r = await t.sync();
  const cs = t.db.payload.cards;
  check('tombstoned copy id does not block the original card', r.ok && cs.length === 1 && cs[0].balance === 480 && !r.cardsSkippedAsDeleted, { cs, r });
  check('two connections to the same card log one change', bankEntries(t.db).length === 1, bankEntries(t.db));
}

// 11. Two different cards that share last 4 digits are never guessed at.
{
  const a = { id: 'plaid_aaaaaaaa', name: 'A', plaidAccountId: 'aaaaaaaa1', plaidMask: '2222', plaidInstitution: 'Test Bank', balance: 1, lastPlaidBalance: 1 };
  const b2 = { id: 'plaid_bbbbbbbb', name: 'B', plaidAccountId: 'bbbbbbbb1', plaidMask: '2222', plaidInstitution: 'Test Bank', balance: 2, lastPlaidBalance: 2 };
  const t = setup({ cards: [a, b2], history: [] }, [{ id: 'cccccccc1', mask: '2222', balance: 3 }]);
  await t.sync();
  check('ambiguous last 4 digits make a new card, not a wrong match', t.db.payload.cards.length === 3 && t.db.payload.cards[0].balance === 1 && t.db.payload.cards[1].balance === 2);
}

// 12. Card names: a generic bank label never becomes the card name when better is known.
{
  const t = setup({ cards: [], history: [] }, [
    { id: 'n1aaaaaaaa', name: 'Ultimate Rewards®', official: 'Freedom Card', mask: '1234', balance: 10 },
    { id: 'n2bbbbbbbb', name: 'Ultimate Rewards®', mask: '5678', balance: 20 },
    { id: 'n3cccccccc', name: 'Travel Card', mask: '9999', balance: 30 }]);
  const r = await t.sync();
  const names = t.db.payload.cards.map(c => c.name);
  check('generic label uses the product name', names.includes('Freedom Card'), names);
  check('generic label without a product name gets the last 4 digits', names.includes('Ultimate Rewards® ••5678'), names);
  check('a specific bank name is kept', names.includes('Travel Card'), names);
  check('bank report uses the same names', r.connectionDetails[0].creditAccountBalances.map(x => x.name).includes('Freedom Card'), r.connectionDetails[0].creditAccountBalances);
}
// 13. A card named with a generic label gets the better name later; a name you typed never changes.
{
  const g = { id: 'plaid_g1', name: 'Ultimate Rewards®', plaidAccountId: 'g1xxxxxxxx', balance: 1, lastPlaidBalance: 1 };
  const mine = { id: 'plaid_m1', name: 'My Freedom', plaidAccountId: 'm1xxxxxxxx', balance: 1, lastPlaidBalance: 1 };
  const t = setup({ cards: [g, mine], history: [] }, [
    { id: 'g1xxxxxxxx', name: 'Ultimate Rewards®', official: 'Freedom Flex Card', mask: '1111', balance: 1 },
    { id: 'm1xxxxxxxx', name: 'Ultimate Rewards®', official: 'Sapphire Card', mask: '2222', balance: 1 }]);
  await t.sync();
  const byId = Object.fromEntries(t.db.payload.cards.map(c => [c.id, c.name]));
  check('generic card name upgraded', byId.plaid_g1 === 'Freedom Flex Card', byId);
  check('your own card name is never changed', byId.plaid_m1 === 'My Freedom', byId);
}
// 14. The account list kept in KV wins even if a device wrote back an old copy of a card.
{
  const orig = { id: 'plaid_orig0001', name: 'Mine', plaidAccountId: 'oldaccount1', balance: 100, lastPlaidBalance: 100 };
  const t = setup({ cards: [orig], history: [], cardDeletions: [{ id: 'plaid_newaccou', deleted: true, updatedAt: '2026-12-06T00:00:00Z' }] },
    [{ id: 'newaccount1', balance: 90 }]);
  t.kv.m.set('account-aliases', JSON.stringify({ newaccount1: 'plaid_orig0001' }));
  const r = await t.sync();
  const cs = t.db.payload.cards;
  check('KV account list routes the new account to the original card', r.ok && cs.length === 1 && cs[0].balance === 90 && (cs[0].plaidAltIds || []).includes('newaccount1'), { cs, r });
}

// 15. The bank's rate (20% in the fake bank) fills in a missing one, never one you typed.
{
  const aprAfter = async (extra) => {
    const t = setup({ cards: [{ ...card, ...extra }], history: [] });
    const r = await t.sync();
    return { c: t.db.payload.cards[0], r };
  };
  let x = await aprAfter({ apr: 0 });
  check('0% with no promo is filled from the bank', x.c.apr === 20 && x.c.plaidApr === 20, x.c);
  x = await aprAfter({ apr: null, aprNeedsReview: true });
  check('missing rate is filled and no longer needs review', x.c.apr === 20 && !('aprNeedsReview' in x.c) && !x.r.cardsNeedingAprReview?.includes('Test Card'), x);
  x = await aprAfter({ apr: 25.5 });
  check('a rate you typed is kept', x.c.apr === 25.5 && x.c.plaidApr === 20, x.c);
  x = await aprAfter({ apr: 0, promoApr: 0, promoUntil: '2027-04-01' });
  check('0% with a promo set up is kept', x.c.apr === 0, x.c);
}

// 16. Checking/savings balances and transactions from the bank.
{
  const tx = (id, amount, extra) => ({ transaction_id: id, account_id: 'chk-1', amount, date: '2026-12-01', authorized_date: '2026-11-30', name: 'RAW ' + id, merchant_name: 'Shop ' + id, pending: false, personal_finance_category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_GROCERIES' }, ...extra });
  const pages = [];
  const seen = [];
  const fake = {
    accounts: () => ({ accounts: [
      { account_id: 'acct-1234567890', type: 'credit', subtype: 'credit card', balances: { current: 900 } },
      { account_id: 'chk-1', type: 'depository', subtype: 'checking', name: 'Everyday Checking', mask: '0001', balances: { current: 1500.5, available: 1400 } }] }),
    sync: (body) => { seen.push(body.cursor || null); return pages.shift(); }
  };
  const t = setup({ cards: [card], history: [] }, null, fake);
  pages.push({ added: [tx('t1', 42.1)], modified: [], removed: [], next_cursor: 'c1', has_more: true },
             { added: [tx('t2', -500, { personal_finance_category: { primary: 'LOAN_PAYMENTS' } })], modified: [], removed: [], next_cursor: 'c2', has_more: false });
  let r = await t.sync();
  const p = t.db.payload;
  check('checking account saved with balance', r.ok && p.bankAccounts.length === 1 && p.bankAccounts[0].current === 1500.5 && p.bankAccounts[0].subtype === 'checking', p.bankAccounts);
  check('all pages of transactions saved', p.bankTransactions.length === 2 && p.bankTransactions.some(x => x.id === 't1' && x.name === 'Shop t1' && x.amount === 42.1 && x.date === '2026-11-30' && x.category === 'FOOD_AND_DRINK'), p.bankTransactions);
  check('cursor saved after the payload', JSON.parse(t.kv.m.get('transaction-cursors')).item1 === 'c2');
  check('bank marked as sharing transactions', JSON.parse(t.kv.m.get('bank-status')).item1.transactions === 'ok' && r.bankStatus.item1.bankAccounts === 1);
  check('statement date saved on the card', p.cards[0].lastStatementDate === '2026-11-20', p.cards[0]);

  // Next sync starts from the saved cursor; changes and removals apply.
  pages.push({ added: [], modified: [tx('t1', 45)], removed: [{ transaction_id: 't2' }], next_cursor: 'c3', has_more: false });
  t.db.payload.bankTransactions = []; // a device wrote back an old copy
  r = await t.sync();
  const q = t.db.payload.bankTransactions;
  check('second sync uses the saved cursor', seen[seen.length - 1] === 'c2', seen);
  check('changed and removed transactions applied; old copy healed', q.length === 1 && q[0].amount === 45, q);

  // Mid-paging change at the bank: start again from the saved cursor once.
  pages.push({ added: [tx('t3', 5)], modified: [], removed: [], next_cursor: 'cx', has_more: true },
             { error: { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' } },
             { added: [tx('t3', 5)], modified: [], removed: [], next_cursor: 'c4', has_more: false });
  r = await t.sync();
  check('restarts paging after a mid-sync change', r.ok && t.db.payload.bankTransactions.length === 2 && JSON.parse(t.kv.m.get('transaction-cursors')).item1 === 'c4', t.db.payload.bankTransactions);
}
// 17. A bank that hasn't agreed to share transactions: noted, cards still sync.
{
  const fake = { accounts: () => ({ accounts: [] }), sync: () => ({ error: { error_code: 'ADDITIONAL_CONSENT_REQUIRED' } }) };
  const t = setup({ cards: [card], history: [] }, null, fake);
  const r = await t.sync();
  check('cards still sync when transactions need consent', r.ok && t.db.payload.cards[0].balance === 900, r);
  check('bank marked as needing consent', r.bankStatus.item1.transactions === 'needs-consent' && !t.kv.m.get('transaction-cursors')?.includes('item1'), r.bankStatus);
  // A disconnected bank's transactions are dropped.
  t.kv.m.set('bank-transactions', JSON.stringify({ old: { id: 'old', itemId: 'gone', date: '2026-12-01', amount: 1 } }));
  await t.sync();
  check('transactions from a disconnected bank are dropped', !(t.db.payload.bankTransactions || []).some(x => x.id === 'old') && !t.kv.m.get('bank-transactions').includes('"old"'));
}

// 18. Minimums: a bill the bank says is paid ($0 left) keeps the card's usual minimum.
{
  const t = setup({ cards: [card], history: [] });
  await t.sync();
  let c = t.db.payload.cards[0];
  check('minimum owed this bill comes from the bank', c.min === 35 && c.minDue === 35 && c.minDueFor === '2027-01-01' && c.minDueAt, c);
  t.bank.min = 0;
  await t.sync();
  c = t.db.payload.cards[0];
  check('a paid bill sets minDue to 0 but keeps the usual minimum', c.min === 35 && c.minDue === 0, c);
  t.bank.min = 42;
  await t.sync();
  c = t.db.payload.cards[0];
  check('a new bill updates both', c.min === 42 && c.minDue === 42, c);
}

// 19. Disconnecting deletes that bank's data everywhere, and only that bank's.
{
  const today = new Date().toISOString().slice(0, 10), at = '2026-12-20T10:00:00.000Z';
  const make = () => {
    const t = setup({ cards: [card], history: [{ id: 'h', cardId: 'c1', type: 'payment', amount: 5, date: at }], bankDataAt: at,
      bankAccounts: [{ id: 'a1', itemId: 'item1', current: 5 }, { id: 'a2', itemId: 'item2', current: 6 }],
      bankTransactions: [{ id: 't1', itemId: 'item1', date: today }, { id: 't2', itemId: 'item2', date: today }] });
    t.kv.m.set('connections', JSON.stringify([{ item_id: 'item1', access_token: 'one', institution_name: 'Bank One' }, { item_id: 'item2', access_token: 'two', institution_name: 'Bank Two' }]));
    t.kv.m.set('bank-transactions', JSON.stringify({ t1: { id: 't1', itemId: 'item1', date: today }, t2: { id: 't2', itemId: 'item2', date: today } }));
    t.kv.m.set('transaction-cursors', JSON.stringify({ item1: 'x', item2: 'y' }));
    t.kv.m.set('bank-status', JSON.stringify({ item1: {}, item2: {} }));
    const base = globalThis.fetch;
    t.plaidSays = {};
    globalThis.fetch = async (u, o = {}) => {
      if (!String(u).endsWith('/item/remove')) return base(u, o);
      const code = t.plaidSays[JSON.parse(o.body).access_token];
      return new Response(JSON.stringify(code ? { error_code: code } : { removed: true }), { status: code ? 400 : 200 });
    };
    t.drop = async q => (await worker.fetch(new Request('https://w.test/disconnect' + (q || ''), { headers: { 'x-app-secret': 'app' } }), t.env)).json();
    return t;
  };
  let t = make(), r = await t.drop('?item_id=item1');
  const p = t.db.payload;
  check('disconnect removes one bank and keeps the other', r.ok && r.dataDeleted && r.remainingCount === 1 && JSON.parse(t.kv.m.get('connections'))[0].item_id === 'item2', r);
  check('its balances and transactions are gone from the synced data', p.bankAccounts.map(a => a.id).join() === 'a2' && p.bankTransactions.map(a => a.id).join() === 't2', p);
  check('and from the Worker storage', !['bank-transactions', 'transaction-cursors', 'bank-status'].some(k => t.kv.m.get(k).includes('item1')) && t.kv.m.get('bank-transactions').includes('t2'));
  check('cards and history stay; other devices take the new copy', p.cards.length === 1 && p.history.length === 1 && p.bankDataAt === '2026-12-20T10:00:01.000Z' && r.bankDataAt === p.bankDataAt, p.bankDataAt);
  check('lock released after disconnect', !t.kv.m.has('sync-lock'));

  t = make(); t.plaidSays = { one: 'INTERNAL_SERVER_ERROR' }; r = await t.drop();
  check('a bank Plaid did not confirm stays connected and is named', !r.ok && r.failed.length === 1 && /Bank One/.test(r.error) && r.remainingCount === 1 && JSON.parse(t.kv.m.get('connections'))[0].item_id === 'item1' && t.db.payload.bankAccounts.map(a => a.id).join() === 'a1', r);
  t = make(); t.plaidSays = { one: 'ITEM_NOT_FOUND' }; r = await t.drop();
  check('a bank already gone at Plaid counts as removed', r.ok && r.disconnectedCount === 2 && !t.kv.m.has('connections') && !t.db.payload.bankAccounts.length && !t.db.payload.bankTransactions.length, r);
  t = make(); t.kv.m.set('sync-lock', `${Date.now() + 60000}:other`); r = await t.drop();
  check('disconnect waits while a sync is running', !r.ok && r.busy && JSON.parse(t.kv.m.get('connections')).length === 2, r);
}

// 20. A bank that can't be read keeps its last checking balance, marked with its age.
{
  let down = true;
  const fake = { accounts: () => { if (down) throw new Error('bank down'); return { accounts: [{ account_id: 'a1', type: 'depository', subtype: 'checking', name: 'Chk', balances: { current: 9 } }] }; }, sync: () => ({ added: [], modified: [], removed: [], next_cursor: 'c', has_more: false }) };
  const at = '2026-12-20T10:00:00.000Z';
  const t = setup({ cards: [card], history: [], bankDataAt: at, bankAccounts: [{ id: 'a1', itemId: 'item1', current: 5 }, { id: 'zz', itemId: 'gone', current: 7 }] }, null, fake);
  await t.sync(); await t.sync();
  const a = t.db.payload.bankAccounts;
  check('a failed bank keeps its balance and says how old it is', a.length === 1 && a[0].current === 5 && a[0].staleSince === at, a);
  down = false; await t.sync();
  check('and is fresh again once it works', t.db.payload.bankAccounts.length === 1 && t.db.payload.bankAccounts[0].current === 9 && !t.db.payload.bankAccounts[0].staleSince, t.db.payload.bankAccounts);
}

// 21. Live balance: only on request, only banks with checking or savings, never twice in 10 minutes.
{
  const at = '2026-12-20T10:00:00.000Z';
  const t = setup({ cards: [card], history: [], bankDataAt: at, bankTransactions: [{ id: 't1' }],
    bankAccounts: [{ id: 'a1', itemId: 'item1', current: 5, available: 5, staleSince: at }, { id: 'a2', itemId: 'item2', current: 6 }] });
  t.kv.m.set('connections', JSON.stringify([{ item_id: 'item1', access_token: 'one', institution_name: 'Bank One' }, { item_id: 'item2', access_token: 'two', institution_name: 'Bank Two' }, { item_id: 'cards', access_token: 'three', institution_name: 'Cards Only' }]));
  const base = globalThis.fetch, calls = []; let down = ['one', 'two'];
  globalThis.fetch = async (u, o = {}) => {
    if (!String(u).endsWith('/accounts/balance/get')) return base(u, o);
    const b = JSON.parse(o.body); calls.push(b);
    if (down.includes(b.access_token)) return new Response(JSON.stringify({ error_code: 'INSTITUTION_DOWN', error_message: 'down' }), { status: 400 });
    t.db.payload.reserves = [{ id: 'new' }];   // the app saves while the bank is thinking
    return new Response(JSON.stringify({ accounts: [{ account_id: 'a1', balances: { current: 105, available: 100 } }, { account_id: 'other', balances: { current: 1 } }] }));
  };
  const go = async (method = 'POST', key = 'app') => (await worker.fetch(new Request('https://w.test/live-balance', { method, headers: { 'x-app-secret': key } }), t.env)).json();
  check('live check needs the key and POST', !(await go('POST', 'no')).ok && !(await go('GET')).ok && !calls.length);
  let r = await go();
  check('if no bank answers, nothing changes and it can be retried', !r.ok && /Bank One/.test(r.error) && t.db.payload.bankDataAt === at && !t.kv.m.has('live-balance-at'), r);
  down = ['two']; calls.length = 0; r = await go();
  const [a, b] = t.db.payload.bankAccounts;
  check('live balance is saved', r.ok && a.available === 100 && a.current === 105 && a.liveAt === r.bankDataAt && !a.staleSince && t.db.payload.bankDataAt === r.bankDataAt, r);
  check('a bank that did not answer keeps its number and age', b.current === 6 && b.staleSince === at && r.errors.length === 1, b);
  check('changes saved meanwhile are kept', t.db.payload.reserves[0].id === 'new' && t.db.payload.bankTransactions.length === 1);
  check('card-only banks are never asked', calls.length === 2 && calls[0].options.account_ids.join() === 'a1', calls);
  calls.length = 0; r = await go();
  check('a second check within 10 minutes costs nothing', !r.ok && r.tooSoon && !calls.length && !t.kv.m.has('sync-lock'), r);
}

console.log(failed ? `\n${failed} failed` : '\nall passed');

process.exit(failed ? 1 : 0);
