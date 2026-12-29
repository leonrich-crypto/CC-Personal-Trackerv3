// Is each service answering? One small public request each, every 15 minutes.
// The Rewards Agent, plaid-bridge and Supabase are timed by their own adapters.
import { WORKERS } from '../registry.mjs';
const SITE = 'https://leonrich-crypto.github.io/CC-Personal-Trackerv3/sw.js';
export default {
  id: 'uptime', label: 'Uptime checks', every: 15,
  ready: () => true,
  async read(env, { fetcher }) {
    const targets = Object.entries(WORKERS).filter(([, w]) => w.ping && env[w.ping[0]]).map(([name, w]) => [name, () => env[w.ping[0]].fetch(`https://check.internal${w.ping[1]}`)]);
    targets.push(['tracker-site', () => fetcher(SITE, { signal: AbortSignal.timeout(10000) })]);
    const checks = await Promise.all(targets.map(async ([service, go]) => {
      const t = Date.now();
      try { const r = await go(); await r.body?.cancel(); return { service, ok: r.status < 500, ms: Date.now() - t }; } catch { return { service, ok: false, ms: Date.now() - t }; }
    }));
    return { data: {}, checks };
  }
};
