// Accessibility scan (axe-core) of every screen, dark and light, with demo data.
//   npm i --no-save axe-core@4.14.1 playwright@1 && node tests/a11y.test.mjs
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';
const require = createRequire(import.meta.url), { chromium } = require('playwright'), axe = require.resolve('axe-core/axe.min.js');
const app = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html')).href + '?demo=1';
const browser = await chromium.launch();
const open = {
  overview: () => { switchTab('overview'); document.querySelectorAll('.v2-sum:not(.open) .nw-head').forEach(h => h.click()); document.querySelector('.v2s-how').open = true; },
  'due calendar': () => { switchTab('overview'); document.querySelector('[data-toggle-dates]').click(); document.querySelector('.u-cal .on').click(); },
  'card page': () => openCardPage(cards[0].id),
  planner: () => { closeCardPage(); switchTab('planner'); document.querySelector('.v2-fold').open = true; document.querySelector('.v2p-recurring').open = true; document.querySelector('.ab-budget-edit').open=true; document.querySelector('.ab-recurring-more').open=true; document.querySelector('.paynow-extra').open = true; document.querySelector('.paynow-split').open = true; },
  'payment editor': () => document.querySelector('[data-ab-open]').click(),
  'set aside': () => { document.querySelector('[data-ab-apply]').click(); v2PlannerView('cash'); },
  trends: () => { switchTab('trends'); document.querySelectorAll('.v2-sum:not(.open) .nw-head').forEach(h => h.click()); },
  'debt changes': () => document.querySelector('[data-why="used"]').click(),
  rewards: () => switchTab('rewards'), 'which card': () => v2RewardsView('cards'), 'card benefits': () => { v2RewardsView('benefits'); document.querySelector('#finance-benefits details').open=true; },
  activity: () => { switchTab('more'); document.querySelector('#finance-bank-health').open=true; }, settings: () => openV2()
};
const chart = process.env.CHART_JS_PATH;
// label-content-name-mismatch is still experimental in axe and dislikes names that say more than the button does ("Friday, December 25, 1 due").
const rules = { 'label-content-name-mismatch': { enabled: false } };
const scan = async theme => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' })).newPage(), found = [];
  if (chart) await page.route('**/chart.umd.js', r => r.fulfill({ path: chart, contentType: 'application/javascript' }));
  await page.goto(app); await page.waitForFunction(() => document.documentElement.classList.contains('v2-ready'));
  await page.evaluate(t => setV2Theme(t), theme);
  await page.addScriptTag({ path: axe });
  for (const [name, fn] of Object.entries(open)) {
    await page.evaluate(fn); await page.waitForTimeout(500);
    const v = await page.evaluate(async rules => {
      const at = ['#v2-card', '#v2-settings'].find(s => { const e = document.querySelector(s); return e && !e.hidden; }) || 'body';
      const r = await axe.run(at, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'], rules, resultTypes: ['violations'] });
      return r.violations.flatMap(x => x.nodes.map(n => `${x.id}: ${n.target.join(' ')} ${(n.any[0] || n.all[0] || n.none[0] || {}).message || ''}`.slice(0, 260)));
    }, rules);
    v.forEach(x => found.push(`${theme}, ${name}: ${x}`));
  }
  return found;
};
const all = [...new Set((await Promise.all(['dark', 'light'].map(scan))).flat())];
await browser.close();
all.slice(0, 60).forEach(x => console.log('FAIL - ' + x));
console.log(all.length ? `${all.length} problems` : `ok - no accessibility problems on ${Object.keys(open).length} screens, dark and light`);
process.exit(all.length ? 1 : 0);
