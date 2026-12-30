# Control Center: finish setup later

To pick it up, tell Claude: **"Continue the Control Center setup from control-center/NEXT-STEPS.md on the claude/control-center branch."**

Never paste keys, codes or your email into a chat. They go straight into Cloudflare.

## Already done

- `rewards-agent` and `plaid-bridge` run the new code. Their settings did not change.
- The `control-center` Worker, its D1 database and its 15-minute schedule exist.

- Sign-in is on, for this Worker only, and works. The three sign-in settings and the read-only Cloudflare key (`CF_API_TOKEN`) are saved.
- `rewards-agent` no longer counts a nearly empty page as a good scan.

## Still to do

### 1. Supabase summary (optional, fills in the Database page)
Read `supabase-summary.sql`, then run it in Supabase > SQL Editor. It adds one function and one small private table. It changes no existing table or access rule. Then run the key step at the end of that file and save the result on control-center as a Secret named `SUPABASE_MONITOR_KEY`. Also add the Secrets `SUPABASE_URL` and `SUPABASE_PUBLIC_KEY` (the project address and its public key).

### 2. Processing time
The 15-minute check typically uses about 14 ms. Cloudflare's free guide is 10 ms. No run has been stopped, but trim it if that changes.

### 3. Backup pages
Some programs block the Rewards Agent. It now tries listed backup pages. Check the first runs to see which backups work, and change `BACKUPS` in `rewards-agent/worker.mjs` if one does not.

### 4. After any later change
Everything is merged into `main`. Publish a changed Worker to Cloudflare as well; GitHub does not do it.

## To undo

In Cloudflare, open the Worker > Deployments and roll back: `rewards-agent` to version `029735d1`, `plaid-bridge` to `0649b13d`. The Control Center can be deleted without affecting the tracker.
