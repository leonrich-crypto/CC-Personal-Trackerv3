# Credit Card Payoff Tracker

A personal app for paying off credit cards, used by one person (Leon), mostly as a Home Screen app on an iPhone and sometimes on desktop. It tracks card balances, plans payoff, splits each paycheck into card payments, savings and spending money, sends phone reminders, and syncs between devices.

- Live site: https://leonrich-crypto.github.io/CC-Personal-Trackerv3/ (GitHub Pages, `main` branch, repo root)
- Demo with fake data: open the site with `?demo=1`. Nothing real is read, saved or synced in demo mode.
- No build step, no framework, no package.json. The app is one HTML file.

## Repo layout

| Path | What it is |
| --- | --- |
| `index.html` | The whole app: CSS, HTML and JS in one file (~11,000 lines). |
| `sw.js` | Service worker: offline copy of the page (network first), shows push notifications. |
| `plaid-bridge.js` | Cloudflare Worker that talks to Plaid and writes card balances into Supabase. |
| `workers/cc-push.js` | Cloudflare Worker that sends Web Push reminders (copy of what is deployed). |
| `workers/cc-reminder.js` | Cloudflare Worker that sends reminder emails and the email unlock code. |
| `workers/cc-widget.js` | Cloudflare Worker, read-only: balances, set-aside cash and totals for the iPhone widget. |
| `widget/payoff-widget.js` | Home Screen widget script Leon pastes into the Scriptable app. |
| `tests/cc-widget.test.mjs` | Node test for cc-widget and the widget script, and that they agree with the app's Copy for widget. |
| `tests/smoke.mjs` | Playwright smoke test: loads the demo at phone and desktop size, opens every tab, fails on JS errors and on errors the app catches and logs, and checks the money math. |
| `tests/sync.test.mjs` | Sync and backup tests with a fake cloud: connect, stale device, failed read, edits during a sync, restore. Run it after any sync change. |
| `tests/plaid-bridge.test.mjs` | Node test for plaid-bridge's balance sync (lock, repeats, already-logged payments) with fake Plaid, Supabase and KV. |
| `IMPROVEMENTS.md` | Known issues and the improvement backlog, in priority order. |

Workers are deployed by pasting code into the Cloudflare dashboard, not with wrangler. Keep the repo copy and the deployed copy the same. If you change a Worker, tell Leon exactly which Worker to update and what (if anything) changes in its settings.

## How the pieces fit

```
iPhone / desktop browser
  index.html  ──localStorage (cc-tracker-* keys)──  this device's copy of all data
      │
      ├─ Supabase table tracker_sync (one row per sync code, payload = all data as JSON)
      │      ▲
      │      └─ plaid-bridge Worker (daily cron + /sync-balances): Plaid liabilities → cards, logs balance changes as history
      │
      ├─ cc-push Worker: app sends upcoming reminders + push subscription; hourly cron sends Web Push
      └─ cc-reminder Worker: daily cron emails due-date reminders (Resend); /unlock-code/* emails a lock-screen code
```

### Supabase
- Project `vgjoawyjtclxewmgwvxe`, table `tracker_sync(sync_code text, payload jsonb, updated_at timestamptz)`.
- The Supabase URL, anon key and sync code are typed in on each device (More tab → sync settings) and stored in `cc-tracker-sync-config`. They are not in the source. Keep it that way.
- Every request sends the sync code as an `x-sync-code` header (app, plaid-bridge, cc-reminder) and row level security only returns or saves the row whose `sync_code` matches it (policies `read own row`, `add own row`, `update own row`; no deletes). A request without the header sees nothing.
- Sync: `buildSyncPayload()` → `pushToCloud()`; `checkForNewerCloudData()` pulls and merges on open and on focus.
- Merge rules: arrays merge with `mergeArraysById()` (union by `id`; `deleted` and `archived` flags are sticky, so a delete on one device wins everywhere). Cards merge one by one (`mergeCard()`): bank-only fields from the newer `lastPlaidSyncAt`, typed fields from the newer `updatedAt`, balance and due date from whichever happened last. `saveData()` stamps `updatedAt` on changed cards; use `saveLocalOnly()` when nothing was edited. A push stops if its pull fails and is retried (`cc-tracker-push-pending`).
- Never hard-delete synced records. Set `deleted: true` (plus a timestamp if useful). A hard delete comes back on the next merge.

### Workers (all on `*.leonrichard074.workers.dev`)
- `plaid-bridge`: routes `/create-link-token`, `/create-update-link-token`, `/exchange-public-token`, `/sync-balances`, `/connections`, `/disconnect`, plus bookmarklet routes `/loyalty-update`, `/cards-list`, `/card-update`; all need the `x-app-secret` header. CORS allows only the app site, except the bookmarklet routes (any site). Daily cron runs the balance sync. A `sync-lock` KV key (2 minutes) stops overlapping syncs; bank entries get ids `bank_<cardId>_<from>_<to>_<day>` and store `bankFrom`/`bankTo`; a drop that matches a payment logged in the app (same card, within 5 cents, last 10 days) is skipped and the payment id is remembered in the `bank-matched` KV key. A bank account is tied to a card by `plaidAccountId`, then `plaidAltIds` (old ids after a bank is connected again), then the `account-aliases` KV key ({ accountId: cardId }, filled on every sync, so a device writing back an old copy can't undo it), then the same last 4 digits (`plaidMask`) at the same bank (`plaidInstitution`). Generic bank labels such as "Ultimate Rewards®" are replaced by the product name or get the last 4 digits; names Leon typed are never changed. The bank's purchase APR is kept in `plaidApr` and fills `apr` only when the card has none, needs review, or shows a plain 0% with no promo set up. Bindings: KV `PLAID_TOKENS` (bank access tokens), secrets `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SYNC_CODE`, `APP_SECRET`. New bank links ask Plaid for `transactions` (which lets Link offer checking and savings) with `liabilities` where the bank has it; `LINK_SETUPS` falls back step by step to cards only. `/create-update-link-token?item_id=…&share=1` opens update mode with `additional_consented_products: ['transactions']` and account selection, for banks connected before. Each sync also reads checking/savings balances (`/accounts/get`) and new transactions (`/transactions/sync`; the full list is kept in KV `bank-transactions`, each bank's place in `transaction-cursors`, saved only after the payload is written; what each bank shares is in `bank-status` and `/connections` reports it). It writes `bankAccounts`, `bankTransactions` (last 120 days, amount positive = money out) and `bankDataAt` into the payload, plus `lastStatementDate` on each card. The bank's minimum is what's still owed on the current bill (Chase and Capital One report $0 once paid), so it goes into `minDue` (with `minDueFor`, the due date, and `minDueAt`); `min` keeps the card's usual minimum and only changes when the bank reports more than $0. A bank that hasn't agreed to share transactions is marked `needs-consent` and never fails the card sync.
- `cc-push`: `GET /vapid-public-key`; `POST /subscribe`, `/unsubscribe`, `/test` (need `X-App-Secret`). Hourly cron. Bindings: KV `PUSH_KV`, secrets `APP_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, variables `VAPID_SUBJECT` (`mailto:` address), `ALLOWED_ORIGIN` (`https://leonrich-crypto.github.io`, no path).
- `cc-reminder`: cron sends email reminders at 14 days and then daily for the last week; `POST /unlock-code/send` and `/unlock-code/verify` for the app lock. Bindings: KV `UNLOCK_KV`, secrets `RESEND_API_KEY`, `REMINDER_EMAIL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SYNC_CODE`, optional `APP_SECRET`. Sends from `onboarding@resend.dev`, which on Resend's free tier only delivers to the account's own email.
- `cc-widget`: `GET /summary` with the `X-Widget-Key` header. Secrets `WIDGET_KEY` (made on the iPhone by the widget script, used nowhere else), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SYNC_CODE`. Refuses everyone if `WIDGET_KEY` is missing. No KV, no cron, no CORS, never writes. Its card names and totals copy `widgetNames()`/`widgetData()` in index.html; change both together. The widget keeps its password, address and last numbers in the iPhone Keychain.

## Map of index.html

Search by these names; line numbers drift.

- CSS: tokens on `:root` (dark theme default, light theme via `data-theme`), then sections marked `/* ===== ... ===== */`: Visual refresh, Summary tiles, Planner/Rewards/More, App feel on phones, Achievements, Celebration, App lock.
- HTML: hero (total owed), then tab panels `data-tab-panel="overview" | "planner" | "rewards" | "more"`, and the bottom tab bar (`.tab-btn[data-tab]`).
- JS, in order:
  - Demo mode (`?demo=1`): in-memory localStorage shim, fetch blocked, sample data.
  - State: `cards`, `history`, `reserves`, `rewards`, `achievements`, `loyaltyPrograms`, `creditScores`, `cardDeletions`.
  - Minimums: `minDueNow(c)` is what's still owed on this bill (0 once paid; also counts payments since `lastStatementDate`, because Amex keeps reporting the full minimum). Use it for anything about the current bill (upcoming, pay buttons, reminders, paycheck split). `statementLeft(c)` is the statement balance minus payments since it closed. Plans use `planMinimum(c, month, …)`: month 1 is `minDueNow`, later months the usual minimum or interest plus 1%, whichever is more (`minimumPaymentFor`). `usualMonthlyMinimums()` is the monthly floor for budget checks.
  - Money math: `totalOwed()`, `owedAt(date)`, `getEffectiveApr(card, monthsFromNow)` (handles promo APR end dates), `calculateAllocation(amount, strategy)`, `simulateAvalanche(budget, strategy)`, `simulateMinimumOnly()` with `minimumPaymentFor()`.
  - Rendering: `render()` draws everything. `renderTiles()`, `renderInsights()`, card list, planner boxes, `pageList()` for paged lists (5 per page, 25 max), `txnRowHtml()` for list rows, `showReminder(title, sub, undo)` is the toast above the tab bar; record payments through `withUndo()` so it offers Undo.
  - Achievements (`ACHIEVEMENT_DEFS`, `achStats()`), mood glow (`getMoodScore()`), trend chart (Chart.js 4.4.1 from cdnjs).
  - Cloud sync, Plaid connect (`PLAID_BRIDGE_URL`), app lock (WebAuthn, email-code fallback via `UNLOCK_WORKER_URL`), phone reminders (`PUSH_WORKER_URL`, `buildReminderSchedule()`, `buildStatementTips()`, `buildMonthlyRecap()`, `buildPaydayReminders()`, `syncReminders()`).
  - Overview blocks (`renderNw()`, called at the end of `render()`): payoff gauge `#nw-progress` (outside the panel, Overview only), `#nw-credit` (credit used rating band, interest, set aside), `#nw-flow` (paid vs charged, last 4 months), `#nw-cards` (card rows; tapping one opens `#nw-allcards`, the fold holding the full editable cards), `#nw-tip` (next best move). On Overview the old hero card, pace line, tiles and first two insight cards are hidden by CSS.
  - Bank data: `bankData` ({ accounts, transactions, at }, device key `cc-tracker-bank-data`) mirrors the payload's `bankAccounts`/`bankTransactions`/`bankDataAt`; `adoptBankData()` keeps the newest copy and `buildSyncPayload()` sends it back so the app never drops it. Overview blocks `#nw-cash` (balances, whether checking covers what is due in 14 days) and `#nw-spend` (this month's purchases by category, recent transactions). `isSpending()` leaves out transfers, card payments and income. Statement tips use `lastStatementDate` when the bank sends it.
  - Rewards tab (`renderRewards()`, `renderLoyaltyPrograms()`): `#rw-hero` total value (cash back + card points at `CARD_POINT_CENTS` 1¢ + miles and points programs at their own cents per point), earned each month (last 6), `#rewards-log-fold` form (opened by `#rw-log-open`), `#rw-cards` by card, `#rw-best` best card per category (from each card's `categories`), `#loyalty-box` miles and points (stale after 60 days), `#rw-activity` recent activity.
  - Monthly recap: `#nw-recap-link` on Overview opens `#recap` (`openRecap(ym)`, data from `buildRecapData(ym)`), one calendar month at a time with ‹ › to step through months; it shows last month during the first 7 days of a month. `?recap=YYYY-MM` opens it (the 1st-of-month recap notification links there; `sw.js` posts the link to an open window). The payment list is named `history`, so use `window.history` for the browser's history.
  - Entrance animation (`animateIn()`, `countUp()`), duplicate bank entry cleanup (`findDuplicateBankEntries()`).
- One debt-free date: the Overview hero and Planner both use `v2PlanFinish(v2PlanBudget())`. Recent pace (`nwDebtFree()`) is only a note under it when it is 2+ months slower.
- Wallet look (Dec 25, 2026): the Overview tab is shown as "Wallet" / "My wallet" (its id is still `overview`). `walletSummary()`/`walletGraph()` draw the top balance graph, `walletRail()` the large cards, `walletArt()` the pictures. `walletPalette(card)` picks one of `WALLET_LOOKS` (8) pictures: the one matching the card's color, or a free one if another card has it, so no two cards look the same until there are more than 8. The due calendar starts closed (`[data-toggle-dates]`). From 900px wide, tabs use two columns.
- Planner layout (Dec 26, 2026, from App Store screenshots of Payoff, Monarch, Copilot, DebtFix and Debt Payoff Tracker): `renderV2Plan()` draws the debt-free date, `v2PlanChart()` (plan line, dashed minimums-only line from `simulateMinimumOnly().totals`, a small card where each is paid off, `#v2p-month` drags it through `v2PlanAt()`), `v2PlanPay()` (`#v2p-amt` typed, `#v2p-slide` dragged, both save `planPrefs.budget`; built once so a redraw never replaces a slider in use), this month's list, `#v2p-steps` payoff dates. Each `#strategy-pick` choice shows its own date and interest (`.st-r`). `#whatif-box` is hidden in the new look; its fold is now "Pick a debt-free month".
- `planPrefs` `{ budget, keep, at }` (`cc-tracker-plan-prefs`): monthly plan amount and what to keep in checking. Also `strat` (payoff order) and `t` (a time per setting). Synced setting by setting, newest time wins (`adoptPlanPrefs()`); change it with `setPlanPrefs()`.
- Safe to pay now (`#v2-safe`, `safeToPay()`, `renderV2Safe()`): `checkingNow()` (the bank's checking balance minus logged payments with no matching withdrawal yet, 5 days at most), minus minimums due in 14 days, minus usual monthly bills (`usualBillsSoon()`, guessed from past checking transactions, monthly or every 1 to 2 weeks, transfers and loans included; own card payments left out; when unsure it holds back), minus `keep` (200 by default). Split by `calculateAllocation()`, the same as Planner. No amount when the bank data is over 3 days old. Names the biggest bill just past the 14 days. Hidden without a checking account; then the tip (`#nw-tip`) shows instead.
- Trends tab (`data-tab-panel="trends"`, new look only, built at start-up by moving existing blocks): Debt over time, "This month" (Used vs paid off, spending, recap), "Your credit" (credit used, score), More detail. Overview keeps what needs doing now, plus `#v2-month-link`, which opens Trends. Five tabs is the most; don't add a sixth. The old look has four tabs and keeps these blocks on Overview.
- Debt chart (new look, `v2StyleChart()`): "You owe", the dashed plan (`v2PlanLine()`, from the 1st of the month the plan amount was last set, with no new charges) and, on Month, last month on the same days (dotted). Call `chart.stop()` before changing its data, or the running first animation draws lines in the wrong place.
- Interest charged (`#nw-interest`): only what the card banks list as interest in transactions, never an estimate.
- What you see (Settings, `V2_LAYOUT`): sections people can hide, and move on Overview and Trends. Saved as `planPrefs.layout`, synced, only known names kept (`cleanLayout()`). A new section on those tabs needs a line in `V2_LAYOUT`. Due soon can't be hidden.
- "10 days later than on Dec 1" on the hero (`v2DateMoved()`): where the plan had you today against where you are, this month only.
- One extra payment (`#v2-once`, in Change your plan): split by `v2SplitExtra()`, same rules as the plan.
- Autopay (`card.autopay`, set by hand in Card details): Due soon stays calm until the date, asks you to check for 3 days after it, then shows late like any card. Never hide an unpaid one. Push reminders don't know about it yet.
- Categories you correct (`planPrefs.cats`, per shop, both devices' lists add up): use `catOf(t)` for spending and card tips; bills, payments and payday read the bank's own `t.category`.
- Leon pays in the bank's app and lets the next sync bring it in. The app can't move money. So bank-linked cards (`bankTracked(c)`: linked, synced in the last 7 days) never show a Log or Pay button. Due soon has "I paid" (`payWait(c)`, `card.payWaitAt`/`payWaitFor`): it waits 5 days for the bank, changes no money, then flags it. Only cards without a bank link use Log.
- `cardFlowMonths()` is the one count of used, interest and paid; each month has `items` behind it. Trends' "Used vs paid off", the recap and Planner all read it; whatever the balances moved beyond that is shown as other changes, never hidden.
- New look: a card tap opens its own page (`openCardPage()`); Edit there opens Card details. Safe to pay has a slider (`safeSplit()`, `v2ExtraEffect()`), Planner's line drags by month (`v2Sim().steps`), Due soon is a calendar (`dueCalendar()`, only after `window.v2Live`, because the first render runs before the bill finder exists). New badges show as a dot on Activity, not a message.
- `POST /live-balance` (button in Cash, `checkLiveBalance()`) calls Plaid's `/accounts/balance/get`, which is billed per call: never call it on a schedule or on open. 10 minute gap (`live-balance-at` in KV).
- `/disconnect` holds the sync lock, deletes that bank's balances and transactions (KV and synced data), and keeps the token if Plaid doesn't confirm. A bank a sync can't read keeps its last accounts with `staleSince`; use `checkingSeenAt()` for the age of the checking balance.
- Reminders: autopay cards get one heads-up 3 days before (push and email), and an email 4 days after if the bank still shows it unpaid. "I paid" quiets both for 5 days except on the due day.
- Add money (Cash on Overview, `cashAddForm()`/`saveCashAdd()`) writes to `reserves`, the same list as Planner's Set aside. `arriving: true` means the bank hasn't shown it yet: `arrivingCash()` counts it in Cash until a matching deposit appears, 7 days at most, and never in Safe to pay.
- Copy for widget (Home, `#nw-widget`, `widgetData()`/`renderNwWidget()`): copies card balances (short names without digits, no $, under 100 characters) and total set-aside cash as plain text. Only the clipboard; no network. Its lines have no $, so hide-amounts covers them with a CSS rule.
- Regular charges (`regularCharges()`, `#nw-subs` on Trends) is only a list; `usualBillsSoon()` is what Safe to pay holds back. Bills added by hand are `planPrefs.bills` (`{n, a, d}`), skipped when the bank already shows the same one.
- `statementNudge()` (Credit used) and the Low rate ending box (60 days ahead) use the same dates as the push reminders.
- Sections left open are remembered per device (`V2_FOLDS`, `cc-tracker-folds`).
- Payday (`nextPayday()`, a guess from regular deposits) and `lowBeforePayday()` feed the line under Safe to pay. No line when no regular paycheck is found.
- Hide amounts (`v2SetHidden()`, eye button, kept on each device): paints over money with a CSS highlight, so text and data never change. Screen readers still read the numbers. Older iPhones without highlights blur the page.
- Design skills in `.claude/skills`: impeccable, plus mobile-native, break-ui, fix-layout-shift, learn-taste, prototype, interrupt-ui and ui-research (emilkowalski/skills, MIT, commit 82d613b).
- Payments this month: `cardFlowMonths()` everywhere (Trends and Planner). Bank transactions win; a payment logged in the last 5 days with no match yet is added.
- Type (new look): seven sizes as `--t-hero` to `--t-cap`, the device's own font (San Francisco on iPhone), Inter only where there is no Apple font. Use the variables, no one-off sizes. `--t-figure` can switch money figures to `ui-rounded`.
- New look (`html.v2`, the default since Dec 17, 2026): `?v2=0` or Settings → "Back to the old look" stores `old` in `cc-tracker-look` on that device; `?v2=1` turns it back on. CSS sections "New look (v2)" and "New look: refined colour and detail", JS block "New look (v2)" at the end: debt-free hero `#v2-hero`, card faces (`renderNwCardFaces()` replaces `renderNwCards`), Settings screen `#v2-settings` (the bank, sync, lock, reminders, deleted cards and backup boxes are moved into it), More tab shown as Activity. Deleted cards can be removed from the list (`forgotten: true`; they stay deleted). Theme in `cc-tracker-theme` is `dark` (default), `light` or `auto` (follows the iPhone; resolved in the head script and by `setV2Theme()`). In demo mode the look and theme switches don't write the real device storage. Layout (new look): Overview puts card faces and Due soon first; Credit, Cash, Spending and Paid vs charged are one-line summaries that open on tap (`renderV2Sums()`, open ones kept in `cc-tracker-nw-open`). Planner opens on `#v2-plan` (this month's amount from `v2PlanBudget()`, saved in `cc-tracker-plan-budget` when the slider moves, else recent payments; split by `calculateAllocation`), with the other planner tools folded (`v2Fold()`). The debt chart shows one Total line, "By card" shows the stack (`v2StyleChart()`). The summary bar (`.hero-card`) is hidden on every tab. On phones, Due soon rows swipe left for "Already paid" (`UPCOMING_SWIPE`). Rewards → "Reset to zero" marks every reward entry deleted (miles programs stay). Planner (new look): `renderV2Plan()` shows the debt-free month and a payoff line with each card's payoff month (`v2Sim()`, the same math as `simulateAvalanche` plus per-card payoff months), the "Each month" stepper was (removed Dec 17 at Leon’s request; the amount changes in the "Monthly amount" fold, linked as "Change ›" under the date), this month's split with how much of each balance it clears, and `#v2-strat-cmp` (what the payoff order is worth in interest). Rewards (new look): `renderV2Rewards()` fills `#v2-rw` (earned this month with a + that opens the log form, which card to use per category, card faces with what each earned); the old `#rw-hero`, `#rw-best`, `#rw-cards` are hidden, activity shows only once something is logged, and the CSV and bookmarklet tools live in Settings → "Miles and points tools" (`#v2-rw-tools`). Rewards also reads the bank's card transactions: `CARD_RATES` holds public reward rates matched on card names (checked Dec 17, 2026; update the `rotating` 5% categories each quarter), `spendBucket()` sorts a purchase by Plaid's detailed category, `bestCardFor()` picks the best card owned, and `rewardsCheck()` drives "Your last 90 days" (what was spent on which card, and what a better card would have earned) and the "Which card to use" tiles. Planner has two pages, Plan and Set aside (`.v2-pseg`, `v2PlannerView()`); the set-aside box (`#reserve-box`) is the Set aside page. Planner's tools are one fold, "Change your plan" (monthly amount, or a debt-free month to work back from, with "Use $X a month"); the old "Split a set amount" box is hidden in the new look. Overview also has "Used vs paid off" (`#nw-month`, `renderNwMonth()`, from `cardFlowMonths()`): this month's card use against payments, all cards together, and the combined limit with percent owed and percent used this month. The header shows the date, year and time and "Welcome back" (`v2Greeting()`). Rewards also has two pages, Earned and Which card (`v2RewardsView()`; `.v2-rw-p2` marks the last 90 days and the category tiles).
- `render()` has been wrapped several times (`render = function () { base(); extra(); }`) to add hooks. If you add another, keep it in a try/catch. Prefer folding new hooks into one place over adding another wrapper.

## Data model (what is stored and synced)

- Card: `id, name, color, balance, limit, apr, min (usual monthly minimum), minDue/minDueFor/minDueAt (from the bank: still owed on this bill), lastStatementDate, dueDate (YYYY-MM-DD), statementBalance, promoApr, promoUntil, categories[], cycleAnchor, cycleStreak, plaidAccountId, lastPlaidBalance, aprNeedsReview, archived, deleted`.
- History entry: `id, cardId, type ('payment' | 'charge'), amount (positive), note, date (ISO), deleted`. Bank-sync entries have `note: 'Auto-detected from bank sync'`, a string id and `bankFrom`/`bankTo` (older ones have numeric ids); dedupe adds `dedupedAt, dupOf`; restored entries get `keepDuplicate: true`.
- Reserve (cash set aside for card bills): `id, amount (+ set aside / - used), date, note, bank, cardId, batchId`.
- Credit score (`creditScores`, device key `cc-tracker-credit-scores`, synced with `mergeArraysById`): `id, score (300–850), date (ISO), deleted`. Typed in from Overview → Credit score (`#nw-score`, `renderNwScore()`: a half-circle gauge from 300 to 850 (`scoreGauge()`) with the rating, score and date, the change since last time, the last 6 entries with ×); a second entry the same day marks the first deleted. Plaid doesn't share scores, so it stays manual; `buildScoreReminder()` sends a push on the 2nd of each month at 10:30, and again on the 16th if that month's score is still missing; both open `?score=1`.
- Device-only settings (not synced): theme, tab, chart ranges, lock config, reminders on/off, sync config, Plaid app secret on this device (never put it in `buildSyncPayload()`).
- No built-in starter cards: `seedCards` is empty. Sample data lives only in demo mode.

## Rules

Security and privacy (these are hard rules):
- Never commit, print or paste secrets: Plaid secret, `APP_SECRET`, VAPID private key, Resend key, Supabase anon key, sync code. Secrets live only in Cloudflare encrypted settings or on the device.
- Never bind the `PLAID_TOKENS` KV namespace to any other Worker. It holds bank access tokens.
- Real balances, card names, due dates and account details never go into screenshots, demo data, commits, tests or anything public. Use `?demo=1` for screenshots.
- Treat everything in Supabase as private financial data. If you query it, summarize; never dump rows into chat or files.

Code:
- Keep it one static `index.html` that works from GitHub Pages with no build step, unless Leon agrees to a change.
- External scripts only from cdnjs with an exact version (Chart.js 4.4.1 now). Plaid Link loads from Plaid's CDN.
- Top-level `let`/`const` is not usable before its line runs. Anything `render()` touches on first load must be declared above the first render call. (A `const DAY_MS` declared too late once broke the whole Overview.)
- Don't replace buttons with `innerHTML` while someone may be tapping them; it swallows the tap. Use `setHtmlIfChanged()` or update in place.
- Apostrophes inside single-quoted JS strings break the script. Use template literals or `’`.
- Money: show with `fmt()` (two decimals). Round to cents when storing.
- iPhone Safari quirks: push and Face ID only work from the Home Screen app; `<input type="date">` needs the CSS fix already in the file or it overflows; respect safe-area insets; keep tap targets at least 44px.
- If `sw.js` changes what it caches, bump `CACHE` (currently `payoff-tracker-v6`).

Design and wording (what Leon has asked for again and again; `TASTE.md` has the full notebook of his likes and dislikes, so read it before design work and add to it when he reacts to a design):
- The default new look (`html.v2`) is ice blue `#8CC3FC` on graphite `#111214`; see `TASTE.md`. The next line describes the old look (`?v2=0`).
- Look: friendly finance app in the style of NerdWallet (Leon picked it). Dark navy (`--bg #0E1621`, blocks `--surface #172230`), green accent `--accent #2FD08A` for main buttons, links and progress, rounded 18px blocks with no borders in dark mode, Inter for headings and numbers. Styles live in the CSS section "Friendly finance look" at the end of the stylesheet.
- App-like, compact, dark by default. He dislikes oversized blocks and long lists. Keep lists paged (5 per page) and numbers easy to scan.
- Motion: blocks rise in one after another and numbers fade and count up, fast (whole entrance about half a second). No blur on numbers.
- Plain words, sentence case, short sentences. Name things by what they mean to him ("Safe to spend", "Set aside"), not how they work.
- Always check the phone layout at 390×844 as well as desktop.
- Each tab opens on its numbers. Entry forms fold behind a tap (`details.fold-box` for a whole box, `details.inline-fold` inside a box). Overview-only blocks (upcoming payments, promo warning, pace) are hidden on other tabs.
- The `+` lives in the header at the top of Overview; the floating `+` appears after scrolling and hides while scrolling down.

## Testing

```bash
npm i -D playwright@1 && npx playwright install chromium   # once
node tests/smoke.mjs                                       # demo mode, phone + desktop, every tab
```

The smoke test fails on any page error. For a change to the money math, also check numbers by hand in the browser console in demo mode (for example `simulateMinimumOnly()`), and test edge cases: a card with no minimum, 0% promo cards, a promo that ends mid-plan, a month end payday.
- `node tests/math.test.mjs` (fast-check: made-up cards, money in equals money out) and `node tests/a11y.test.mjs` (axe-core: every screen, dark and light). Both are installed only in CI, pinned; never load them in the app.

## Working with Leon

- He writes casually and quickly. Read for intent; ask one short question only when a wrong guess would be costly.
- He uploads files through the GitHub web page, so commits are usually "Add files via upload". When you change files, say exactly which files changed and whether a Worker or Cloudflare setting also needs updating.
- Show changes with a phone screenshot when the change is visual.
- Before big redesigns or anything that touches Plaid, Supabase rules or Worker secrets, explain the plan in a few lines and wait for a yes.
