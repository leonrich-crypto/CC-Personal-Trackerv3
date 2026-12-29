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

Alternative CLI: copy wrangler.toml.example to wrangler.toml, fill the new KV ID, authenticate with official Wrangler, then deploy. Never paste Cloudflare credentials in the repo. The public endpoint has no write or manual scan route.

## Behavior

- Fetches only fixed HTTPS public pages, same-host redirects only, no cookies, private accounts or credentials.
- Uses AI JSON mode, validates evidence verbatim in the source, verifies the stated date and numerical claims, discards unsupported candidates; AI extraction is not a guarantee of complete or correct terms. Review official links.
- Bootstrap copies current public backup feed (not personal data). Preserves prior unexpired data on failure and removes expired offers; each offer displays its original verification date.
- The worker returns per-source status, and logs failures. The app uses the backup if configuration is missing, the Worker is unavailable or the Worker feed is older than 48 hours.
- Cloudflare Free has a strict 10 ms CPU limit per cron; actual runtime/AI quotas need live validation. The one-source cadence, input cap and output cap minimize usage; no paid plan is necessary to attempt deployment. No claims that there is a guarantee it fits.
- Source list can be extended as official URLs are confirmed. A fixed-page reader is not a general web-search engine; transfer offers requiring account login are intentionally not included.
- Local tests: from repository root `node --test tests/rewards-agent.test.mjs` (mock AI and network, does not call banks or Cloudflare).
