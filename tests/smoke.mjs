// Smoke test for the Credit Card Payoff Tracker.
// Opens index.html in demo mode (fake data, nothing synced) at phone and desktop
// size, visits every tab, opens the paycheck editor, and checks a few money
// functions. Fails if the page throws any JavaScript error.
//
//   npm i -D playwright@1 && npx playwright install chromium   (once)
//   node tests/smoke.mjs
//
// Optional: CHART_JS_PATH=/path/to/chart.umd.js serves Chart.js from disk when
// the CDN can't be reached. Network failures (fonts, Plaid, CDN) are listed but
// don't fail the test; JavaScript errors do.

import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';
import fs from 'fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const page_ = process.env.APP_HTML || path.join(here, '..', 'index.html');
const url = pathToFileURL(page_).href + '?demo=1';
const chartPath = process.env.CHART_JS_PATH;

const sizes = [
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: 'desktop', viewport: { width: 1440, height: 1000 } }
];

let failed = false;
const browser = await chromium.launch();
for (const size of sizes) {
  const ctx = await browser.newContext({ viewport: size.viewport, isMobile: !!size.isMobile, hasTouch: !!size.hasTouch });
  const page = await ctx.newPage();
  const errors = [];
  const network = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('requestfailed', r => network.push(new URL(r.url()).host));
  if (chartPath) {
    const body = fs.readFileSync(chartPath, 'utf8');
    await page.route('**/chart.umd.js', r => r.fulfill({ body, contentType: 'application/javascript' }));
  }
  await page.goto(url);
  await page.waitForTimeout(1500);

  const tabs = await page.$$eval('.tab-btn[data-tab]', els => [...new Set(els.map(e => e.dataset.tab))]);
  for (const tab of tabs) {
    await page.click(`.tab-btn[data-tab="${tab}"]:visible`);
    await page.waitForTimeout(400);
    const active = await page.$eval('.tab-btn.active', e => e.dataset.tab).catch(() => null);
    if (active !== tab) errors.push(`Tab "${tab}" did not open (active: ${active})`);
  }

  // Budget tab: open and close the paycheck editor.
  if (tabs.includes('budget')) {
    await page.click('.tab-btn[data-tab="budget"]:visible');
    if (await page.isVisible('#pc-edit-btn')) {
      await page.click('#pc-edit-btn');
      if (!(await page.isVisible('#pc-form'))) errors.push('Paycheck editor did not open');
      await page.click('#pc-cancel-btn');
    }
  }

  // Monthly recap: opens from Overview, steps back a month, closes with Escape.
  await page.click('.tab-btn[data-tab="overview"]:visible');
  if (await page.isVisible('#nw-recap-link')) {
    await page.click('#nw-recap-link');
    await page.waitForTimeout(300);
    if (!(await page.isVisible('#recap'))) errors.push('Recap did not open');
    const t1 = await page.textContent('#recap-title');
    if (await page.isEnabled('[data-recap-step="-1"]')) {
      await page.click('[data-recap-step="-1"]');
      if ((await page.textContent('#recap-title')) === t1) errors.push('Recap did not change month');
    }
    const bad = await page.$eval('#recap-body', e => /NaN|undefined|Infinity/.test(e.textContent));
    if (bad) errors.push('Recap shows NaN/undefined');
    await page.keyboard.press('Escape');
    if (await page.isVisible('#recap')) errors.push('Recap did not close');
  } else errors.push('Recap link missing on Overview');

  // Money functions return sane numbers on demo data.
  const checks = await page.evaluate(() => {
    try {
    const out = [];
    const owed = totalOwed();
    if (!Number.isFinite(owed) || owed < 0) out.push(`totalOwed() = ${owed}`);
    const mo = simulateMinimumOnly();
    if (!Number.isFinite(mo.totalInterest) || mo.totalInterest > owed * 10) out.push(`simulateMinimumOnly() interest = ${mo.totalInterest}`);
    if (typeof paycheckReady === 'function' && paycheckReady()) {
      const s = paycheckSplit();
      const parts = s.save + s.bills + s.paydown + s.spend;
      if (Math.abs(parts - s.pay) > 0.01) out.push(`paycheckSplit() parts ${parts} != pay ${s.pay}`);
      if (!(s.next > s.start)) out.push('payPeriodAt(): next payday is not after the last one');
    }
    // Minimums: a paid bill needs nothing this month but still counts later.
    const iso = d => d.toLocaleDateString('en-CA');
    const due = new Date(Date.now() + 10 * 864e5), stmt = new Date(Date.now() - 15 * 864e5);
    const saved = cards.splice(0), savedHist = history.splice(0);
    try {
      const at = new Date().toISOString();
      cards.push({ id: 'tA', name: 'A', balance: 2000, apr: 25, min: 35, minDue: 0, minDueFor: iso(due), minDueAt: at, dueDate: iso(due), statementBalance: 1500, lastStatementDate: iso(stmt) });
      cards.push({ id: 'tB', name: 'B', balance: 800, apr: 20, min: 40, minDue: 40, minDueFor: iso(due), minDueAt: at, dueDate: iso(due), statementBalance: 600, lastStatementDate: iso(stmt) });
      cards.push({ id: 'tC', name: 'C', balance: 300, apr: 28, min: 30, minDue: 30, minDueFor: iso(due), minDueAt: at, dueDate: iso(due), statementBalance: 300, lastStatementDate: iso(stmt) });
      history.push({ id: 'th', cardId: 'tB', type: 'payment', amount: 100, date: new Date(Date.now() - 5 * 864e5).toISOString() });
      const dn = cards.map(minDueNow).join(',');
      if (dn !== '0,0,30') out.push(`minDueNow() = ${dn}, expected 0,0,30 (paid at the bank, paid with Amex-style full minimum, unpaid)`);
      if (statementLeft(cards[1]) !== 500) out.push(`statementLeft() = ${statementLeft(cards[1])}, expected 500`);
      const a = calculateAllocation(35, 'snowball');
      if (a.error || Math.abs(a.plan.reduce((s, p) => s + p.amount, 0) - 35) > 0.01) out.push('calculateAllocation(): paid minimums should not block a $35 plan');
      if (!(usualMonthlyMinimums() >= 105)) out.push(`usualMonthlyMinimums() = ${usualMonthlyMinimums()}, should count every card's usual minimum`);
    } finally {
      cards.splice(0, cards.length, ...saved);
      history.splice(0, history.length, ...savedHist);
    }
    return out;
    } catch (e) {
      return [`Money check threw: ${e && e.message}`];
    }
  }).catch(e => [`Money check could not run: ${e.message}`]);
  errors.push(...checks);

  const hostList = [...new Set(network)];
  console.log(`${size.name}: tabs ${tabs.join(', ')}${hostList.length ? ` | unreachable: ${hostList.join(', ')}` : ''}`);
  if (errors.length) {
    failed = true;
    console.log(`  FAIL\n  - ${errors.join('\n  - ')}`);
  } else {
    console.log('  ok');
  }
  await ctx.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
