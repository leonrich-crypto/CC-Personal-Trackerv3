// Supabase, through one database function that returns totals, table names,
// access rules and query shapes. It never returns rows. See supabase-summary.sql.
import { iso, num, pick, redact } from '../redact.mjs';
import { problem } from './cloudflare.mjs';
export default {
  id: 'supabase', label: 'Supabase', every: 15, service: 'supabase',
  ready: (env) => !!(/^https:\/\/[a-z0-9]+\.supabase\.co$/.test((env.SUPABASE_URL || '').trim().replace(/\/$/, '')) && env.SUPABASE_PUBLIC_KEY && env.SUPABASE_MONITOR_KEY),
  async read(env, { fetcher }) {
    const r = await fetcher(`${env.SUPABASE_URL.trim().replace(/\/$/, '')}/rest/v1/rpc/control_center_summary`, { method: 'POST', headers: { apikey: env.SUPABASE_PUBLIC_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ monitor_key: env.SUPABASE_MONITOR_KEY }), signal: AbortSignal.timeout(12000) });
    if (r.status === 404) throw problem('function-missing');
    if (r.status >= 400 && r.status < 500) throw problem('key-refused');
    if (!r.ok) throw problem('supabase-error');
    const s = await r.json(), mb = Math.round((num(s.database_bytes) || 0) / 1e4) / 100;
    return {
      data: { mb, version: redact(s.version, 20), connections: num(s.connections), tracker_saved_at: iso(s.tracker_saved_at), rollbacks: num(s.rollbacks), commits: num(s.commits),
        writes: num(s.tracker_writes), stats_since: iso(s.stats_since),
        tables: (s.tables || []).slice(0, 60).map((t) => ({ ...pick(t, ['schema', 'name', 'rls', 'exposed', 'bytes'], 80), policies: (t.policies || []).slice(0, 12).map((p) => pick(p, ['name', 'command', 'open'], 80)) })),
        functions: (s.definer_functions || []).slice(0, 20).map((f) => redact(f, 80)),
        queries: (s.queries || []).slice(0, 6).map((q) => ({ shape: redact(q.shape, 160), calls: num(q.calls), avg_ms: num(q.avg_ms) })) },
      daily: [{ day: null, service: 'supabase', metric: 'mb', value: mb }]
    };
  }
};
