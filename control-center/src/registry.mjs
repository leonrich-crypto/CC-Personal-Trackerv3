// What the Control Center watches. To add a Worker, add a line here.
// To add a new kind of service, add a file in adapters/ and list it in ADAPTERS (collect.mjs).

export const WORKERS = {
  'plaid-bridge': { label: 'Bank sync', file: 'plaid-bridge.js', crons: ['47 12 * * *'],
    needs: ['APP_SECRET', 'PLAID_CLIENT_ID', 'PLAID_ENV', 'PLAID_SECRET', 'PLAID_TOKENS', 'SUPABASE_ANON_KEY', 'SUPABASE_URL', 'SYNC_CODE'] },
  'cc-reminder': { label: 'Due reminders', file: 'workers/cc-reminder.js', crons: ['0 13 * * *'], ping: ['CC_REMINDER', '/'],
    needs: ['REMINDER_EMAIL', 'RESEND_API_KEY', 'SUPABASE_ANON_KEY', 'SUPABASE_URL', 'SYNC_CODE', 'UNLOCK_KV'] },
  'cc-push': { label: 'Phone alerts', file: 'workers/cc-push.js', crons: ['0 * * * *'], ping: ['CC_PUSH', '/vapid-public-key'],
    needs: ['ALLOWED_ORIGIN', 'APP_SECRET', 'PUSH_KV', 'VAPID_PRIVATE_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_SUBJECT'] },
  'rewards-agent': { label: 'Rewards Agent', file: 'rewards-agent/worker.mjs', crons: ['17 * * * *'], needs: ['AI', 'REWARDS_KV'] },
  'control-center': { label: 'This dashboard', file: 'control-center/src', crons: ['*/15 * * * *'],
    needs: ['ALLOWED_EMAIL', 'ASSETS', 'BANKS', 'CF_API_TOKEN', 'DB', 'POLICY_AUD', 'REWARDS', 'TEAM_DOMAIN'] }
};

// Free plan allowances, from Cloudflare's and Supabase's published limits (checked December 2026).
// Change them here if the plan changes.
export const QUOTAS = {
  'workers.requests': { label: 'Workers requests', limit: 100000, unit: 'requests', per: 'day' },
  'ai.neurons': { label: 'Workers AI', limit: 10000, unit: 'neurons', per: 'day', usdPerUnit: 0.011 / 1000 },
  'kv.read': { label: 'Key-value reads', limit: 100000, unit: 'reads', per: 'day' },
  'kv.write': { label: 'Key-value writes', limit: 1000, unit: 'writes', per: 'day' },
  'kv.delete': { label: 'Key-value deletes', limit: 1000, unit: 'deletes', per: 'day' },
  'kv.list': { label: 'Key-value lists', limit: 1000, unit: 'lists', per: 'day' },
  'd1.written': { label: 'Dashboard database writes', limit: 100000, unit: 'rows', per: 'day' },
  'd1.read': { label: 'Dashboard database reads', limit: 5000000, unit: 'rows', per: 'day' },
  'supabase.mb': { label: 'Supabase storage', limit: 500, unit: 'MB', per: 'total' },
  'crons': { label: 'Scheduled jobs', limit: 5, unit: 'jobs', per: 'total' }
};
export const CPU_GUIDE_MS = 10;

export const DEFAULT_LIMITS = { quotaPct: 75, spikeTimes: 3, spendUsd: 0 };
export const LIMIT_RANGES = { quotaPct: [10, 100], spikeTimes: [1.5, 20], spendUsd: [0, 1000] };

const D = 86400000;
export const KEEP = { logs: 14 * D, runs: 14 * D, checks: 14 * D, audit: 90 * D, refusals: 90 * D, dailyDays: 395 };
