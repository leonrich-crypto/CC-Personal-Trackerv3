# Control Center

A private page that watches the tracker's Workers, AI agent, bank connections, database and free limits. It is its own Cloudflare Worker on its own address, separate from the public tracker site.

## How it works

- Every 15 minutes the Worker checks each service and saves the result in its own D1 database. The page reads that saved copy once a minute while it is open, so opening it costs nothing extra.
- Anything it cannot read says **Not measured**, **Not set up** or **Out of date**. It never fills a gap with a made-up number or calls it healthy.
- It can change only four things, each with a confirm window and an audit entry: run one Rewards scan, pause it, resume it, and edit the alert limits.
- It never receives balances, account numbers, transactions or bank tokens. Bank data comes through plaid-bridge's `Health` door, which gives out names, states, times and counts only.

| Path | What it is |
|---|---|
| `worker.mjs` | What gets deployed: the code below with the page files packed inside |
| `src/index.mjs` | Routes and actions |
| `src/auth.mjs` | Checks the Cloudflare Access sign-in on every request |
| `src/guard.mjs` | Security headers, rate limits, one-use action tokens, audit and refused requests |
| `src/redact.mjs` | Removes private details before anything is saved |
| `src/collect.mjs`, `src/adapters/` | One small file per service watched |
| `src/registry.mjs` | List of Workers, free limits, how long things are kept |
| `src/alerts.mjs` | Decides what needs attention |
| `public/` | The page: plain HTML, CSS and JavaScript, no libraries |
| `schema.sql` | Tables for its D1 database |
| `supabase-summary.sql` | Read-only summary function for Supabase, with undo steps |

To watch another Worker, add a line to `src/registry.mjs`. To watch a new kind of service, add a file in `src/adapters/` and list it in `src/collect.mjs`.

GitHub Pages also copies this folder to the public site with the rest of the repo. Opened there, the page is blank: its files and data only load from the private Worker.

## Settings

| Name | Kind | What it is |
|---|---|---|
| `TEAM_DOMAIN` | variable | `https://YOUR-TEAM.cloudflareaccess.com` |
| `POLICY_AUD` | variable | Application Audience tag from the Access application |
| `ALLOWED_EMAIL` | **secret** | The one email allowed in |
| `CF_ACCOUNT_ID` | variable | Cloudflare account id |
| `CF_API_TOKEN` | **secret** | Token with only **Account Analytics: Read** and **Workers Scripts: Read** |
| `GITHUB_REPO` | variable | `owner/repo`, to compare published dates with GitHub |
| `SUPABASE_URL`, `SUPABASE_PUBLIC_KEY`, `SUPABASE_MONITOR_KEY` | **secrets** | For the read-only summary |

If a sign-in setting is missing, every request is refused.

## Setup order

1. Publish the new `rewards-agent/worker.mjs` and `plaid-bridge.js`. They gain the private doors the Control Center needs. A door cannot be reached from the internet.
2. Create a D1 database named `control-center` and run `schema.sql` in its console.
3. Copy `wrangler.toml.example` to `wrangler.toml`, fill in the database id, and deploy the Worker. It refuses everyone until step 5.
4. In the Worker's settings, turn on **Cloudflare Access** for its workers.dev address, with a policy that allows only your email. Set the session to 24 hours or less.
5. Add the settings above.
6. Review `supabase-summary.sql`, then run it in Supabase's SQL Editor. Until then the Database page says it is not set up.
7. Open the address in a private window. You should see Cloudflare's sign-in, never the page.

To undo: delete the `control-center` Worker, its D1 database and its Access application, and run the undo lines at the end of `supabase-summary.sql`. Nothing else depends on it.

## Tests

```bash
node --test tests/control-center.test.mjs
node tests/control-center-ui.test.mjs
```

Both use made-up services only.
