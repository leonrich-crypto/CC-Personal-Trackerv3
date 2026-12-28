// Smoke test for the Credit Card Payoff Tracker.
// Opens index.html in demo mode (fake data, nothing synced) at phone and desktop
// size, visits every tab, opens the sub-pages, and checks a few money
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
  { name: 'desktop', viewport: { width: 1440, height: 1000 } },
  { name: 'old look', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, query: '&v2=0' }
];

let failed = false;
const browser = await chromium.launch();
for (const size of sizes) {
  const ctx = await browser.newContext({ viewport: size.viewport, isMobile: !!size.isMobile, hasTouch: !!size.hasTouch });
  const page = await ctx.newPage();
  const errors = [];
  const network = [];
  page.on('pageerror', e => errors.push(e.message));
  // The app catches errors in its render hooks so one block can't blank the page. They must still fail here.
  page.on('console', m => {
    if (['error', 'warning'].includes(m.type()) && !/Failed to load resource|net::ERR|CORS policy/.test(m.text())) errors.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('requestfailed', r => network.push(new URL(r.url()).host));
  if (chartPath) {
    const body = fs.readFileSync(chartPath, 'utf8');
    await page.route('**/chart.umd.js', r => r.fulfill({ body, contentType: 'application/javascript' }));
  }
  await page.goto(url + (size.query || ''));
  await page.waitForTimeout(1500);

  if (await page.isVisible('.tab-btn[data-tab="trends"]')) {
    const headerChecks = await page.evaluate(() => {
      switchTab('overview');
      const fixed = new Date(2026, 11, 25, 9, 7);
      v2Greeting(fixed);
      const check = document.querySelector('#app-sub time');
      const expected = fixed.toLocaleTimeString('en-US', {hour:'numeric',minute:'2-digit'});
      const result = {
        welcome: document.querySelector('#app-title').textContent === 'Welcome back',
        home: document.querySelector('.tab-btn[data-tab="overview"] .tab-lbl').textContent === 'Home',
        date: check.textContent.includes(fixed.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})),
        time: check.textContent.includes(expected),
        brand: document.querySelector('.sapphire-brand').textContent === 'My Finances'
      };
      v2Greeting(new Date(2026, 11, 25, 9, 8));
      result.updates = document.querySelector('#app-sub time').textContent.includes(new Date(2026, 11, 25, 9, 8).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}));
      switchTab('planner');
      result.section = document.querySelector('#app-title').textContent === 'Planner' && !!document.querySelector('#app-sub time');
      switchTab('overview'); v2Greeting();
      return result;
    });
    for (const [key, ok] of Object.entries(headerChecks)) if (!ok) errors.push('Header: ' + key);
  }

  if (await page.isVisible('.tab-btn[data-tab="trends"]')) {
    const featureChecks = await page.evaluate(() => {
      const out = [], check = (label, ok) => { if (!ok) out.push(label); };
      const stamp = new Date().toISOString();
      check('Bank freshness status present', document.querySelector('#finance-bank-status').textContent.includes('Bank data'));
      const cleaned = cleanFinanceRecords([{id:'bad',at:stamp,cardId:'x',name:'Invalid',type:'credit',target:-1}], 'benefits');
      check('Invalid benefit rejected', cleaned.length === 0);
      const newer = new Date(Date.now()+1000).toISOString();
      const edits = mergeFinanceRecords([{id:'a',at:stamp,reviewed:true},{id:'b',at:stamp,reviewed:true}],
        [{id:'a',at:newer,reviewed:false},{id:'c',at:newer,reviewed:true}], 'reviews');
      check('Review changes merge independently', edits.length === 3 && edits.find(r=>r.id==='a').reviewed===false);
      const tomb = mergeFinanceRecords([{id:'x',at:stamp,name:'Credit',cardId:'demo-travel',type:'credit',target:50,used:20}],
        [{id:'x',at:newer,deleted:true}], 'benefits');
      check('Benefit deletions survive merge', tomb.length===1 && tomb[0].deleted);
      switchTab('rewards'); v2RewardsView('benefits');
      check('Benefits view visible', document.querySelector('#finance-benefits').getClientRects().length>0 && !document.querySelector('#v2-rw').getClientRects().length);
      switchTab('more');
      const list=financeBankHealthRows();
      check('Bank health uses saved Plaid item IDs',list.length>0&&list.every(r=>r.posted>=0&&r.pending>=0));
      check('No transaction review inbox',!document.querySelector('#finance-review')&&!!document.querySelector('#finance-bank-health'));
      const fixture=financeBankHealthRows([{item_id:'a',institution_name:'A',transactions:'ok'},{item_id:'b',institution_name:'B',transactions:'needs-consent'}],null,{at:stamp,accounts:[],transactions:[{id:'1',itemId:'a',date:'2026-12-01'},{id:'1',itemId:'a',date:'2026-12-01'},{id:'2',itemId:'a',pending:true}]});
      check('Bank health distinguishes banks, deduplicates and detects consent',fixture[0].posted===1&&fixture[0].pending===1&&fixture[1].posted===0&&fixture[1].label==='Sharing needed');
      switchTab('trends');check('Trends monthly insights grouped',document.querySelector('.trend-group #nw-month')&&document.querySelector('.trend-group #nw-spend'));
      switchTab('planner'); v2PlannerView('cash');
      const f=financeCashForecast();
      check('Forecast has expected dated events and balances', !!f && f.rows.length>0 && Math.abs(f.checking + f.rows.reduce((n,r)=>n+r.amount,0)-f.balance)<.02);
      check('Forecast limit and lowest point', f.rows.every(r=>r.when>=new Date(new Date().setHours(0,0,0,0)) && r.kind) && f.low<=f.balance && f.low<=f.checking);
      v2SetHidden(true);
      check('Forecast privacy masks numeric amounts', document.querySelector('.finance-forecast-summary')?.textContent.includes('Hidden'));
      v2SetHidden(false); v2PlannerView('plan'); switchTab('rewards');v2RewardsView('earned');switchTab('overview');
      return out;
    });
    errors.push(...featureChecks);
  }

  const tabs = await page.$$eval('.tab-btn[data-tab]', els => [...new Set(els.map(e => e.dataset.tab))]);
  for (const tab of tabs) {
    await page.click(`.tab-btn[data-tab="${tab}"]:visible`);
    await page.waitForTimeout(400);
    const active = await page.$eval('.tab-btn.active', e => e.dataset.tab).catch(() => null);
    if (active !== tab) errors.push(`Tab "${tab}" did not open (active: ${active})`);
  }

  // Sub-pages and Settings, then no broken values anywhere on screen.
  for (const [tab, sel] of [['planner', '[data-v2-pview="cash"]'], ['rewards', '[data-v2-rwview], [data-v2-rview="cards"]'], ['overview', '.sapphire-settings:visible, #v2-gear:visible']]) {
    await page.click(`.tab-btn[data-tab="${tab}"]:visible`);
    const el = page.locator(sel).last();
    if (await el.count() && await el.isVisible()) { await el.click(); await page.waitForTimeout(250); }
    const bad = await page.evaluate(() => (document.body.innerText.match(/.*(NaN|undefined|Infinity|Invalid Date).*/) || [])[0]);
    if (bad) errors.push(`${tab} shows "${bad.slice(0, 80)}"`);
  }
  await page.evaluate(() => { if (document.getElementById('v2-settings')) closeV2(); });

  // Monthly recap: opens from Trends (Overview in the old look), steps back a month, closes with Escape.
  const hasTrends = await page.isVisible('.tab-btn[data-tab="trends"]');
  await page.click(`.tab-btn[data-tab="${hasTrends ? 'trends' : 'overview'}"]:visible`);
  if (hasTrends) {
    for (const id of ['debt-chart', 'nw-month', 'nw-spend', 'nw-credit', 'nw-score', 'overview-more']) {
      if (!(await page.isVisible('#' + id))) errors.push(`#${id} missing on Trends`);
    }
  }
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
  } else errors.push('Recap link missing');

  // Planner and Trends count this month's payments the same way.
  if (hasTrends) {
    const paidNote = await page.evaluate(() => { switchTab('planner'); render(); return [document.querySelector('.v2p-month-paid b').textContent, fmt(cardFlowMonths(1)[0].paid)]; });
    if (!/\$0\.00/.test(paidNote[1]) && paidNote[0] !== paidNote[1]) errors.push(`Planner does not show the ${paidNote[1]} Trends says was paid`);
  }

  // Card page, sliders, due calendar, and the reasons the debt changed all agree with the balances.
  if (hasTrends) {
    const bad = await page.evaluate(async () => {
      const out = [], num = s => parseFloat(String(s).replace(/[^0-9.]/g, '')), q = s => document.querySelector(s), near = (a, b) => Math.abs(a - b) < 0.02;
      const drag = (id, v) => { const i = document.getElementById(id); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); };
      switchTab('overview'); render();
      const c = cards.find(x => x.balance > 0), face = q(`#nw-cards [data-nw-card="${c.id}"]`);
      face.click();
      if (q('#v2-card').hidden || !near(num(q('.cp-current').textContent), c.balance)) out.push('Card page is missing or shows the wrong balance');
      drag('cp-scrub', 5); if (q('.cp-day').textContent === 'Today') out.push('Dragging the card chart did nothing');
      // Sapphire's current balance stays fixed while the chart scrubs; full activity stays on this card.
      if (!near(num(q('.cp-current').textContent), c.balance) || !q('.cp-bal').textContent) out.push('Scrubbing replaced the current balance or lost the historical value');
      const tx = bankData.transactions, acct = c.plaidAccountId;
      try {
        c.plaidAccountId = 'sapphire-test-account';
        bankData.transactions = Array.from({length: 9}, (_, i) => ({accountId:c.plaidAccountId, date:localISO(new Date(Date.now()-i*864e5)),name:'Fixture purchase '+i,amount: i+1})).concat({accountId:'unrelated-test-account',date:localISO(new Date()),name:'Other card fixture',amount:1});
        renderCardPage();
        if(q('.cp-activity').querySelectorAll('li').length!==6 || !q('[data-cp=activity]')) out.push('Recent bank activity did not start compact');
        else {q('[data-cp=activity]').click(); if(q('.cp-activity').querySelectorAll('li').length!==9 || q('.cp-activity').textContent.includes('Other card fixture') || q('#v2-card').hidden) out.push('Full bank activity lost card filtering');}
      } finally { c.plaidAccountId=acct; bankData.transactions=tx; renderCardPage(); }
      try {v2SetHidden(true); if(!q('#cp-scrub').disabled || getComputedStyle(q('.cp-plot')).visibility!=='hidden' || !document.documentElement.classList.contains('v2-hide')) out.push('Card page privacy mode exposes plot or slider');}
      finally {v2SetHidden(false);}
      if(q('#cp-scrub').disabled) out.push('Disabling privacy did not restore chart control');

      q('[data-cp="next"]').click(); if (q('#cp-name').textContent === c.name) out.push('Next card did nothing');
      q('[data-cp="close"]').click(); if (!q('#v2-card').hidden || document.body.classList.contains('v2-sheet-open')) out.push('Card page did not close');
      // Payment logging uses the existing form, with the chosen card preselected.
      openCardPage(c.id,face); q('[data-cp=payment]').click();
      if(!document.body.classList.contains('log-sheet-open') || q('#card-select').value!==String(c.id) || q('#type-select').value!=='payment') out.push('Card log action lost the selected card or payment type');
      q('.sapphire-log-close').click(); if(document.body.classList.contains('log-sheet-open') || !q('.wrap').contains(q('#manual-log-box'))) out.push('Log dialog did not restore the original form');
      if(matchMedia('(min-width:1100px)').matches){
        if(getComputedStyle(q('#tab-bar')).position!=='fixed' || !q('.sapphire-settings').getClientRects().length)out.push('Laptop sidebar is not visible');
        if(q('[data-nav-action=calendar]'))out.push('Standalone calendar shortcut should be removed'); if(!q('[data-toggle-dates]')?.getAttribute('aria-label'))out.push('Payment dates need an accessible inline toggle');
      }

      const x = safeToPay();
      drag('v2s-slide', Math.round(x.amount / 20) * 10);
      const said = num(q('#v2s-pay').textContent), parts = [...document.querySelectorAll('#v2s-out .v2s-row .v')].reduce((t, e) => t + num(e.textContent), 0);
      if (!near(said, parts) || said >= x.amount) out.push(`Safe to pay slider: ${said} splits into ${parts}`);
      render(); if (!near(num(q('#v2s-pay').textContent), said)) out.push('Safe to pay slider jumped back after a redraw');
      drag('v2s-slide', x.amount); if (!near(num(q('#v2s-pay').textContent), x.amount)) out.push('Slider cannot reach the full safe amount');
      q('[data-safe-adjust="-25"]').click(); if (!near(num(q('#v2s-pay').textContent),Math.max(1,x.amount-25))) out.push('Safe preview minus button failed');
      q('[data-safe-adjust="max"]').click(); if (!near(num(q('#v2s-pay').textContent),x.amount)) out.push('Safe preview max button failed');
      if (q('.u-cal')) out.push('Due calendar should start closed');
      q('[data-toggle-dates]').click(); if (!q('.u-cal.month')) out.push('Calendar button did not open the month');
      const day = q('.u-cal .on'); day.click();
      if (q('.u-day').hidden || !q('.u-rows').hidden || !q('.u-day .l')) out.push('Tapping a due day did nothing');
      render(); if (q('.u-day').hidden) out.push('The chosen due day was lost after a redraw');
      q('.u-day [data-due-day=""]').click(); if (q('.u-rows').hidden) out.push('Show all did not bring the list back');
      q('[data-due-month]').click(); if (!q('.u-cal') || q('.u-cal.month')) out.push('Week view missing');
      q('[data-toggle-dates]').click(); if (q('.u-cal')) out.push('Calendar did not close');
      // Every card has its own picture, and it never depends on balances or order
      const real = cards.splice(0);
      for (let i = 0; i < 6; i++) cards.push({ id: 'plaid_t' + i, name: 'T' + i, color: '#4FA3FF', balance: i });
      const looks = () => cards.map(x => [x.id, walletPalette(x)]).sort().join('|'), first = looks();
      if (new Set(cards.map(walletPalette)).size !== 6) out.push('Two cards share a picture');
      cards.reverse().forEach(x => { x.balance = 50 - x.balance; }); if (looks() !== first) out.push('Sorting cards changed their pictures');
      cards.splice(0, cards.length, ...real); render();
      switchTab('planner');
      if (q('#v2-plan').firstElementChild !== q('.paynow-card')) out.push('One-time payment must appear first');
      const cashCase=payNowScenario(2000,3000,200,700,300,1500,1000,400);
      if(cashCase.pay!==1000||cashCase.checkingLeft!==1000||cashCase.debtLeft!==2000||cashCase.afterBills!==300||cashCase.nextExtra!==1500) out.push('One-time cash scenario math incorrect');
      const allCase=payNowScenario(2000,3000,200,700,300,1500,9999,400);
      if(allCase.pay!==2000||allCase.checkingLeft!==0||allCase.afterBills!==-700||allCase.nextExtra!==500||allCase.beforePayday>=0) out.push('All-checking scenario must show shortfall');
      const under=payNowScenario(100,3000,200,700,300,0,50,700);
      if(under.minsLeft!==150||under.nextExtra!==0) out.push('Unpaid minimums not reserved');
      if(q('#paynow-amount')) {
        const prev=v2PlanBudget(), box=q('.paynow-card');
        if(q('#paynow-slide')||q('.paynow-card input[type=range]'))out.push('One-time payment still has a slider');
        for(const pct of [25,50,75]){
          const preset=q('[data-paynow=pct'+pct+']');preset.click();
          if(!near(box._scenario.pay,Math.min(box._scenario.max,Math.round(Math.max(0,checkingNow().checking)*pct)/100))||preset.getAttribute('aria-pressed')!=='true')out.push('Cash percent preset incorrect: '+pct);
        }
        q('[data-paynow=all]').click(); if(!near(box._scenario.pay,box._scenario.max))out.push('Use all checking did not reach its cap');
        const cap=box._scenario.max;q('[data-paynow="-50"]').click();if(!near(box._scenario.pay,Math.max(0,cap-50)))out.push('Payment minus step failed');
        q('[data-paynow="50"]').click();if(!near(box._scenario.pay,cap))out.push('Payment plus step failed');
        q('[data-paynow=protected]').click(); if(!near(box._scenario.pay,box._scenario.protectedPay))out.push('Protected payment did not reserve cash');
        q('#paynow-amount').value='25.13';q('#paynow-amount').dispatchEvent(new Event('change',{bubbles:true}));
        if(!near(box._scenario.pay,Math.min(25.13,box._scenario.max))||v2PlanBudget()!==prev)out.push('One-time payment changed the recurring plan or lost cents');
        q('#paynow-amount').value='$1,234.56';q('#paynow-amount').dispatchEvent(new Event('change',{bubbles:true}));
        if(!near(box._scenario.pay,Math.min(1234.56,box._scenario.max))||q('#paynow-amount').value!==fmt(box._scenario.pay))out.push('Formatted payment entry did not round-trip');
        const valid=box._scenario.pay;q('#paynow-amount').value='oops';q('#paynow-amount').dispatchEvent(new Event('change',{bubbles:true}));
        if(!near(box._scenario.pay,valid))out.push('Invalid payment entry changed the amount');
        q('#paynow-additional').value='500.25';q('#paynow-additional').dispatchEvent(new Event('change',{bubbles:true}));
        q('[data-paynow=all]').click();
        if(!near(box._scenario.pay,Math.min(totalOwed(),Math.max(0,checkingNow().checking+500.25))))out.push('Additional saved cash not used correctly');
        if(!q('#paynow-impact').textContent.includes('With this payment'))out.push('One-time payoff impact missing');
        if(v2PlanBudget()!==prev)out.push('What-if changed recurring budget');
        q('#paynow-additional').value='0';q('#paynow-additional').dispatchEvent(new Event('change',{bubbles:true}));
        q('[data-paynow=protected]').click();
        v2SetHidden(true);if(q('#paynow-amount')||q('#paynow-additional'))out.push('Payment inputs visible in privacy mode');
        v2SetHidden(false);if(!q('#paynow-amount'))out.push('Payment preview did not return after privacy mode');
      }
      if(!q('.v2p-recurring'))out.push('Recurring plan disclosure missing');
      if(q('#paynow-impact')&&!q('#paynow-impact').closest('section'))out.push('Payment impact must be visible');
      q('.v2p-recurring').open=true;
      if (q('.v2p-chart') || !q('.v2p-compare strong') || !q('#v2p-month')?.matches('select')) out.push('Payoff comparison or month selector missing');
      const breakdown = q('.v2p-breakdown');
      if (!breakdown || breakdown.open) out.push('Payment breakdown should start compact');
      if (breakdown) { breakdown.querySelector('summary').click(); render(); if (!q('.v2p-breakdown').open) out.push('Payment breakdown lost its open state'); q('.v2p-breakdown summary').click(); }
      if (!q('[data-v2-pview=cash]').textContent.includes('Cash outlook')) out.push('Cash forecast is not discoverable');
      const steps = v2PlanFinish(v2PlanBudget()).steps;
      drag('v2p-month', 1); const left = [...document.querySelectorAll('.v2p-miles .w')].reduce((t, e) => t + (num(e.textContent) || 0), 0);
      if (!near(left, Object.values(steps[0].bal).reduce((t, v) => t + Math.max(0, v), 0))) out.push('Payoff month shows the wrong balances');
      if (!q('#v2p-read').textContent.includes(fmt(Object.values(steps[0].bal).reduce((t, v) => t + Math.max(0, v), 0)))) out.push('Plan chart reads the wrong total');
      drag('v2p-month', 0);
      // The monthly amount: steps, shortcuts and direct entry update payoff math.
      const priorBudget=v2PlanBudget();
      if(q('#v2p-slide')||q('.v2p-pay input[type=range]'))out.push('Recurring payment still has a slider');
      q('[data-plan-adjust="50"]').click(); if(v2PlanBudget()!==priorBudget+50) out.push('Monthly payment plus button failed');
      q('[data-plan-adjust="-50"]').click(); if(v2PlanBudget()!==priorBudget) out.push('Monthly payment minus button failed');
      const was=v2PlanBudget(),cost=()=>num([...document.querySelectorAll('.v2p-gain span')][0].textContent),c0=cost(),typed=q('#v2p-amt');
      q('[data-plan-adjust="250"]').click();if(v2PlanBudget()!==was+250||cost()>c0+.01)out.push('Monthly shortcut did not improve the plan');
      if(q('#v2p-amt')!==typed)out.push('Amount control was rebuilt');
      typed.value=fmt(was);typed.dispatchEvent(new Event('change',{bubbles:true}));
      if(!near(v2PlanBudget(),was)||!near(cost(),c0))out.push('Typing the monthly amount did not set it');
      q('[data-plan-adjust="min"]').click();if(v2PlanBudget()!==Math.max(1,Math.ceil(usualMonthlyMinimums())))out.push('Minimums shortcut failed');
      typed.value=String(was);typed.dispatchEvent(new Event('change',{bubbles:true}));
      const lo = simulateMinimumOnly(); if (!near(lo.totals[0], totalOwed()) || lo.totals.length !== lo.months + 1) out.push('Minimums-only line does not start at what is owed');
      const pick = q('#strategy-pick .active .st-r'); if (!pick || !near(num(pick.textContent.replace(/^.*?20\d\d/, '')), c0)) out.push('Payoff order shows a different cost than the plan');
      switchTab('trends');
      const v = [...document.querySelectorAll('.nw-ledger > .r .v')].map(e => (/^−/.test(e.textContent) ? -1 : 1) * num(e.textContent)), end = v.pop();
      if (!near(v.reduce((t, n) => t + n, 0), end) || !near(end, totalOwed())) out.push(`Reasons the debt changed do not add up: ${v.join(' ')} = ${end}`);
      const rc = buildRecapData(defaultRecapMonth()), per = k => rc.perCard.reduce((t, r) => t + r[k], 0);
      if (!near(per('paid'), rc.paid) || !near(per('charged'), rc.charged)) out.push('Recap cards do not add up to its totals');
      // Changing your mind halfway: the last tap wins
      const sec = q('#nw-spend'), head = () => sec.querySelector('.nw-head').click(), wait = ms => new Promise(r => setTimeout(r, ms));
      if (!sec.classList.contains('open')) { head(); await wait(500); }
      head(); await wait(60); head(); await wait(600);
      if (!sec.classList.contains('open') || sec.style.overflow || sec.getBoundingClientRect().height < 120) out.push('Section tapped again while closing did not reopen');
      head(); await wait(600); if (sec.classList.contains('open')) out.push('Section did not close');
      switchTab('overview');
      return out;
    });
    errors.push(...bad);
  }

  // Navigation refreshes local model changes without a separate render or bank request.
  if (hasTrends) {
    const bad = await page.evaluate(() => {
      const out = [], q = s => document.querySelector(s);
      switchTab('overview');
      const c = cards.find(x => x.balance > 0), before = c.balance;
      try {
        c.balance += 17.31;
        switchTab('trends');
        if (q('.chart-balance').textContent !== fmt(totalOwed())) out.push('Trends retained an old balance after navigation');
        const owe = chart.data.datasets.find(d => d.label === 'You owe');
        if (Math.abs(owe.data.findLast(v => v != null) - totalOwed()) > .02) out.push('Chart retained an old balance');
        switchTab('overview');
        openCardPage(c.id);
        if (q('.cp-current').textContent !== fmt(c.balance)) out.push('Card did not show latest balance');
        q('[data-cp=next]').click();
        const next = cards.find(x => String(x.id) === cardPageId);
        if (q('.cp-current').textContent !== fmt(next.balance)) out.push('Switching cards retained the previous balance');
        closeCardPage();
      } finally { c.balance = before; render(); }
      switchTab('rewards'); v2RewardsView('earned');
      const old = q('#rw-months [data-earn]:not(:last-child)');
      if (old) {
        old.click();
        const wanted = old.dataset.period, initial = Number(old.dataset.earn);
        const last = rewards.length;
        const d = new Date(wanted); d.setDate(15); d.setHours(12);
        try {
          rewards.push({ id: 'nav-fixture', cardId: c.id, type: 'cashback', amount: 12.34, date: d.toISOString() });
          switchTab('planner'); switchTab('rewards');
          const active = q('#rw-months [aria-pressed=true]');
          if (active?.dataset.period !== wanted || Math.abs(Number(active?.dataset.earn) - initial - 12.34) > .02 ||
              q('.v2rw-top .date').textContent !== fmt(initial + 12.34)) out.push('Rewards month or amount went stale after navigation');
        } finally { rewards.splice(last); render(); }
      }
      return out;
    });
    errors.push(...bad);
  }

  // Debt chart lines sit where the numbers say, and hiding or moving a section works and can be undone.
  if (hasTrends) {
    const bad = await page.evaluate(async () => {
      const out = [], wait = ms => new Promise(r => setTimeout(r, ms));
      switchTab('trends');
      if(!document.querySelector('#v2-chart-compare'))out.push('Comparison control missing');
      if(v2ChartCompare)document.querySelector('#v2-chart-compare').click();
      if(chart.data.datasets.filter(d=>['Plan','Last month'].includes(d.label)).some(d=>!d.hidden))out.push('Comparison lines visible by default');
      document.querySelector('#v2-chart-compare').click();
      if(!v2ChartCompare||chart.data.datasets.filter(d=>['Plan','Last month'].includes(d.label)).some(d=>d.hidden))out.push('Could not show comparison lines');
      for (const r of ['m', '90', '0']) {
        document.querySelector(`#trend-range [data-range="${r === '90' ? '90' : r}"]`).click();
        await wait(500);
        const owe = chart.data.datasets.find(d => d.label === 'You owe'), plan = chart.data.datasets.find(d => d.label === 'Plan');
        if (!plan) { out.push(`No plan line on ${r}`); continue; }
        const i = owe.data.findLastIndex(v => v != null), pt = chart.getDatasetMeta(chart.data.datasets.indexOf(owe)).data[i];
        if (Math.abs(owe.data[i] - totalOwed()) > 0.02) out.push(`Chart ${r} ends at ${owe.data[i]}, owed ${totalOwed()}`);
        if (Math.abs(pt.y - chart.scales.y.getPixelForValue(owe.data[i])) > 2 || Math.abs(pt.x - chart.scales.x.getPixelForValue(i)) > 2) out.push(`Chart ${r} is drawn in the wrong place`);
        if (r === '0' && plan.data[plan.data.length - 1] > 1) out.push('Plan line does not reach zero');
        if (r === 'm' && !chart.data.datasets.some(d => d.label === 'Last month')) out.push('No last month line');
      }
      const monthStart=owedAt(new Date(new Date().getFullYear(),new Date().getMonth(),1));
      if(Math.abs(Number(document.getElementById('nw-month').dataset.net)-(monthStart-totalOwed()))>.02)out.push('Monthly summary must use actual balance change');
      document.querySelector('#v2-chart-compare').click();
      if(v2ChartCompare||chart.data.datasets.filter(d=>['Plan','Last month'].includes(d.label)).some(d=>!d.hidden))out.push('Comparison did not hide');
      if (document.getElementById('nw-interest').hidden) out.push('Interest missing');
      if (!document.querySelector('#nw-spend .nw-cat .d')) out.push('No change per category');
      switchTab('overview'); openV2('layout');
      const shown = id => document.getElementById(id).getBoundingClientRect(), tap = k => document.querySelector(`[data-lay="overview|${k}"]`).click();
      tap('safe|up'); tap('safe|up'); tap('cash|sw');
      const a = shown('v2-safe'), z = shown('nw-cards'); // side by side on a laptop
      if (!(a.top < z.top - 1 || (Math.abs(a.top - z.top) <= 1 && a.left < z.left))) out.push('Moving a section did nothing');
      if (shown('nw-cash').height) out.push('Hidden section still shows');
      if (document.querySelector('[data-lay="overview|due|sw"]')) out.push('Due soon can be hidden');
      document.querySelector('[data-lay="reset||"]').click();
      if (!(shown('nw-cards').top < shown('v2-safe').top) || !shown('nw-cash').height) out.push('Standard layout did not come back');
      closeV2();
      return out;
    });
    errors.push(...bad);
  }

  // Correcting a shop's category moves all its purchases, can be undone, and leaves bills and payday alone.
  if (hasTrends) {
    const bad = await page.evaluate(() => {
      const out = [], now = new Date(), list = () => spendingBetween(new Date(now.getTime() - 100 * 864e5), new Date(now.getTime() + 864e5));
      const of = n => (byCategory(list()).find(x => x[0] === n) || [0, 0])[1], total = () => list().reduce((t, x) => t + x.amount, 0);
      const food = of('Food and drink'), shop = of('Shopping'), all = total(), bills = JSON.stringify(usualBillsSoon(31).map(b => b.amount));
      const sel = document.querySelector('[data-txn-cat="green basket market"]') || out.push('No category picker');
      const pick = v => { const s = document.querySelector('[data-txn-cat="green basket market"]'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); };
      if (out.length) return out;
      pick('GENERAL_MERCHANDISE');
      const moved = of('Shopping') - shop;
      if (!(moved > 200) || Math.abs(food - of('Food and drink') - moved) > 0.01 || Math.abs(total() - all) > 0.01) out.push('Category change is off');
      pick('TRANSFER_OUT');
      if (Math.abs(all - total() - moved) > 0.01) out.push('Not spending still counts');
      if (JSON.stringify(usualBillsSoon(31).map(b => b.amount)) !== bills) out.push('Category change moved the bills');
      pick('');
      if (Math.abs(of('Food and drink') - food) > 0.01) out.push('Category did not go back');
      return out;
    });
    errors.push(...bad);
    const kept = await page.evaluate(async () => { switchTab('overview'); const d = document.getElementById('nw-allcards'); d.open = true; await new Promise(r => setTimeout(r, 100)); const on = v2OpenFolds().includes('#nw-allcards'); d.open = false; await new Promise(r => setTimeout(r, 100)); return on && !v2OpenFolds().includes('#nw-allcards'); });
    if (!kept) errors.push('Open sections are not remembered');
  }

  // Regular charges, bills added by hand, pay before the statement, low rate ending.
  if (hasTrends) {
    const bad = await page.evaluate(() => {
      const out = [], names = regularCharges().map(x => x.t.name).sort().join();
      if (names !== 'Gym Monthly,Power and Light,Rent,StreamBox') out.push(`Regular charges found: ${names}`);
      if (!/was \$13\.99/.test(document.getElementById('nw-subs').textContent)) out.push('Price change missing');
      const sum = () => usualBillsSoon(31).reduce((t, b) => t + b.amount, 0), before = sum(), d = new Date(); d.setDate(d.getDate() + 3);
      if (cleanPlanPrefs({ at: new Date().toISOString(), bills: [{ n: 'ok', a: 5, d: 4 }, { n: 'bad', a: -5, d: 40 }] }).bills.length !== 1) out.push('Bad bills are not dropped');
      setPlanPrefs({ bills: [{ n: '<b>Car</b>', a: 210, d: d.getDate() }] });
      if (Math.abs(sum() - before - 210) > 0.01) out.push('A bill added by hand is not held back');
      document.getElementById('v2-safe').dataset.edit = '1'; renderV2Safe();
      if (document.querySelector('.v2s-bills b')) out.push('Bill name is not escaped');
      const rent = usualBillsSoon(31).find(b => b.name === 'Rent');
      setPlanPrefs({ bills: [{ n: 'My rent', a: rent.amount, d: rent.when.getDate() }] });
      if (Math.abs(sum() - before) > 0.01) out.push('The same bill is counted twice');
      document.querySelector('[data-bill-del]').click();
      if (planPrefs.bills.length || Math.abs(sum() - before) > 0.01) out.push('Removing a bill failed');
      document.getElementById('v2-safe').dataset.edit = ''; renderV2Safe();
      const c = cards[0], old = { b: c.balance, u: c.promoUntil, a: c.promoApr };
      if (document.querySelector('.nw-nudge')) out.push('Statement tip shows with low use');
      c.balance = c.limit * 0.5; const e = new Date(); e.setDate(e.getDate() + 40); c.promoUntil = localISO(e); c.promoApr = 0; render();
      if (!/reports under 30%/.test(document.getElementById('nw-credit').textContent)) out.push('Statement tip missing');
      if (!/a month to clear it first/.test(document.getElementById('promo-warning-banner').textContent)) out.push('Low rate ending missing');
      c.balance = old.b; if (old.u) c.promoUntil = old.u; else { delete c.promoUntil; delete c.promoApr; } if (old.a != null) c.promoApr = old.a; render();
      return out;
    });
    errors.push(...bad);
  }

  // Bank-linked cards: "I paid" waits for the bank and changes no money; it never hides a payment that doesn't land.
  if (hasTrends) {
    const bad = await page.evaluate(() => {
      const out = [], c = cards.find(x => x.plaidAccountId && getUpcomingCards().some(u => u.id === x.id)), log = history.length, bal = c.balance, due = c.dueDate, md = minDueNow(c);
      const row = () => [...document.querySelectorAll('.upcoming-row')].find(r => r.textContent.includes(c.name));
      const btn = () => document.querySelector(`[data-pay-wait="${c.id}"]`), safe = safeToPay().amount;
      if (!btn() || btn().textContent !== 'I paid') return ['Linked card should offer I paid'];
      
      btn().click();
      if (!/waiting for your bank/.test(row().textContent)) out.push('Waiting text missing');
      if (c.balance !== bal || c.dueDate !== due || minDueNow(c) !== md || history.length !== log || safeToPay().amount !== safe) out.push('I paid must not change any money');
      const dueDay = buildReminderSchedule().filter(r => r.id === `${c.id}:${due}:0`);
      if (dueDay.length !== 1 || !/hasn’t shown your payment/.test(dueDay[0].body)) out.push('A paid card needs a due-day reminder in case it never lands');
      if (new Date(due) - Date.now() < 5 * 864e5 && buildReminderSchedule().some(r => r.id === `${c.id}:${due}:3`)) out.push('No early reminders while waiting');
      c.payWaitAt = new Date(Date.now() - 6 * 864e5).toISOString(); render();
      if (!/hasn’t shown a payment/.test(row().textContent) || !row().classList.contains('urgent')) out.push('A payment that never lands must be flagged');
      btn().click(); btn().click();
      if (c.payWaitAt || btn().textContent !== 'I paid') out.push('Undo failed');
      if (document.querySelector('#v2-safe button.v2s-row [style*="' + c.color + '"]')) out.push('Linked card still says Log in Safe to pay');
      const at = bankData.at; bankData.at = new Date(Date.now() - 9 * 864e5).toISOString(); render();
      if (btn()) out.push('With an old sync, logging should come back');
      bankData.at = at; render();
      return out;
    });
    errors.push(...bad);
  }

  // Add money from Cash: saved in Planner's Set aside, and never counted twice.
  if (hasTrends) {
    const bad = await page.evaluate(() => {
      const out = [], box = document.getElementById('nw-cash'), n0 = reserves.length;
      const total = () => box.querySelector('.nw-total').textContent, num = x => Number(x.replace(/[^0-9.]/g, ''));
      const add = (amt, label) => {
        box.querySelector('[data-cash-add]').click();
        document.getElementById('cash-add-in').value = amt; render();
        if (document.getElementById('cash-add-in').value !== String(amt)) out.push('A redraw lost the typed amount');
        [...box.querySelectorAll('[data-cash-place]')].find(b => b.textContent.startsWith(label)).click();
        box.querySelector('[data-cash-save]').click();
        return reserves[reserves.length - 1];
      };
      const near = (a, b) => Math.abs(a - b) < 0.01;
      const t0 = num(total()), safe = safeToPay().amount, chk = bankData.accounts.find(a => a.id === 'demo-chk');
      const r = add(321.5, 'On its way');
      if (!near(num(total()), t0 + 321.5) || safeToPay().amount !== safe) out.push(`On its way: cash ${total()}, safe ${safeToPay().amount}`);
      const t = { id: 'land', accountId: 'demo-chk', itemId: chk.itemId, date: localISO(new Date()), amount: -321.5, name: 'Deposit', category: 'TRANSFER_IN' };
      bankData.transactions.push(t); render();
      if (!near(num(total()), t0)) out.push('A landed deposit is counted twice');
      bankData.transactions.pop(); r.date = new Date(Date.now() - 8 * 864e5).toISOString(); render();
      if (!near(num(total()), t0) || !/no longer counted/.test(box.textContent)) out.push('Money that never lands must drop out');
      r.deleted = true; render();
      const a = add(50, 'Already in'); if (!near(num(total()), t0)) out.push('Money already in the bank must not add to Cash');
      const c = add(40, 'Cash'); if (!near(num(total()), t0 + 40)) out.push('Cash in hand should add to Cash');
      if (reserves.length !== n0 + 3 || !/Cash/.test(document.getElementById('reserve-per-bank-list').textContent)) out.push('Not in Planner set aside');
      reserves.length = n0;
      const live = up => { const at = new Date(Date.now() + 1000).toISOString(); return applyLiveBalance({ bankDataAt: at, bankTransactions: bankData.transactions, bankAccounts: bankData.accounts.map(x => x.id === 'demo-chk' ? { ...x, available: (x.available ?? x.current) + up, current: x.current + up, liveAt: at } : x) }); };
      render();
      const keep = JSON.stringify(bankData), base = num(total());
      const way = add(200, 'On its way'), said = live(180); render();
      if (way.arriving || !near(num(total()), base + 180) || !/up \$180\.00.*landed/.test(said)) out.push(`Live balance with money on its way: ${total()} ${said}`);
      if (!/Live from your bank/.test(box.textContent) || !box.querySelector('[data-cash-live]')) out.push('Live balance not shown');
      const way2 = add(200, 'On its way'); bankData.at = '2020-01-01T00:00:00Z'; live(0);
      if (!way2.arriving) out.push('Money still on its way was marked as landed');
      box.querySelector('[data-cash-live]').click();
      if (!/demo mode/.test(box.textContent)) out.push('Live check must not run in demo');
      bankData = JSON.parse(keep); delete box.dataset.liveMsg;
      reserves.length = n0; delete box.dataset.msg; saveData(); renderReserves(); render();
      return out;
    });
    errors.push(...bad);
  }

  // Autopay, payday, one extra payment and hidden amounts.
  if (hasTrends) {
    const bad = await page.evaluate(() => {
      const out = [], c = cards.find(x => x.autopay), old = c.dueDate;
      const row = days => { const d = new Date(); d.setDate(d.getDate() + days); c.dueDate = localISO(d); render(); const el = [...document.querySelectorAll('.upcoming-row')].find(r => r.textContent.includes(c.name)); return el ? el.textContent + (el.classList.contains('urgent') ? ' URGENT' : '') : ''; };
      const a = row(2), b = row(-2), z = row(-5);
      if (!/Autopay/.test(a) || /URGENT/.test(a)) out.push('Autopay card should be calm before its date');
      if (!/no payment seen yet/.test(b)) out.push('Autopay card just past due should ask to check');
      if (!/5 days late/.test(z) || !/URGENT/.test(z)) out.push('A missed autopay must show as late');
      const far = new Date(); far.setDate(far.getDate() + 20); c.dueDate = localISO(far);
      const auto = buildReminderSchedule().filter(r => r.id.startsWith(`${c.id}:${c.dueDate}:`));
      if (auto.length !== 1 || !/autopay in 3 days/.test(auto[0].title)) out.push(`Autopay should send one heads-up: ${auto.map(r => r.title)}`);
      c.dueDate = old; render();
      const acc = bankData.accounts.find(a => a.id === 'demo-chk');
      acc.staleSince = new Date(Date.now() - 20 * 864e5).toISOString();
      if (!safeToPay().stale) out.push('An old checking balance must not look fresh');
      delete acc.staleSince; render();
      const pay = nextPayday();
      if (!pay || pay.amount !== 1450 || !(pay.when > new Date())) out.push('Payday not found');
      const now = checkingNow().checking, l0 = lowBeforePayday(now, 0), l1 = lowBeforePayday(now, 100);
      if (!(l0.low <= now) || Math.abs(l0.low - l1.low - 100) > 0.01) out.push('Lowest checking point is off');
      const split = v2SplitExtra(300).reduce((t, x) => t + x.pay, 0);
      if (Math.abs(split - 300) > 0.01) out.push(`One extra payment splits to ${split}`);
      const bal = {}, less = {}; cards.forEach(x => { bal[x.id] = less[x.id] = x.balance; }); v2SplitExtra(300).forEach(x => { less[x.c.id] -= x.pay; });
      const p = v2SimDays(850, bal), q = v2SimDays(850, less);
      if (!(q.days < p.days && q.interest < p.interest)) out.push('Paying extra should finish sooner and cost less');
      const legacyText = () => {
        const copy = document.body.cloneNode(true);
        copy.querySelectorAll('#finance-benefits, #finance-bank-health, #finance-forecast, .paynow-card').forEach(el => el.remove());
        return copy.textContent;
      };
      const before = legacyText();
      v2SetHidden(true);
      if (!CSS.highlights.get('v2-money') || CSS.highlights.get('v2-money').size < 10) out.push('Amounts are not hidden');
      if (legacyText() !== before) out.push('Hiding amounts changed legacy page text');
      for (const panel of document.querySelectorAll('#finance-benefits, #finance-bank-health, #finance-forecast, .paynow-card')) {
        if (/\$[\d,.]+/.test(panel.textContent)) out.push('New finance panel leaks amounts in privacy mode: ' + panel.id);
      }
      v2SetHidden(false);
      if (CSS.highlights.has('v2-money')) out.push('Amounts stay hidden');
      return out;
    });
    errors.push(...bad);
  }

  // Money functions return sane numbers on demo data.
  const checks = await page.evaluate(() => {
    try {
    const out = [];
    const owed = totalOwed();
    if (!Number.isFinite(owed) || owed < 0) out.push(`totalOwed() = ${owed}`);
    const mo = simulateMinimumOnly();
    if (!Number.isFinite(mo.totalInterest) || mo.totalInterest > owed * 10) out.push(`simulateMinimumOnly() interest = ${mo.totalInterest}`);
    // The two copies of the payoff math must agree, and the chart must end on what you owe now.
    for (const k of ['avalanche', 'snowball', 'hybrid']) {
      const a = simulateAvalanche(300, k), b = v2Sim(300, k);
      if (a.months !== b.months || Math.abs(a.totalInterest - b.totalInterest) > 0.01) out.push(`${k}: simulateAvalanche ${a.months}/${a.totalInterest} vs v2Sim ${b.months}/${b.totalInterest}`);
    }
    const trend = buildTrendData().totalSeries;
    if (Math.abs(trend[trend.length - 1] - owed) > 0.02) out.push(`chart ends at ${trend[trend.length - 1]}, owed ${owed}`);
    const sel = document.getElementById('card-select');
    sel.value = cards[cards.length - 1].id; render();
    if (sel.value !== String(cards[cards.length - 1].id)) out.push('a redraw changed the card picked in the log form');
    // One debt-free date: Overview and Planner say the same month.
    if (document.getElementById('v2-hero')) {
      const pl = document.querySelector('.v2p-top .date').textContent, h = document.querySelector('#v2-hero .w-target').textContent.replace(/Target|›/g, '').trim();
      if (h !== pl.replace(/^([A-Z][a-z]{2})[a-z]*/, '$1')) out.push(`debt-free date: Overview ${h}, Planner ${pl}`);
      if (document.querySelector('#nw-tip:not([hidden])') && !document.getElementById('v2-safe').hidden) out.push('tip and Safe to pay both show');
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
      // A paid mark must end when the next statement closes, or the next bill is hidden.
      const day = n => iso(new Date(Date.now() + n * 864e5)), when = n => new Date(Date.now() + n * 864e5).toISOString();
      const mark = (paid, stmt, dueIn) => minDueNow({ id: 'tM', name: 'M', balance: 500, apr: 20, min: 35, dueDate: day(dueIn), lastStatementDate: stmt == null ? null : day(stmt), lastMinPaidAt: when(paid) });
      const marks = [mark(-3, -10, 12), mark(-12, -4, 21), mark(-3, null, 40), mark(-20, null, 12)].join(',');
      if (marks !== '0,35,0,35') out.push(`paid marks = ${marks}, expected 0,35,0,35 (this bill paid, new bill after it, and the same without a statement date)`);
      if (statementLeft({ id: 'tB', balance: 500, statementBalance: 600, lastStatementDate: iso(stmt) }) !== 500) out.push('statementLeft() subtracts a payment twice');
      // Due on the 31st: Feb 28, then back to Mar 31.
      const feb = pushDueDateOneCycle({ dueDate: '2027-01-31', cycleAnchor: '2027-01-31' }), mar = pushDueDateOneCycle({ dueDate: feb, cycleAnchor: '2027-01-31' });
      if (feb !== '2027-02-28' || mar !== '2027-03-31') out.push(`due on the 31st goes to ${feb}, then ${mar}`);
      cards.push({ id: 'tD', name: 'D', balance: -200, apr: 20, min: 0 });
      if (totalOwed() !== 3100) out.push(`totalOwed() = ${totalOwed()}, a credit on one card should not lower the total`);
      cards.pop();
      // Avalanche must never cost more interest than Snowball, also when a 0% deal ends partway.
      const promo = new Date(); promo.setMonth(promo.getMonth() + 4);
      // Safe to pay: checking 1000, minimum 30 due, a monthly 100 bill due in 5 days, keep 200.
      const bankWas = bankData, prefsWas = planPrefs;
      const tx = (ago, amount, name, category = 'RENT_AND_UTILITIES') => ({ id: name + ago, accountId: 'chk', date: iso(new Date(Date.now() - ago * 864e5)), amount, name, category });
      const bank = (available, more = []) => { bankData = { at, accounts: [{ id: 'chk', subtype: 'checking', available }, { id: 'sav', subtype: 'savings', current: 9000 }], transactions: [tx(25, 100, 'Power Co 1125'), tx(55, 95, 'Power Co 1025'), tx(5, 40, 'Cafe', 'FOOD_AND_DRINK'), tx(20, 41, 'Cafe', 'FOOD_AND_DRINK'), tx(33, 40, 'Cafe', 'FOOD_AND_DRINK'), tx(25, 500, 'Card pay', 'LOAN_PAYMENTS'), tx(55, 500, 'Card pay', 'LOAN_PAYMENTS'), ...more] }; };
      planPrefs = { keep: 200 };
      bank(1000);
      let sp = safeToPay();
      if (sp.mins !== 30 || sp.billSum !== 100 || sp.amount !== 670) out.push(`safeToPay = mins ${sp.mins}, bills ${sp.billSum}, safe ${sp.amount}; expected 30, 100, 670`);
      if (Math.abs(sp.to.reduce((t, x) => t + x.pay, 0) - sp.amount) > 0.01) out.push('safeToPay split does not add up');
      if (sp.to[0].c.id !== 'tC' || sp.to[0].pay !== 270) out.push(`safeToPay starts with ${sp.to[0].c.id} ${sp.to[0].pay}, expected tC 270 (highest APR, after its minimum)`);
      history.push({ id: 'tl', cardId: 'tA', type: 'payment', amount: 150, date: new Date(Date.now() + 1000).toISOString() });
      if (safeToPay().amount !== 520) out.push(`safeToPay after logging 150 = ${safeToPay().amount}, expected 520`);
      history.pop();
      bank(90); sp = safeToPay();
      if (sp.amount !== 0 || sp.short !== 40) out.push(`safeToPay with 90 = ${sp.amount}, short ${sp.short}; expected 0, 40`);
      bank(90000); sp = safeToPay();
      if (Math.abs(sp.amount - (totalOwed() - 30)) > 0.01) out.push(`safeToPay ${sp.amount} should stop at what is owed`);
      // Bills that must be held back: (name, days ago, amount, category) seen twice or more
      const ago = d => { const x = new Date(); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - d); return x.toLocaleDateString('en-CA'); };
      const billCase = (what, txs, want) => {
        bankData = { at: new Date().toISOString(), accounts: [{ id: 'chk', subtype: 'checking', available: 3000, current: 3000 }],
          transactions: txs.map(([name, d, amount, category], i) => ({ id: 'b' + i, accountId: 'chk', name, date: ago(d), amount, category: category || 'RENT_AND_UTILITIES' })) };
        const got = safeToPay().billSum;
        if (Math.abs(got - want) > 0.01) out.push(`Safe to pay holds ${got} for ${what}, expected ${want}`);
      };
      billCase('Zelle rent', [['Zelle to J Doe JPM99a1', 25, 1500, 'TRANSFER_OUT'], ['Zelle to J Doe JPM77b2', 55, 1500, 'TRANSFER_OUT']], 1500);
      billCase('a car loan', [['Auto Finance', 25, 450, 'LOAN_PAYMENTS'], ['Auto Finance', 55, 450, 'LOAN_PAYMENTS']], 450);
      billCase('rent named by month', [['RENT NOV', 25, 1500], ['RENT OCT', 55, 1500]], 1500);
      billCase('two bills with one name', [['Insurance', 25, 300], ['Insurance', 20, 180], ['Insurance', 55, 300], ['Insurance', 50, 180]], 480);
      billCase('a weekly charge', [3, 10, 17, 24, 31].map(d => ['Daycare', d, 60]), 120);
      billCase('a bill that varies', [['Power', 25, 100], ['Power', 55, 150]], 100);
      billCase('a card payment', [['Credit Card Autopay', 25, 200, 'LOAN_PAYMENTS'], ['Credit Card Autopay', 55, 200, 'LOAN_PAYMENTS']], 0);
      billCase('everyday shopping', [2, 5, 9, 12, 16, 21, 27, 33, 40, 46].map(d => ['Grocer', d, 20 + d]), 0);
      // A logged payment stays out until the bank shows it, and is never taken out twice
      history.push({ id: 'tw', cardId: 'tA', type: 'payment', amount: 150, date: new Date(Date.now() - 20 * 36e5).toISOString() });
      bank(1000); bankData.transactions = [];
      if (safeToPay().checking !== 850) out.push(`checking with a payment still on its way = ${safeToPay().checking}, expected 850`);
      bankData.transactions = [{ id: 'w', accountId: bankData.accounts[0].id, name: 'Payment', date: ago(0), amount: 150, category: 'LOAN_PAYMENTS' }];
      if (safeToPay().checking !== 1000) out.push(`checking once the payment left = ${safeToPay().checking}, expected 1000`);
      history.pop();
      bankData = { at: null, accounts: [], transactions: [] };
      if (safeToPay() !== null) out.push('safeToPay without a checking account should be null');
      bankData = bankWas; planPrefs = prefsWas;
      cards[0].apr = 29.99; cards[0].promoApr = 0; cards[0].promoUntil = iso(promo); cards[1].balance = 1500;
      const av = v2Sim(300, 'avalanche').totalInterest, sn = v2Sim(300, 'snowball').totalInterest;
      if (av > sn + 0.01) out.push(`avalanche interest ${av} > snowball ${sn} with a 0% deal ending`);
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

  // Copy for widget: what lands on the clipboard, and which cards are in it
  await page.evaluate(() => { v2SetHidden(false); switchTab('overview'); Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } }); renderNwWidget(); });
  const copied = {};
  for (const k of ['balances', 'reserved']) {
    await page.evaluate(() => { window.__copied = null; });
    await page.locator(`[data-widget-copy="${k}"]`).click();
    await page.waitForFunction(() => window.__copied !== null, null, { timeout: 3000 }).catch(() => {});
    copied[k] = await page.evaluate(() => window.__copied);
  }
  errors.push(...await page.evaluate(copied => {
    const out = [], keep = cards.slice(), keepR = reserves.slice(), wasDeleted = cardDeletions.slice();
    const text = id => document.getElementById(id).textContent;
    if (copied.balances !== text('wg-balances') || !copied.balances) out.push(`Copy balances copied "${copied.balances}"`);
    if (copied.reserved !== text('wg-reserved') || !/^\d+\.\d\d$/.test(copied.reserved)) out.push(`Copy reserved copied "${copied.reserved}"`);
    const set = (list, r) => { cards.splice(0, cards.length, ...list.map(([name, balance, more], i) => ({ ...keep[0], id: 'w' + i, name, balance, ...more }))); reserves.splice(0, reserves.length, ...r); return widgetData(); };
    try {
      let d = set([['Chase Sapphire 1234', 513.78], ['American Express Blue Cash ••1001', 240], ['Discover it', 90], ['Citi', 0], ['Apple Card', -5], ['Old Card', 50, { archived: true }], ['Gone Card', 60, { deleted: true }]], [{ amount: 700 }, { amount: -50 }, { amount: 99, deleted: true }]);
      if (d.line !== 'Chase 513.78, Amex 240, Discover 90') out.push(`Widget line is "${d.line}"`);
      if (d.reservedText !== '650.00' || d.owed !== 843.78 || d.left !== 193.78) out.push(`Widget totals are ${JSON.stringify(d)}`);
      cardDeletions.push({ id: 'w0', deleted: true }); if (/Chase/.test(widgetData().line)) out.push('Widget line shows a deleted card'); cardDeletions.pop();
      d = set([['Chase Freedom 5555', 20], ['Chase Sapphire 1234', 10], ['Chase', 5]], [{ amount: 100 }]);
      if (d.line !== 'Chase Freedom 20, Chase Sapphire 10, Chase 5' || d.left !== 0) out.push(`Two Chase cards read "${d.line}"`);
      for (const n of [6, 8, 10, 12]) {
        d = set(Array.from({ length: n }, (_, i) => [`Capital One Venture ${i}234`, 1234.56 + i]), []);
        const names = d.line.split(', ').map(x => x.replace(/ [\d.]+$/, ''));
        if (d.line.length >= 100 && !d.tooLong) out.push(`${n} cards make ${d.line.length} characters`);
        if (n < 11 && d.tooLong) out.push(`${n} cards don't fit`);
        if (names.length !== n || new Set(names).size !== n || names.some(x => /\d/.test(x)) || d.line.includes('$')) out.push(`${n} cards read "${d.line}"`);
      }
    } finally { cards.splice(0, cards.length, ...keep); reserves.splice(0, reserves.length, ...keepR); cardDeletions.splice(0, cardDeletions.length, ...wasDeleted); renderNwWidget(); }
    if (document.documentElement.classList.contains('v2')) {
      v2SetHidden(true); if (getComputedStyle(document.getElementById('wg-balances')).visibility !== 'hidden') out.push('Widget amounts show while amounts are hidden'); v2SetHidden(false);
    }
    return out;
  }, copied));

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
