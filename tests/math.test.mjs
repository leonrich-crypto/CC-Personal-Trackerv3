// Payoff math on made-up cards: money in always equals money out, whatever the cards look like.
//   npm i --no-save fast-check@5.0.1 playwright@1 && node tests/math.test.mjs
// A failure prints the smallest set of cards that breaks it, and a seed to repeat it.
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url), { chromium } = require('playwright'), fc = require('fast-check');
const app = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html')).href + '?demo=1';
const browser = await chromium.launch(), page = await browser.newPage();
await page.goto(app); await page.waitForFunction(() => document.documentElement.classList.contains('v2-ready'));
await page.evaluate(() => {
  const real = cards, sum = o => Object.values(o).reduce((t, v) => t + Math.max(0, v), 0), near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;
  window.checkMath = x => {
    cards = x.cards.map((c, i) => ({ id: 'c' + i, name: 'Card ' + i, color: '#888888', balance: c.balance / 100, apr: c.apr / 100, min: c.min == null ? 0 : Math.min(c.min, c.balance) / 100, limit: 0,
      dueDate: localISO(new Date(Date.now() + c.due * 864e5)), ...(c.promo ? { promoApr: 0, promoUntil: localISO(new Date(Date.now() + c.promo * 864e5)) } : {}) }));
    try {
      const owed = cards.reduce((t, c) => t + c.balance, 0), budget = Math.ceil(usualMonthlyMinimums()) + x.extra;
      for (const s of ['avalanche', 'snowball', 'hybrid']) {
        const sim = v2Sim(budget, s);
        let paid = 0, prev = null;
        for (const st of sim.steps) {
          if (sum(st.paid) > budget + 0.01) return `${s}: pays more than ${budget} in a month`;
          if (Object.values(st.bal).some(v => v < -0.01)) return `${s}: a balance goes below zero`;
          paid += sum(st.paid); prev = st;
        }
        const end = prev ? sum(prev.bal) : owed;
        if (!near(paid + end, owed + sim.totalInterest, 0.05 + owed * 1e-6)) return `${s}: paid ${paid} + left ${end} is not owed ${owed} + interest ${sim.totalInterest}`;
        if (sim.months < 600 && end > 0.05 * cards.length) return `${s}: finished with ${end} left`;
      }
      const cash=Math.round(owed*x.share*100)/100, bill=125.37, keep=200, paycheck=900.42;
      const scenario=payNowScenario(cash,owed,cards.reduce((a,c)=>a+minDueNow(c),0),bill,keep,paycheck,cash*x.share,50);
      if(!near(scenario.checkingLeft+scenario.pay,cash)||!near(scenario.debtLeft+scenario.pay,owed)||scenario.pay<0||scenario.pay>Math.min(cash,owed)+.01||scenario.nextExtra>scenario.debtLeft+.01||scenario.nextExtra<0)return 'one-time scenario violates cash or debt conservation';
      const amount = Math.round(owed * x.share) / 100, open = Object.fromEntries(cards.map(c => [c.id, c.balance]));
      if (amount >= 1) for (const to of [v2SplitExtra(amount), safeSplit(amount, open)]) {
        const total = to.reduce((t, y) => t + y.pay, 0);
        if (!near(total, amount, 0.02 * cards.length)) return `split of ${amount} adds up to ${total}`;
        if (to.some(y => y.pay > y.c.balance + 0.01)) return 'split pays a card more than it owes';
      }
      return '';
    } catch (e) { return 'threw ' + e.message; } finally { cards = real; }
  };
});
const card = fc.record({ balance: fc.integer({ min: 0, max: 1500000 }), apr: fc.integer({ min: 0, max: 3599 }), min: fc.option(fc.integer({ min: 0, max: 30000 })), due: fc.integer({ min: -5, max: 30 }), promo: fc.option(fc.integer({ min: 1, max: 500 })) });
const world = fc.record({ cards: fc.array(card, { minLength: 1, maxLength: 6 }), extra: fc.integer({ min: 0, max: 3000 }), share: fc.integer({ min: 1, max: 100 }) });
let bad = 0;
const started = Date.now();
try {
  await fc.assert(fc.asyncProperty(world, async x => { const why = await page.evaluate(v => window.checkMath(v), x); if (why) throw new Error(why); }), { numRuns: 2000, interruptAfterTimeLimit: 40000 });
  console.log(`ok - payoff math holds for up to 2000 made-up sets of cards (${((Date.now() - started) / 1000).toFixed(0)}s)`);
} catch (e) { bad = 1; console.log('FAIL - ' + e.message.slice(0, 1500)); }
await browser.close();
process.exit(bad);
