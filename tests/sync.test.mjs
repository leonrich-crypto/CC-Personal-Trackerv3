// Cloud sync and backups, with fake data and a fake cloud (nothing real is contacted).
//   node tests/sync.test.mjs
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const url = pathToFileURL(process.env.APP_HTML || path.join(here, '..', 'index.html')).href;
const CFG = { url: 'https://cloud.test', key: 'k', code: 'test-code' };
const ago = h => new Date(Date.now() - h * 36e5).toISOString();
const card = (o = {}) => ({ id: 'plaid_a', name: 'Test card', color: '#4FA3FF', apr: 20, balance: 100, lastPlaidBalance: 100, min: 25, limit: 1000, categories: [], plaidAccountId: 'acc', dueDate: '2030-01-15', ...o });

let failed = 0;
const check = (name, ok, got) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` (got ${JSON.stringify(got)})`}`); };

const browser = await chromium.launch();
// One device: its own storage, talking to `cloud` ({ row, getStatus }).
async function device(cloud, store = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route(/^https?:/, async r => {
    const q = r.request();
    const h = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (!q.url().startsWith(CFG.url)) return r.abort();
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h });
    if (q.method() === 'GET') return r.fulfill({ status: cloud.getStatus || 200, headers: h, json: cloud.row ? [cloud.row] : [] });
    const [row] = q.postDataJSON();
    cloud.row = { payload: row.payload, updated_at: row.updated_at }; cloud.posts = (cloud.posts || 0) + 1;
    return r.fulfill({ status: 201, headers: h, body: '' });
  });
  await ctx.addInitScript(s => { if (location.protocol === 'file:' && window.name !== 'seeded') { window.name = 'seeded'; Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))); } }, store);
  const page = await ctx.newPage();
  page.on('pageerror', e => check(`page error: ${e.message}`, false));
  page.on('dialog', d => d.accept());
  await page.goto(url);
  await page.waitForTimeout(700);
  return page;
}
const synced = o => ({ 'cc-tracker-sync-config': CFG, ...o });
const wait = (p, ms = 2600) => p.waitForTimeout(ms);
const full = () => ({ payload: { cards: [card({ balance: 400, lastPlaidBalance: 400 })], history: [{ id: 'h1', cardId: 'plaid_a', type: 'charge', amount: 300, date: ago(2) }], reserves: [], rewards: [], achievements: [], celebrated: [], loyaltyPrograms: [{ id: 'l1', name: 'Miles', balance: 1000, lastUpdated: ago(50) }], creditScores: [{ id: 's1', score: 700, date: ago(50) }], cardDeletions: [{ id: 'old', deleted: true, updatedAt: ago(90) }], lastPlaidSyncAt: ago(1), bankAccounts: [{ id: 'b', name: 'Checking', current: 5 }], bankTransactions: [], bankDataAt: ago(1) }, updated_at: ago(1) });

// 1. Connecting an empty device keeps everything in the cloud and brings it down.
{
  const cloud = { row: full() };
  const p = await device(cloud);
  await p.evaluate(c => { document.getElementById('sync-url').value = c.url; document.getElementById('sync-key').value = c.key; document.getElementById('sync-code').value = c.code; document.getElementById('sync-connect-btn').click(); }, CFG);
  await wait(p);
  const c = cloud.row.payload, n = [c.cards.length, c.loyaltyPrograms.length, c.creditScores.length, c.cardDeletions.length, (c.bankAccounts || []).length].join();
  check('connect on an empty device keeps the cloud copy', n === '1,1,1,1,1', n);
  check('connect on an empty device loads the cards', await p.evaluate(() => cards.length === 1 && creditScores.length === 1));
}
// 2. Connecting when the cloud can't be read writes nothing.
{
  const cloud = { row: full(), getStatus: 500 };
  const p = await device(cloud);
  await p.evaluate(c => { document.getElementById('sync-url').value = c.url; document.getElementById('sync-key').value = c.key; document.getElementById('sync-code').value = c.code; document.getElementById('sync-connect-btn').click(); }, CFG);
  await wait(p);
  check('connect with a failed read writes nothing', !cloud.posts && await p.evaluate(() => !getSyncConfig()), cloud.posts);
}
// 3. A device that is a day old takes the newer card instead of overwriting it.
{
  const cloud = { row: full() };
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24), 'cc-tracker-last-plaid-sync-at': ago(25) }));
  await wait(p);
  const g = await p.evaluate(() => [cards[0].balance, cards[0].lastPlaidBalance].join());
  check('stale device takes the newer balance', g === '400,400' && cloud.row.payload.cards[0].balance === 400, g);
}
// 4. An edit survives a bank sync that reached the cloud first, and the bank's numbers survive the edit.
{
  const cloud = { row: full() };
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24), 'cc-tracker-last-plaid-sync-at': ago(25) }));
  await wait(p);
  await p.evaluate(() => { cards[0].apr = 12.5; cards[0].name = 'Renamed'; saveData(); });
  const later = new Date(Date.now() + 500).toISOString();
  const pay = JSON.parse(JSON.stringify(cloud.row.payload));
  Object.assign(pay.cards[0], { balance: 450, lastPlaidBalance: 450 }); pay.lastPlaidSyncAt = later;
  cloud.row = { payload: pay, updated_at: later };
  await wait(p, 3500);
  const c = cloud.row.payload.cards[0], g = [c.name, c.apr, c.balance, c.lastPlaidBalance].join();
  check('edit and bank sync at the same time both survive', g === 'Renamed,12.5,450,450', g);
}
// 4b. A sync that lands while a card editor is open doesn't lose the edit.
{
  const cloud = { row: full() };
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24) }));
  await wait(p);
  await p.evaluate(() => document.querySelector('.due-date-row').click());
  await p.evaluate(() => { document.querySelector('[id^="due-edit-"]').value = '2031-02-03'; });
  const later = new Date(Date.now() + 500).toISOString(), pay = JSON.parse(JSON.stringify(cloud.row.payload));
  pay.history.push({ id: 'h2', cardId: 'plaid_a', type: 'payment', amount: 5, date: ago(1) });
  cloud.row = { payload: pay, updated_at: later };
  await p.evaluate(() => checkForNewerCloudData(getSyncConfig()));
  await p.evaluate(() => { const b = document.querySelector('.due-edit-row button'); if (b) b.click(); });
  await wait(p);
  const g = await p.evaluate(() => cards[0].dueDate);
  check('an open editor survives a sync', g === '2031-02-03' && cloud.row.payload.cards[0].dueDate === g, g);
}
// 5. A failed read before a push must not overwrite; the push goes through later.
{
  const cloud = { row: full() };
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24) }));
  await wait(p);
  cloud.getStatus = 500; const posts = cloud.posts || 0;
  await p.evaluate(() => { loyaltyPrograms[0].balance = 5555; loyaltyPrograms[0].lastUpdated = new Date().toISOString(); saveData(); });
  await wait(p);
  check('failed read stops the push', (cloud.posts || 0) === posts, cloud.posts);
  cloud.getStatus = 200;
  await p.evaluate(() => checkForNewerCloudData(getSyncConfig()));
  await wait(p);
  check('the push is retried, and a miles edit sticks', cloud.row.payload.loyaltyPrograms[0].balance === 5555, cloud.row.payload.loyaltyPrograms[0]);
}
// 6. Restoring a backup brings back a deleted card and entry, and they stay after syncing.
{
  const cloud = { row: full() };
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24) }));
  await wait(p);
  await p.evaluate(() => { window.__b = JSON.parse(JSON.stringify(buildSyncPayload())); setCardDeletion('plaid_a', true); cards = []; history.forEach(h => { h.deleted = true; }); creditScores.forEach(x => { x.deleted = true; }); saveData(); });
  await wait(p);
  await p.evaluate(() => { restoreBackup(window.__b); saveData(); render(); });
  await wait(p);
  const g = await p.evaluate(() => [cards.length, history.filter(h => !h.deleted).length, creditScores.filter(x => !x.deleted).length].join());
  check('a restored backup stays restored', g === '1,1,1' && cloud.row.payload.cards.length === 1, g);
}
// 7. Entries that could inject HTML are dropped.
{
  const g0 = full(); g0.payload.rewards = [{ id: 'x"><img src=x onerror=alert(1)>', cardId: 'plaid_a', amount: 1, date: ago(1) }]; g0.payload.cards[0].color = 'red;"><b>';
  const p = await device({ row: g0 }, synced({ 'cc-tracker-data-ts': ago(24) }));
  await wait(p);
  const g = await p.evaluate(() => [rewards.length, cards[0].color].join());
  check('unsafe ids and colours are dropped', g === '0,#4FA3FF', g);
}
// 8. The plan amount and checking cushion reach the other device, and the newest change wins.
{
  const cloud = { row: full() }; cloud.row.payload.planPrefs = { budget: 700, keep: 300, at: ago(2) };
  const old = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24), 'cc-tracker-plan-budget': 450 }));
  await wait(old);
  const a = await old.evaluate(() => [planPrefs.budget, planPrefs.keep, v2PlanBudget()].join());
  await old.evaluate(() => v2SetBudget(820));
  await wait(old, 3500);
  const b = [cloud.row.payload.planPrefs.budget, cloud.row.payload.planPrefs.keep].join();
  check('plan settings sync, newest wins', a === '700,300,700' && b === '820,300', `${a} | ${b}`);
}
// 9. Each plan setting syncs by its own time: a newer cushion here must not undo a newer amount from elsewhere.
{
  const cloud = { row: full() };
  cloud.row.payload.planPrefs = { budget: 900, keep: 100, strat: 'snowball', at: ago(1), t: { budget: ago(1), keep: ago(9), strat: ago(1), layout: ago(1), cats: ago(1), bills: ago(1) },
    bills: [{ n: 'Car', a: 90, d: 5 }, { n: '', a: 1, d: 1 }], cats: { shop: 'TRAVEL', cafe: 'GENERAL_MERCHANDISE', bad: '<b>' }, layout: { trends: { order: ['score', 'nope', '<img>'], off: ['spend'] }, overview: { off: ['due'] }, evil: { off: ['x'] } } };
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24),
    'cc-tracker-plan-prefs': { budget: 500, keep: 350, strat: 'avalanche', at: ago(0.5), cats: { shop: 'MEDICAL', gym: 'PERSONAL_CARE' }, t: { budget: ago(20), keep: ago(0.5), strat: ago(20), cats: ago(20) } } }));
  await wait(p, 3500);
  const got = await p.evaluate(() => [planPrefs.budget, planPrefs.keep, v2Strategy(), Object.keys(planPrefs.layout).join('+'), planPrefs.layout.trends.order.slice(0, 2).join('+'), planPrefs.layout.trends.off.join('+'), Object.keys(planPrefs.cats).sort().map(k => planPrefs.cats[k]).join('+'), (planPrefs.bills || []).map(b => b.n + b.a).join('+')].join());
  check('each plan setting keeps its newest change', got === '900,350,snowball,trends,score+debt,spend,GENERAL_MERCHANDISE+PERSONAL_CARE+TRAVEL,Car90', got);
}
// 10. Reset clears this device and turns sync off, so the old data can't come back; the cloud copy stays.
{
  const cloud = { row: full() }; const before = JSON.stringify(cloud.row.payload.cards);
  const p = await device(cloud, synced({ 'cc-tracker-cards-v2': [card()], 'cc-tracker-data-ts': ago(24) }));
  await wait(p, 2500);
  const had = await p.evaluate(() => [cards.length, !!localStorage.getItem('cc-tracker-sync-config')].join());
  // A sync that finishes just after the tap must not write the old data back before the page reloads
  await p.evaluate(() => { const c = JSON.stringify(cards), cfg = localStorage.getItem('cc-tracker-sync-config');
    document.getElementById('reset-btn').click();
    localStorage.setItem('cc-tracker-cards-v2', c); localStorage.setItem('cc-tracker-sync-config', cfg); });
  await wait(p, 4000);
  const left = await p.evaluate(() => [cards.length, !!localStorage.getItem('cc-tracker-sync-config')].join());
  const kept = JSON.parse(before).length === (cloud.row.payload.cards || []).filter(c => !c.deleted).length;
  check('reset clears the device and leaves the cloud alone', had === '1,true' && left === '0,false' && kept, `${had} | ${left} | ${kept}`);
}
// Benefits and review decisions are carried in the existing optional sync payload.
{
  const cloud={row:full()}; const older=ago(4), newer=ago(2);
  cloud.row.payload.planPrefs={at:newer,t:{benefits:newer,reviews:newer},
    benefits:[{id:'credit-b',at:newer,cardId:'plaid_a',name:'Travel credit',type:'credit',target:100,used:25,date:'2030-01-01'}],
    reviews:[{id:'txn-a',at:newer,reviewed:false}]};
  const p=await device(cloud,synced({'cc-tracker-cards-v2':[card()],'cc-tracker-data-ts':ago(24),
    'cc-tracker-plan-prefs':{at:older,t:{benefits:older,reviews:older},
      benefits:[{id:'fee-a',at:older,cardId:'plaid_a',name:'Annual fee',type:'fee',target:95,used:0,date:''}],
      reviews:[{id:'txn-a',at:older,reviewed:true},{id:'txn-b',at:older,reviewed:true}]}}));
  await wait(p,3500);
  const checks=await p.evaluate(()=>({benefits:(planPrefs.benefits||[]).map(p=>p.id).sort().join(','),reviewA:planPrefs.reviews?.find(x=>x.id==='txn-a')?.reviewed,reviewB:planPrefs.reviews?.find(x=>x.id==='txn-b')?.reviewed}));
  check('benefits and reviews merge without losing an independent edit',checks.benefits==='credit-b,fee-a'&&checks.reviewA===false&&checks.reviewB===true,checks);
}
await browser.close();
process.exit(failed ? 1 : 0);
