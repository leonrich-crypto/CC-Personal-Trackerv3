// How each Worker is set up: versions, schedules, missing settings, and whether
// GitHub has something newer. Setting names are compared here; values that
// Cloudflare includes in its answer are dropped and never saved.
import { WORKERS } from '../registry.mjs';
import { cf } from './cloudflare.mjs';
import { code, iso } from '../redact.mjs';

const cron = (c) => (typeof c === 'string' && /^[\d*/,\-A-Z ]{9,60}$/i.test(c) ? c : null);
export default {
  id: 'setup', label: 'Worker setup', every: 60,
  ready: (env) => !!(env.CF_API_TOKEN && /^[0-9a-f]{32}$/.test(env.CF_ACCOUNT_ID || '')),
  async read(env, { fetcher }) {
    const base = `/accounts/${env.CF_ACCOUNT_ID}/workers/scripts`;
    const list = ((await cf(env, base, fetcher)).result || []).filter((s) => /^[\w-]{1,64}$/.test(s.id));
    const names = [...new Set([...Object.keys(WORKERS), ...list.map((s) => s.id)])].slice(0, 9);
    const soft = (p) => p.catch(() => null);
    const workers = {};
    await Promise.all(names.map(async (n) => {
      const found = list.find((s) => s.id === n);
      if (!found) { workers[n] = { deployed: false }; return; }
      const [settings, schedules, deployments, commit] = await Promise.all([
        soft(cf(env, `${base}/${n}/settings`, fetcher)), soft(cf(env, `${base}/${n}/schedules`, fetcher)), soft(cf(env, `${base}/${n}/deployments`, fetcher)), soft(lastCommit(env, WORKERS[n]?.file, fetcher))]);
      const have = settings?.result?.bindings?.map((b) => ({ name: b.name, type: b.type }));
      const history = (deployments?.result?.deployments || []).slice(0, 8).map((d) => ({ at: iso(d.created_on), version: String(d.versions?.[0]?.version_id || '').match(/^[0-9a-f]{8}/)?.[0] || null, by: code(d.annotations?.['workers/triggered_by'], 'unknown'), from: code(d.source, 'unknown') }));
      const published = iso(found.modified_on);
      workers[n] = {
        deployed: true, published, version: history[0]?.version || null,
        missing: have ? (WORKERS[n]?.needs || []).filter((k) => !have.some((b) => b.name === k)) : null,
        // A credential saved as plain text is readable by anyone with access to the dashboard.
        plain: have ? have.filter((b) => b.type === 'plain_text' && /SECRET|TOKEN|PASSWORD|PRIVATE|API_KEY|CLIENT_ID/.test(b.name)).map((b) => String(b.name).slice(0, 60)) : null,
        crons: schedules?.result?.schedules?.map((s) => cron(s.cron)).filter(Boolean) ?? null,
        history: deployments ? history : null, changed: commit
      };
    }));
    return { data: { workers } };
  }
};

// The last time the file changed on public GitHub. No key is sent.
async function lastCommit(env, file, fetcher) {
  if (!file || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPO || '')) return null;
  const r = await fetcher(`https://api.github.com/repos/${env.GITHUB_REPO}/commits?per_page=1&path=${encodeURIComponent(file)}`, { headers: { 'User-Agent': 'control-center', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  return iso((await r.json())?.[0]?.commit?.committer?.date);
}
