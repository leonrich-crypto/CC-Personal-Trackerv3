// Bank connections, through plaid-bridge's private Health door.
// That door already leaves out balances, account numbers, transactions and
// tokens. This keeps listed fields only, so nothing extra could be saved even
// if the door ever sent more.
import { code, iso, num, pick, redact } from '../redact.mjs';
import { problem } from './cloudflare.mjs';
export default {
  id: 'banks', label: 'Bank connections', every: 15, service: 'plaid-bridge',
  ready: (env) => !!env.BANKS,
  async read(env, { cid }) {
    const r = await env.BANKS.fetch('https://banks.internal/health', { headers: { 'x-correlation-id': cid } });
    if (!r.ok) throw problem('health-unavailable');
    const s = await r.json();
    const months = {};
    for (const [m, v] of Object.entries(s.months || {})) if (/^\d{4}-\d{2}$/.test(m)) months[m] = pick(v, ['calls', 'failed', 'live']);
    return {
      data: { webhooks: code(s.webhooks, 'not-measured'), months,
        banks: (s.banks || []).slice(0, 30).map((b) => ({ ref: code(b.ref, 'bank'), institution: redact(b.institution, 60), state: code(b.state, 'not-measured'), code: b.code ? code(b.code) : null, balances: code(b.balances, 'not-measured'), transactions: code(b.transactions, 'not-measured'), transactionsCode: b.transactionsCode ? code(b.transactionsCode) : null, lastGoodSync: iso(b.lastGoodSync), lastRecordAt: iso(b.lastRecordAt), received: num(b.received) })) },
      runs: (s.runs || []).slice(0, 40).filter((x) => /^sync-[\w-]{4,40}$/.test(x.id) && iso(x.at)).map((x) => ({ id: x.id, service: 'plaid-bridge', at: Date.parse(x.at), status: x.ok ? (x.banksFailed ? 'partial' : 'ok') : 'failed', ms: num(x.ms),
        data: { ...pick(x, ['calls', 'failedCalls', 'received', 'banks', 'banksFailed']), trigger: code(x.trigger, 'unknown'), problem: x.step ? code(x.step) : null } }))
    };
  }
};
