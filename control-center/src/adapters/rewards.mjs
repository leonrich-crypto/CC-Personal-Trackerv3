// Rewards Agent, through its private Admin door. Keeps listed fields only.
import { code, iso, num, pick, redact } from '../redact.mjs';
import { problem } from './cloudflare.mjs';
const STEP = { t: num, name: (v) => code(v, 'step'), ok: (v) => v !== false, host: (v) => redact(v, 80), status: num, chars_before: num, chars_after: num, chars: num, model: (v) => redact(v, 90), candidates: num, tokens_in: num, tokens_out: num, neurons: num, verified: num, rejected: num, offers: num, trigger: (v) => code(v, 'unknown') };

export function cleanRun(r) {
  const steps = (Array.isArray(r.steps) ? r.steps : []).slice(0, 24).map((s) => Object.fromEntries(Object.entries(STEP).filter(([k]) => s[k] !== undefined && s[k] !== null).map(([k, f]) => [k, f(s[k])])));
  return { id: code(r.id, ''), service: 'rewards-agent', at: Date.parse(r.started_at), status: r.status === 'ok' ? 'ok' : 'failed', ms: num(r.ms),
    data: { ...pick(r, ['program', 'host', 'model', 'retries', 'tokens_in', 'tokens_out', 'neurons', 'verified', 'rejected'], 90), cid: r.cid ? code(r.cid, null) : null, trigger: code(r.trigger, 'unknown'), problem: r.problem ? code(r.problem) : null, backup: r.backup === true, main_problem: r.main_problem ? code(r.main_problem) : null, steps,
      offers: (Array.isArray(r.offers) ? r.offers : []).slice(0, 8).map((o) => pick(o, ['title', 'benefit', 'expires_on'], 120)) } };
}
export default {
  id: 'rewards', label: 'Rewards Agent', every: 15, service: 'rewards-agent',
  ready: (env) => !!env.REWARDS,
  async read(env, { cid }) {
    const r = await env.REWARDS.fetch('https://agent.internal/status', { headers: { 'x-correlation-id': cid } });
    if (!r.ok) throw problem('agent-unavailable');
    const s = await r.json();
    const runs = (Array.isArray(s.runs) ? s.runs : []).map(cleanRun).filter((x) => x.id && Number.isFinite(x.at));
    return {
      data: { ...pick(s, ['name', 'purpose', 'host', 'model', 'paused', 'next_source', 'offers'], 200), next_run: iso(s.next_run), checked_at: iso(s.checked_at), paused_at: iso(s.paused_at),
        instructions: redact(s.instructions, 1500), sources: (s.sources || []).slice(0, 40).map((x) => ({ ...pick(x, ['id', 'program', 'host', 'status', 'verified', 'backup'], 90), last_attempt: iso(x.last_attempt) })) },
      runs
    };
  }
};
