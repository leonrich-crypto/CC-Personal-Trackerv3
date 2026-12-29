# Control Center: finish setup later

Paused December 29, 2026. To pick it up, tell Claude: **"Continue the Control Center setup from control-center/NEXT-STEPS.md on the claude/control-center branch."**

Never paste keys, codes or your email into a chat. They go straight into Cloudflare.

## Already done

- `rewards-agent` and `plaid-bridge` run the new code. Their settings did not change.
- The `control-center` Worker, its D1 database and its 15-minute schedule exist. It refuses everyone until steps 1 and 2 are done.

## Still to do

### 1. Check sign-in
Open the control-center address in a private window (Cloudflare > Workers & Pages > control-center shows it). Cloudflare should ask for your email. If it says "Sign-in is not set up yet" without asking, open the Domains tab and turn on Cloudflare Access for **this Worker only**. Protecting all Workers would stop the tracker's bank sync and phone alerts. Only your email should be allowed.

### 2. Add the sign-in settings
Workers & Pages > **control-center** > Settings > Variables and Secrets > Add. Press **Deploy** at the end, or nothing is saved.

| Name | Type | Value |
|---|---|---|
| `TEAM_DOMAIN` | Text | `https://YOUR-TEAM.cloudflareaccess.com` |
| `POLICY_AUD` | Text | the 64-character Audience (AUD) tag |
| `ALLOWED_EMAIL` | Secret | the email you sign in with |

Both text values are under Manage Cloudflare Access. On December 29 none of the three were on the Worker yet.

### 3. Open the page and sign in
The Overview page should open. Some parts say "Not set up" until steps 4 and 5.

### 4. Add the read-only Cloudflare key
Cloudflare > My Profile > API Tokens > Create Token > Custom token. Permissions: **Account Analytics: Read** and **Workers Scripts: Read**, for your account only. Save it on control-center as a **Secret** named `CF_API_TOKEN`. Do not reuse the deploy key.

### 5. Add the Supabase summary
Read `supabase-summary.sql`, then run it in Supabase > SQL Editor. It adds one function and one small private table. It changes no existing table or access rule. Then run the key step at the end of that file and save the result on control-center as a Secret named `SUPABASE_MONITOR_KEY`. Also add the Secrets `SUPABASE_URL` and `SUPABASE_PUBLIC_KEY` (the project address and its public key).

### 6. Last checks (Claude can do these)
- Every page loads real data, and anything missing says "Not measured".
- The Rewards Agent's hourly scan works with the new model.
- plaid-bridge's daily sync still works.
- Merge the branch into `main`. Until then `main` holds the **old** `rewards-agent/worker.mjs` and `plaid-bridge.js`, so do not paste those from `main` into Cloudflare.

## To undo

In Cloudflare, open the Worker > Deployments and roll back: `rewards-agent` to version `029735d1`, `plaid-bridge` to `0649b13d`. The Control Center can be deleted without affecting the tracker.
