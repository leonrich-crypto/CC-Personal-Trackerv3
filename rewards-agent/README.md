# Independent public rewards agent

Separate Cloudflare Worker; no Plaid, personal balances, Supabase service keys or ChatGPT credentials. The worker reads a rotating list of fixed public websites and uses Workers AI for structured extraction. One source per hour, each source every 12 hours. No web search or private-account login. It cannot guarantee complete coverage; client-rendered or blocked sites may need improved public source adapters. Current ChatGPT automation is a backup until this is verified in production.

## Deploy in Cloudflare dashboard

1. Workers & Pages → Create Worker → name exactly **rewards-agent**. Deploy the starter, then Edit code. Replace the entire module with [worker.mjs](worker.mjs). Deploy.
2. Create a **new KV namespace** named rewards-public-offers (do not reuse any bank namespace).
3. Worker → Settings → Bindings. Add KV namespace binding variable `REWARDS_KV` pointing to that namespace; add Workers AI binding named `AI`. Redeploy.
4. Settings → Triggers → Cron Triggers: add `17 * * * *` (UTC). Enable logs/observability if desired. It takes up to 15 minutes to propagate. One source each hour deliberately limits free-plan CPU and model usage.
5. Copy the Worker URL. Visit `https://rewards-agent.YOUR-SUBDOMAIN.workers.dev/health`. It will say warming until at least one independent source scan succeeds; then ready. `/offers` returns the public version-1 feed. Check Workers logs for actual successful and failed scans. Do not disable backup yet.
6. Send the exact public Worker URL to the maintainer, or update repository root `rewards-worker.json` to `{"version":1,"endpoint":"https://rewards-agent.YOUR-SUBDOMAIN.workers.dev/offers"}`. The app accepts only that specific workers.dev hostname pattern and fixed path. Wait for Pages to publish. Rewards → Discover → Refresh reloads the stored snapshot (not an expensive AI scan). It displays "Independent agent" when using the Worker; "Backup feed" on fallback.
7. After verifying a full 12-source cycle, freshness, and absence of wrong offers, pause Rewards Watch in ChatGPT if desired. No private tables need to change.

Alternative CLI: copy wrangler.toml.example to wrangler.toml, fill the new KV ID, authenticate with official Wrangler, then deploy. Never paste Cloudflare credentials in the repo. The public feed endpoints remain read-only. Optional manual scans use the protected Worker-hosted form described below.

## Behavior

- Fetches only listed HTTPS public pages, same-host redirects only, no cookies, private accounts or credentials.
- Uses AI JSON mode, validates evidence verbatim in the source, verifies the stated date and numerical claims, discards unsupported candidates; AI extraction is not a guarantee of complete or correct terms. Review official links.
- Bootstrap copies current public backup feed (not personal data). Preserves prior unexpired data on failure and removes expired offers; each offer displays its original verification date.
- The worker returns per-source status, and logs failures. The app uses the backup if configuration is missing, the Worker is unavailable or the Worker feed is older than 48 hours.
- Cloudflare Free has a strict 10 ms CPU limit per cron; actual runtime/AI quotas need live validation. The one-source cadence, input cap and output cap minimize usage; no paid plan is necessary to attempt deployment. No claims that there is a guarantee it fits.
- Source list can be extended as official URLs are confirmed. A fixed-page reader is not a general web-search engine; transfer offers requiring account login are intentionally not included.
- Local tests: from repository root `node --test tests/rewards-agent.test.mjs` (mock AI and network, does not call banks or Cloudflare).

## Backup pages

If a program's own page is blocked, empty or down, the agent tries the pages listed in `BACKUPS`, in order. It reads another site only if that site's robots.txt lets any visitor read the page, and it does not disguise itself or work around a refusal. The same proof checks apply, and the quoted text must also name the program. Offers from another site carry `found_on`, and the app shows them as reported by that site, not as official. An official offer is never replaced by another site's copy.

## Optional manual scan button

1. In Cloudflare, open rewards-agent → Settings → Variables and Secrets → Add. Select **Secret** (not plaintext), name it `MANUAL_SCAN_KEY`, and generate a unique random password of at least 32 characters using your password manager. Do not paste it into GitHub, the app, or chat. Deploy the secret and updated Worker module.
2. Open `https://rewards-agent.YOUR-SUBDOMAIN.workers.dev/scan`. Select one official source (or Next unchecked source), enter the scan key, and press Start scan. This page is hosted by the Worker, not the financial app. No secret is saved in the app.
3. Once the public feed is verified and connected, Rewards → Discover shows **Scan now** alongside **Refresh offers** if the Worker advertises manual scan support. Scan now opens the isolated form; Refresh offers reloads the stored results. The backup feed remains read-only.
4. The manual form checks the scan key, same origin and fixed source list. It limits manual scans to once per 15 minutes using KV (best effort, not a strict distributed lock) and avoids UTC minutes 12–22 around the scheduled run. Each request checks only one source to limit CPU/model usage. It keeps the previous feed on failure. Automatic scanning is unchanged.

## Private door for the Control Center

`Admin` is a named entry point: only a Worker in the same account with a service binding to it can call it, never the internet. It offers `GET /status` and `POST /run`, `/pause` and `/resume`. Runs from there share the 15-minute wait and the quiet minutes above. The last 30 runs (steps, times, token counts, no page text) are kept in KV under `runs-v1`.
