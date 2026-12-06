# Improvements

Ranked by what matters most. Items marked **(Leon)** need something done in a dashboard (Supabase, Cloudflare, Resend, Plaid) that Claude Code can't do; write the exact steps for him.

Last reviewed December 5, 2026.

## 1. Security and privacy (do first)

1. **Lock down the Supabase table.** *Done Dec 6: policies `read own row`, `add own row`, `update own row` check `x-sync-code`; the old allow-all policy and 5 old test rows are gone (rows backed up in the private `backup` schema). The sync code is now the password to the row, and the current one is short: change it to a long random one.* Row level security is on, but the only policy is `allow anon read/write` with `USING (true)` and `WITH CHECK (true)`. Anyone with the anon key can read and overwrite every row (6 rows today, most likely old test codes). Options, simplest first:
   - Send the sync code as a header (`x-sync-code`) from the app and Workers, and change the policy to `sync_code = current_setting('request.headers', true)::json->>'x-sync-code'` for select, insert and update. Delete rows that aren't the real sync code.
   - Or route all reads and writes through a small Worker that holds the service key, so the browser never talks to Supabase directly.
   **(Leon)** applies the SQL in Supabase, or approves running it through the Supabase connector.
2. **Stop syncing the Plaid app secret.** *Done Dec 6: code strips it, no saved row contains it, and Leon set a new APP_SECRET in plaid-bridge and cc-push. The app asks for the new one when the Workers reject the old one.* `buildSyncPayload()` includes `plaidAppSecret`, so the plaid-bridge password sits in plain text in Supabase. Remove it from the payload (keep it device-only in `cc-tracker-plaid-app-secret`), strip it from existing rows, then **(Leon)** changes `APP_SECRET` in plaid-bridge and cc-push and enters the new one on each device.
3. **Replace the built-in starter cards.** *Done: `seedCards` is empty, `index (1).html` deleted. Old versions remain in git history.* `seedCards` in the public `index.html` has real-looking card names, balances, limits and due dates. Make the starter set empty, or generic and clearly fake.
4. **Change the Resend key (Leon).** *Done Dec 6: new key from Resend, stored as a Secret in cc-reminder.* It was shown in a screenshot. Make a new key in Resend and save it in cc-reminder as a *Secret*, not a plain variable.
5. **Tighten CORS on plaid-bridge.** *Done in plaid-bridge.js; bookmarklet routes stay open to any site.* It allows `*`. Use `https://leonrich-crypto.github.io` like cc-push does. Its error replies include Plaid diagnostics; fine behind the secret, but drop `clientIdCleanedValue`.

## 2. Getting the numbers right

*Also done Dec 6: reconnecting a bank no longer makes copies of its cards (matched by old account id, the `account-aliases` KV list, or last 4 digits at the same bank), and generic bank labels get the real card name.*

6. **Stop duplicate bank-sync entries at the source.** *Done and deployed Dec 5 (with a daily cron at 12:47 UTC), tested by `tests/plaid-bridge.test.mjs`.* plaid-bridge logs a payment or charge whenever a card's balance changed since the last sync (`lastPlaidBalance`). Two problems:
   - Two syncs running at once (cron plus a manual sync) both see the same old balance and both log the change. Add a KV lock (`sync-lock` key, 2-minute expiry) and give each logged entry an id based on card + old balance + new balance, so a repeat can't be added twice.
   - When Leon logs a payment in the app and the bank later posts it, the balance drop gets logged again. Before logging a drop, skip it if a manual payment on the same card for the same amount (within a few cents) exists in the last 10 days.
   The app's duplicate cleanup (`findDuplicateBankEntries()`) catches these after the fact; fixing the Worker means it rarely has to.
7. **Use real transactions instead of balance changes.** Balance deltas can't tell a $50 charge plus a $50 payment from no activity. Plaid's `/transactions/sync` (needs the Transactions product on the Plaid account) gives real charges with merchants and dates. Bigger change; it would make "Spent this month" and "Safe to spend" exact. **(Leon)** enables the product in Plaid.
8. **Real statement close dates.** Statement tips estimate the close as the due date minus 25 days. Plaid liabilities returns `last_statement_issue_date`; store it on the card in plaid-bridge and compute the next close from it.
9. **Cards showing 0% APR and $0 minimum.** *Done Dec 6: plaid-bridge keeps the bank's rate in `plaidApr` and fills `apr` when the card has none, needs review, or shows a plain 0% with no promo.* Three synced cards have `apr: 0` and `min: 0`. Check whether Plaid really reports 0 or the fields are missing; if missing, set `aprNeedsReview` and show a "Check this card's APR and minimum" prompt instead of trusting 0.
10. **Savings and checking from the bank.** Plaid only pulls credit cards, so savings is typed in by hand. Adding depository accounts (`/accounts/balance/get`) could fill in the savings balance and show "Safe to spend" against the real checking balance. **(Leon)** relinks banks with the right accounts selected.

## 3. Code health

11. **Delete `index (1).html`** (old duplicate) and move `plaid-bridge.js` into `workers/` next to the other two Workers.
12. **One render hook instead of stacked wrappers.** `render()` is wrapped at least twice (duplicate check, Budget tab). Replace with a small `afterRender` list that each feature registers into.
13. **Remove dead code.** There are hidden legacy blocks (for example the old `#savings-box` "interest savings" box) and functions only they use. Remove carefully and check with the smoke test.
14. **Consider splitting the file** (`index.html`, `app.css`, a few `js/*.js` ES modules, still no build step) once the above is done. The single 550 KB file is hard to edit safely. Ask Leon first; GitHub web uploads get more tedious with more files.
15. **Run the smoke test in CI.** *Done Dec 6: `.github/workflows/test.yml` runs both test files on every push.* A GitHub Action that runs `node tests/smoke.mjs` on every push.

## 4. Feature ideas Leon may like

16. **"Over budget" heads-up.** A push when card spending passes 80% and 100% of this pay period's spending money.
17. **Auto-detect paychecks.** If checking accounts are added (item 10), spot payroll deposits and fill in the paycheck plan.
18. **Spending by category.** Cards already have categories; with real transactions (item 7), show where spending money goes each pay period.
19. **Pay the statement balance, not just the minimum.** Make "pay statement balance to avoid interest" the default suggestion on cards whose promo has ended.
20. **Month-end review screen.** *Done Dec 6: the recap screen, opened from Overview or the recap notification.* A short recap page (paid down, saved, spent vs. plan, achievements) to go with the monthly recap notification.
