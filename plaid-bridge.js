// plaid-bridge Worker
// Handles the secure parts of Plaid integration that can never live in the
// static frontend: creating link tokens, exchanging public tokens for an
// access token, and pulling fresh balances into Supabase on a schedule.
//
// Bindings needed (set these up in Cloudflare):
//   KV namespace  -> PLAID_TOKENS   (stores the Plaid access token)
//   Secrets       -> PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV,
//                     SUPABASE_URL, SUPABASE_ANON_KEY, SYNC_CODE, APP_SECRET
// PLAID_TOKENS also holds two small housekeeping keys: 'sync-lock' (stops two
// balance syncs from running at once) and 'bank-matched' (payments logged in
// the app that already explained a bank balance drop). Never bind
// PLAID_TOKENS to any other Worker.

const PLAID_HOSTS = {
  sandbox: 'https://sandbox.plaid.com',
  development: 'https://development.plaid.com',
  production: 'https://production.plaid.com'
};

// Browsers may only call this Worker from the app's own site. The bookmarklet
// routes run on other sites (loyalty and card pages), so they stay open to any
// origin; every route still needs the x-app-secret header.
const ALLOWED_ORIGIN = 'https://leonrich-crypto.github.io';
const BOOKMARKLET_ROUTES = new Set(['/loyalty-update', '/cards-list', '/card-update']);

function corsHeaders(path) {
  return {
    'Access-Control-Allow-Origin': BOOKMARKLET_ROUTES.has(path) ? '*' : ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-app-secret',
    'Vary': 'Origin'
  };
}

// CORS headers are added once per request in fetch() below.
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function plaidBase(env) {
  return PLAID_HOSTS[(env.PLAID_ENV || 'sandbox').trim()] || PLAID_HOSTS.sandbox;
}

// Bank sign-in problems, as Plaid names them. Anything else is a plain error.
const SIGN_IN_CODES = ['ITEM_LOGIN_REQUIRED', 'PENDING_EXPIRATION', 'PENDING_DISCONNECT', 'INVALID_CREDENTIALS', 'INVALID_MFA', 'ITEM_LOCKED', 'USER_SETUP_REQUIRED', 'ACCESS_NOT_GRANTED', 'INVALID_UPDATED_USERNAME'];

async function plaidFetch(env, path, body) {
  // Counts only, for the health record below. See trackRun().
  if (env.HEALTH_RUN) env.HEALTH_RUN.calls++;
  const stripAll = (v) => (v || '').replace(/\s+/g, '');
  const clientId = stripAll(env.PLAID_CLIENT_ID);
  const secret = stripAll(env.PLAID_SECRET);

  const res = await fetch(`${plaidBase(env)}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      secret: secret,
      ...body
    })
  });
  const data = await res.json();
  if (!res.ok) {
    if (env.HEALTH_RUN) env.HEALTH_RUN.failedCalls++;
    const err = new Error(data.error_message || 'Plaid request failed');
    err.plaid = data;
    err.status = res.status;
    err.diagnostic = {
      clientIdPresent: !!env.PLAID_CLIENT_ID,
      clientIdLengthRaw: (env.PLAID_CLIENT_ID || '').length,
      clientIdLengthCleaned: clientId.length,
      secretPresent: !!env.PLAID_SECRET,
      secretLengthRaw: (env.PLAID_SECRET || '').length,
      secretLengthCleaned: secret.length,
      plaidEnv: env.PLAID_ENV || '(not set)'
    };
    throw err;
  }
  return data;
}

// --- Supabase: one row per sync code. Every request sends the sync code as
// x-sync-code so row level security can limit callers to their own row. ---
function supabaseConfig(env) {
  return {
    url: env.SUPABASE_URL.trim(),
    key: env.SUPABASE_ANON_KEY.trim(),
    code: env.SYNC_CODE.trim()
  };
}

function supabaseHeaders(sb, extra) {
  return { apikey: sb.key, Authorization: `Bearer ${sb.key}`, 'x-sync-code': sb.code, ...(extra || {}) };
}

// Returns { payload } or { error: Response }.
async function pullPayload(sb) {
  const res = await fetch(
    `${sb.url}/rest/v1/tracker_sync?sync_code=eq.${encodeURIComponent(sb.code)}&select=payload`,
    { headers: supabaseHeaders(sb) }
  );
  if (!res.ok) return { error: json({ ok: false, step: 'supabase-pull', status: res.status, detail: await res.text() }) };
  const rows = await res.json();
  return { payload: rows[0]?.payload || null };
}

// Returns null on success, or an error Response.
async function pushPayload(sb, payload, updatedAt) {
  // The plaid-bridge APP_SECRET used to be synced by older app versions. It
  // must never live in Supabase, so drop it whenever this Worker writes.
  delete payload.plaidAppSecret;
  const res = await fetch(`${sb.url}/rest/v1/tracker_sync`, {
    method: 'POST',
    headers: supabaseHeaders(sb, { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' }),
    body: JSON.stringify([{ sync_code: sb.code, payload, updated_at: updatedAt }])
  });
  if (!res.ok) return json({ ok: false, step: 'supabase-push', status: res.status, detail: await res.text() });
  return null;
}

// --- Route: create a link token so the frontend can launch Plaid Link ---
// Transactions in `products` lets Link offer checking and savings as well as
// cards; liabilities (card balances, due dates, APRs) is added wherever the bank
// has it. If Plaid refuses a setup, try the next, ending with cards only.
const LINK_SETUPS = [
  { products: ['transactions'], required_if_supported_products: ['liabilities'], transactions: { days_requested: 90 } },
  { products: ['liabilities', 'transactions'], transactions: { days_requested: 90 } },
  { products: ['liabilities'], additional_consented_products: ['transactions'] },
  { products: ['liabilities'] }
];
async function createLinkTokenWithFallback(env, base, setups) {
  let lastErr;
  for (const setup of setups) {
    try {
      const data = await plaidFetch(env, '/link/token/create', { ...base, ...setup });
      // Which setup Plaid accepted, so the app can say what the bank was asked for.
      data._setup = [setup.additional_consented_products || setup.products ? 'transactions' : null, setup.update?.account_selection_enabled ? 'accounts' : null].filter(Boolean).join('+') || 'sign-in';
      return data;
    } catch (err) {
      lastErr = err;
      if (err.status && err.status >= 500) throw err;
    }
  }
  throw lastErr;
}

async function handleCreateLinkToken(env) {
  const data = await createLinkTokenWithFallback(env, {
    user: { client_user_id: 'cc-tracker-user' },
    client_name: 'Credit Card Payoff Tracker',
    country_codes: ['US'],
    language: 'en'
  }, LINK_SETUPS);
  return json({ link_token: data.link_token });
}

// --- Route: exchange the public token (from the frontend after a successful
// Plaid Link connection) for a real access token, and store it in KV ---
// --- Connections are stored as a list under one KV key, keyed by item_id,
// so connecting multiple banks accumulates instead of overwriting. ---
async function getConnections(env) {
  const raw = await env.PLAID_TOKENS.get('connections');
  return raw ? JSON.parse(raw) : [];
}

async function saveConnections(env, connections) {
  await env.PLAID_TOKENS.put('connections', JSON.stringify(connections));
}

// --- Route: create a link token in UPDATE mode for one existing connection.
// Needed when Plaid reports ITEM_LOGIN_REQUIRED (credentials changed, MFA
// changed, re-auth needed) -- a normal (create-mode) link token would try to
// add a brand new connection instead of repairing the existing one. Update
// mode reuses the same access_token and item_id, so this Worker's stored
// connection doesn't need to change once the person re-authenticates. ---
async function handleCreateUpdateLinkToken(env, itemId, share) {
  if (!itemId) return json({ ok: false, error: 'Missing item_id.' }, 400);
  const connections = await getConnections(env);
  const conn = connections.find(c => c.item_id === itemId);
  if (!conn) return json({ ok: false, error: 'No connection found with that item_id.' }, 404);

  const base = {
    user: { client_user_id: 'cc-tracker-user' },
    client_name: 'Credit Card Payoff Tracker',
    country_codes: ['US'],
    language: 'en',
    access_token: conn.access_token
  };
  // share: ask this bank to also share transactions, and let you tick
  // checking and savings accounts (Plaid update mode).
  // Asking for transactions comes first; picking accounts alone is the last resort.
  const setups = share
    ? [{ additional_consented_products: ['transactions'], update: { account_selection_enabled: true } },
       { additional_consented_products: ['transactions'] },
       { update: { account_selection_enabled: true } }]
    : [{}];
  const data = await createLinkTokenWithFallback(env, base, setups);
  return json({ ok: true, link_token: data.link_token, asks: data._setup });
}

async function handleExchangePublicToken(env, publicToken) {
  if (!publicToken) return json({ error: 'Missing public_token' }, 400);
  const data = await plaidFetch(env, '/item/public_token/exchange', {
    public_token: publicToken
  });

  let institutionName = 'Connected bank';
  try {
    const itemInfo = await plaidFetch(env, '/item/get', { access_token: data.access_token });
    if (itemInfo.item?.institution_id) {
      const instInfo = await plaidFetch(env, '/institutions/get_by_id', {
        institution_id: itemInfo.item.institution_id,
        country_codes: ['US']
      });
      institutionName = instInfo.institution?.name || institutionName;
    }
  } catch (err) {
    // Not critical -- worst case the connection just gets a generic label.
  }

  const connections = await getConnections(env);
  // Replace if this exact item was already connected (e.g. re-connecting
  // after a token expired), otherwise add it as a new one.
  const existingIndex = connections.findIndex(c => c.item_id === data.item_id);
  const entry = { item_id: data.item_id, access_token: data.access_token, institution_name: institutionName };
  if (existingIndex >= 0) connections[existingIndex] = entry;
  else connections.push(entry);
  await saveConnections(env, connections);

  return json({ ok: true, institution_name: institutionName, totalConnections: connections.length });
}

// --- Route: list currently connected banks (institution name + item_id
// only -- access tokens never leave the Worker). Lets the frontend show
// which banks are connected so you can disconnect just one. ---
async function handleListConnections(env) {
  const connections = await getConnections(env);
  let status = {};
  try { status = JSON.parse((await env.PLAID_TOKENS.get(STATUS_KEY)) || '{}') || {}; } catch (e) { status = {}; }
  return json({
    ok: true,
    connections: connections.map(c => ({
      item_id: c.item_id, institution_name: c.institution_name,
      // 'ok' | 'pending' | 'needs-consent' | 'unavailable' | undefined (not synced yet)
      transactions: status[c.item_id]?.transactions,
      bankAccounts: status[c.item_id]?.bankAccounts
    }))
  });
}

// --- Route: disconnect one bank (item_id given) or all of them. Revokes access
// at Plaid, forgets the token, and deletes that bank's checking balances and
// transactions from KV and from the synced data. Cards and payment history stay.
// If Plaid doesn't confirm, the token is kept so it can be tried again: a
// forgotten token could never be revoked. Holds the sync lock, so a sync that is
// running can't write the deleted data back. ---
const ALREADY_GONE_CODES = ['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN'];
async function handleDisconnect(env, itemId) {
  const token = await acquireSyncLock(env);
  if (!token) return json({ ok: false, busy: true, error: 'A bank sync is running. Try again in a minute.' });
  try {
    return await runDisconnect(env, itemId);
  } finally {
    await releaseSyncLock(env, token);
  }
}

async function runDisconnect(env, itemId) {
  const connections = await getConnections(env);
  if (connections.length === 0) return json({ ok: true, reason: 'Nothing was connected.', disconnectedCount: 0, remainingCount: 0 });
  const toRemove = itemId ? connections.filter(c => c.item_id === itemId) : connections;
  if (toRemove.length === 0) return json({ ok: false, error: 'No connection found with that item_id.' });

  const gone = [], failed = [];
  for (const conn of toRemove) {
    try {
      await plaidFetch(env, '/item/remove', { access_token: conn.access_token });
      gone.push(conn.item_id);
    } catch (err) {
      const code = err.plaid?.error_code || null;
      if (ALREADY_GONE_CODES.includes(code)) gone.push(conn.item_id);
      else failed.push({ item_id: conn.item_id, institution: conn.institution_name, code });
    }
  }
  const toKeep = connections.filter(c => !gone.includes(c.item_id));
  if (gone.length) {
    if (toKeep.length > 0) await saveConnections(env, toKeep);
    else await env.PLAID_TOKENS.delete('connections');
  }

  let dataDeleted = true, bankDataAt;
  if (gone.length) {
    try {
      const extras = await loadBankExtras(env);
      extras.touched = true;
      await saveBankExtras(env, extras, Date.now(), toKeep.map(c => c.item_id));
      const sb = supabaseConfig(env);
      const pulled = await pullPayload(sb);
      if (pulled.error) dataDeleted = false;
      else if (pulled.payload?.bankDataAt) {
        const p = pulled.payload, stays = x => !gone.includes(x.itemId);
        p.bankAccounts = (p.bankAccounts || []).filter(stays);
        p.bankTransactions = (p.bankTransactions || []).filter(stays);
        // One second newer, so every device takes this copy, without making the balances look fresh.
        p.bankDataAt = bankDataAt = new Date(new Date(p.bankDataAt).getTime() + 1000).toISOString();
        if (await pushPayload(sb, p, new Date().toISOString())) dataDeleted = false;
      }
    } catch (err) {
      dataDeleted = false;
    }
  }
  return json({
    ok: failed.length === 0,
    disconnected: gone,
    disconnectedCount: gone.length,
    remainingCount: toKeep.length,
    dataDeleted,
    bankDataAt,
    failed: failed.length ? failed : undefined,
    error: failed.length ? `Plaid didn't confirm removing ${failed.map(f => f.institution || 'a bank').join(', ')}. It is still connected. Try again in a few minutes.` : undefined
  });
}

// --- Sync lock: the daily cron, the app's sync on open and a manual tap can
// overlap. Two runs that read the same old balance would both log the change.
// KV has no compare-and-set, so write a unique token and read it back; the
// stable entry ids below are the backstop if two runs still slip through. ---
// Banks sometimes label every card the same way (Chase: "Ultimate Rewards®").
// Use the card's own name when it is specific; otherwise the product name, or
// the label plus the last 4 digits so cards can be told apart.
const GENERIC_CARD_NAME = /^(credit card|card|rewards|rewards card|ultimate rewards)\s*[®™]?$/i;
function isGenericCardName(n) { return !n || GENERIC_CARD_NAME.test(String(n).trim()); }
function cardNameFor(account, institution) {
  const raw = (account?.name || '').trim();
  const official = (account?.official_name || '').trim();
  if (raw && !isGenericCardName(raw)) return raw;
  if (official && !isGenericCardName(official)) return official;
  const base = raw || official || `${institution || 'Bank'} card`;
  return account?.mask ? `${base} ••${account.mask}` : base;
}

// Which card each bank account belongs to, kept here so a device sending an old
// copy of its cards can't undo it. { [plaidAccountId]: cardId }
const ALIAS_KEY = 'account-aliases';

// ---- Checking/savings balances and real transactions ----
// The full transaction list lives in KV (TXN_KEY) so a device writing back an
// old copy of the payload can't lose any; the payload gets a copy each sync.
// Each bank's place in its transaction feed is kept in TXN_CURSOR_KEY and only
// saved after the payload is written, so a failed sync re-reads, never skips.
const STATUS_KEY = 'bank-status';
const TXN_KEY = 'bank-transactions';
const TXN_CURSOR_KEY = 'transaction-cursors';
const TXN_KEEP_DAYS = 120;
const TXN_MAX_IN_PAYLOAD = 800;
const NO_CARDS_CODES = ['PRODUCTS_NOT_SUPPORTED', 'NO_LIABILITY_ACCOUNTS', 'PRODUCT_NOT_ENABLED', 'INVALID_PRODUCT'];
const TXN_CONSENT_CODES = ['ADDITIONAL_CONSENT_REQUIRED', 'INVALID_PRODUCT', 'PRODUCTS_NOT_SUPPORTED', 'PRODUCT_NOT_ENABLED', 'NO_ACCOUNTS', 'INSUFFICIENT_CREDENTIALS'];

async function loadBankExtras(env) {
  const read = async (k) => { try { return JSON.parse((await env.PLAID_TOKENS.get(k)) || '{}') || {}; } catch (e) { return {}; } };
  return { txns: await read(TXN_KEY), cursors: await read(TXN_CURSOR_KEY), status: await read(STATUS_KEY), accounts: [], accountsRead: new Set(), touched: false, added: 0 };
}

async function saveBankExtras(env, extras, now, itemIds) {
  if (!extras.touched) return;
  const cutoff = new Date(now - TXN_KEEP_DAYS * DAY_MS).toISOString().slice(0, 10);
  // Drop what is old, and anything from a bank that has been disconnected.
  for (const id of Object.keys(extras.txns)) if ((extras.txns[id].date || '') < cutoff || !itemIds.includes(extras.txns[id].itemId)) delete extras.txns[id];
  for (const k of Object.keys(extras.cursors)) if (!itemIds.includes(k)) delete extras.cursors[k];
  for (const k of Object.keys(extras.status)) if (!itemIds.includes(k)) delete extras.status[k];
  await env.PLAID_TOKENS.put(TXN_KEY, JSON.stringify(extras.txns));
  await env.PLAID_TOKENS.put(TXN_CURSOR_KEY, JSON.stringify(extras.cursors));
  await env.PLAID_TOKENS.put(STATUS_KEY, JSON.stringify(extras.status));
}

function bankTransactionList(txns, now, itemIds) {
  const cutoff = new Date(now - TXN_KEEP_DAYS * DAY_MS).toISOString().slice(0, 10);
  return Object.values(txns).filter(t => (t.date || '') >= cutoff && (!itemIds || itemIds.includes(t.itemId)))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(a.id).localeCompare(String(b.id)))
    .slice(0, TXN_MAX_IN_PAYLOAD);
}

// Only what the app needs. amount follows Plaid: positive = money out
// (a purchase), negative = money in (a payment, refund or deposit).
function compactTransaction(t, conn) {
  return {
    id: t.transaction_id,
    accountId: t.account_id,
    itemId: conn.item_id,
    date: t.authorized_date || t.date,
    postedDate: t.date,
    amount: cents(Number(t.amount) || 0),
    name: t.merchant_name || t.name || 'Transaction',
    category: t.personal_finance_category?.primary || null,
    detail: t.personal_finance_category?.detailed || null,
    pending: !!t.pending,
    channel: t.payment_channel || null
  };
}

async function syncBankExtras(env, conn, extras) {
  const st = { ...(extras.status[conn.item_id] || {}), checkedAt: new Date().toISOString() };
  delete st.error;
  extras.touched = true;

  // Checking and savings: cached balances from /accounts/get (no extra charge).
  const acc = await plaidFetch(env, '/accounts/get', { access_token: conn.access_token });
  const dep = (acc.accounts || []).filter(a => a.type === 'depository');
  dep.forEach(a => extras.accounts.push({
    id: a.account_id, itemId: conn.item_id, institution: conn.institution_name || null,
    name: (a.name || a.official_name || 'Account').trim(), mask: a.mask || null,
    subtype: a.subtype || null,
    current: a.balances?.current ?? null, available: a.balances?.available ?? null
  }));
  extras.accountsRead.add(conn.item_id);
  st.bankAccounts = dep.length;

  // Transactions: page through everything new since the saved cursor.
  const start = extras.cursors[conn.item_id] || null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let cursor = start;
    const added = [], modified = [], removed = [];
    try {
      for (let page = 0; page < 25; page++) {
        const body = { access_token: conn.access_token, count: 500 };
        if (cursor) body.cursor = cursor;
        const r = await plaidFetch(env, '/transactions/sync', body);
        added.push(...(r.added || []));
        modified.push(...(r.modified || []));
        removed.push(...(r.removed || []));
        cursor = r.next_cursor || cursor;
        if (!r.has_more) break;
      }
    } catch (err) {
      const code = err.plaid?.error_code || null;
      if (code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && attempt === 0) continue;
      st.transactions = code === 'PRODUCT_NOT_READY' ? 'pending' : TXN_CONSENT_CODES.includes(code) ? 'needs-consent' : 'error';
      st.transactionsCode = code;
      extras.status[conn.item_id] = st;
      return;
    }
    for (const t of [...added, ...modified]) extras.txns[t.transaction_id] = compactTransaction(t, conn);
    for (const t of removed) delete extras.txns[t.transaction_id];
    extras.added += added.length;
    if (env.HEALTH_RUN) {
      const got = added.length + modified.length + removed.length;
      env.HEALTH_RUN.received += got;
      env.HEALTH_RUN.perBank[conn.item_id] = got;
    }
    if (cursor) extras.cursors[conn.item_id] = cursor;
    // An empty first page with no cursor yet means Plaid is still pulling history.
    st.transactions = cursor ? 'ok' : 'pending';
    delete st.transactionsCode;
    break;
  }
  extras.status[conn.item_id] = st;
}

const LOCK_KEY = 'sync-lock';
const LOCK_MS = 2 * 60 * 1000;

async function acquireSyncLock(env) {
  const held = await env.PLAID_TOKENS.get(LOCK_KEY);
  if (held && Number(held.split(':')[0]) > Date.now()) return null;
  const token = `${Date.now() + LOCK_MS}:${crypto.randomUUID()}`;
  await env.PLAID_TOKENS.put(LOCK_KEY, token, { expirationTtl: LOCK_MS / 1000 });
  return (await env.PLAID_TOKENS.get(LOCK_KEY)) === token ? token : null;
}

async function releaseSyncLock(env, token) {
  try {
    if ((await env.PLAID_TOKENS.get(LOCK_KEY)) === token) await env.PLAID_TOKENS.delete(LOCK_KEY);
  } catch (e) { /* it expires by itself in 2 minutes */ }
}

// ---- Health record ----
// What the Control Center may know about a sync: times, counts and Plaid's
// error codes. Never balances, account numbers, transactions or tokens.
// Writing it can never make a sync fail.
const HEALTH_KEY = 'sync-health';
const HEALTH_RUNS = 30;
const cleanCode = (c) => (/^[A-Z][A-Z_]{2,59}$/.test(c || '') ? c : c ? 'OTHER' : null);

async function readHealth(env) {
  try { const h = JSON.parse((await env.PLAID_TOKENS.get(HEALTH_KEY)) || 'null'); return { runs: h?.runs || [], banks: h?.banks || {}, months: h?.months || {} }; }
  catch (e) { return { runs: [], banks: {}, months: {} }; }
}

async function trackRun(env, trigger, work) {
  const run = { id: `sync-${crypto.randomUUID().slice(0, 8)}`, trigger, at: new Date().toISOString(), calls: 0, failedCalls: 0, received: 0, perBank: {} };
  const t0 = Date.now();
  let res = null;
  try { res = await work({ ...env, HEALTH_RUN: run }); return res; }
  finally {
    try { await saveHealth(env, run, Date.now() - t0, res ? await res.clone().json() : null); } catch (e) { /* the sync matters more */ }
  }
}

async function saveHealth(env, run, ms, body) {
  if (run.trigger === 'live' && !run.calls) return;
  const h = await readHealth(env);
  const { perBank, ...rest } = run;
  const month = run.at.slice(0, 7);
  h.months[month] = h.months[month] || { calls: 0, failed: 0, live: 0 };
  h.months[month].calls += run.calls;
  h.months[month].failed += run.failedCalls;
  if (run.trigger === 'live') h.months[month].live += run.calls;
  for (const m of Object.keys(h.months).sort().slice(0, -3)) delete h.months[m];

  if (run.trigger !== 'live') {
    const conns = await getConnections(env);
    const failed = Object.fromEntries((body?.connectionErrors || []).map(e => [e.item_id, cleanCode(e.code) || 'OTHER']));
    const banks = {};
    for (const c of conns) {
      const was = h.banks[c.item_id] || {};
      const got = perBank[c.item_id] || 0;
      banks[c.item_id] = {
        ok: !!body?.ok && !failed[c.item_id],
        goodAt: body?.ok && !failed[c.item_id] ? run.at : was.goodAt || null,
        code: body?.ok ? failed[c.item_id] || null : failed[c.item_id] || was.code || null,
        recordAt: got ? run.at : was.recordAt || null,
        received: got
      };
    }
    h.banks = banks;
    h.runs = [{ ...rest, ms, ok: !!body?.ok, step: body?.ok ? null : cleanStep(body), banks: conns.length, banksFailed: Object.keys(failed).length }, ...h.runs].slice(0, HEALTH_RUNS);
  }
  await env.PLAID_TOKENS.put(HEALTH_KEY, JSON.stringify(h));
}
const cleanStep = (body) => (['supabase-pull', 'supabase-push'].includes(body?.step) ? body.step : body?.reason ? 'no-bank' : 'stopped');

async function healthSummary(env) {
  const [h, conns] = [await readHealth(env), await getConnections(env)];
  let status = {};
  try { status = JSON.parse((await env.PLAID_TOKENS.get(STATUS_KEY)) || '{}') || {}; } catch (e) { status = {}; }
  const banks = conns.map((c, i) => {
    const b = h.banks[c.item_id] || null, st = status[c.item_id] || {};
    const code = b?.code || null;
    return {
      ref: `bank-${i + 1}`,
      institution: String(c.institution_name || 'Bank').slice(0, 60),
      // Nothing is claimed about a bank until a sync has been recorded.
      state: !b ? 'not-measured' : b.ok ? 'ok' : !code ? 'sync-failed' : SIGN_IN_CODES.includes(code) ? 'sign-in' : 'error',
      code, lastGoodSync: b?.goodAt || null,
      balances: !b ? 'not-measured' : b.ok ? 'ok' : 'stopped',
      transactions: st.error ? 'error' : ['ok', 'pending', 'needs-consent', 'error'].includes(st.transactions) ? st.transactions : 'not-measured',
      transactionsCode: cleanCode(st.transactionsCode || st.error),
      lastRecordAt: b?.recordAt || null, received: b ? b.received : null
    };
  });
  return { banks, runs: h.runs, months: h.months, webhooks: 'not-used' };
}

// Private door for the Control Center. It has no public address: only a Worker
// given a service binding to the "Health" entry point can call it. Read only.
export const Health = {
  async fetch(request, env) {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/health') return json({ error: 'not-found' }, 404);
    try { return json(await healthSummary(env)); } catch (e) { return json({ error: 'health-unavailable' }, 503); }
  }
};

const BANK_NOTE = 'Auto-detected from bank sync';
const DAY_MS = 24 * 60 * 60 * 1000;
const MATCH_KEY = 'bank-matched';
const MATCH_WINDOW_DAYS = 10;    // a payment you logged up to 10 days before the bank posts it
const MATCH_TOLERANCE = 0.05;    // within 5 cents
const REPEAT_WINDOW_DAYS = 5;    // the same balance change logged again within 5 days is a repeat
const cents = (n) => Math.round(n * 100) / 100;

async function handleSyncBalances(env, trigger = 'app') {
  const token = await acquireSyncLock(env);
  if (!token) return json({ ok: false, busy: true, reason: 'Another sync is already running. Try again in a minute.' });
  try {
    return await trackRun(env, trigger, runSyncBalances);
  } finally {
    await releaseSyncLock(env, token);
  }
}

// --- Route: pull fresh balances from every connected bank and push them
// into Supabase, merged into your existing cards rather than overwriting
// anything you've set manually (promo APR, categories, statement balance
// you entered, etc). ---
async function runSyncBalances(env) {
  const syncStartedAt = new Date().toISOString();
  const connections = await getConnections(env);
  if (connections.length === 0) return json({ ok: false, reason: 'No bank connected yet.' });

  const plaidCards = [];
  const extras = await loadBankExtras(env);
  const connectionErrors = [];
  const connectionDetails = [];
  for (const conn of connections) {
    try {
      const liabilities = await plaidFetch(env, '/liabilities/get', { access_token: conn.access_token });
      const creditCount = (liabilities.liabilities?.credit || []).length;
      const allAccounts = liabilities.accounts || [];
      const creditAccountBalances = (liabilities.liabilities?.credit || []).map(l => {
        const acc = allAccounts.find(a => a.account_id === l.account_id);
        return {
          name: cardNameFor(acc, conn.institution_name),
          balanceFromPlaid: acc?.balances?.current ?? null,
          // Plaid only populates this for some account types (mainly
          // investments) -- for most credit/depository accounts it comes
          // back null, in which case we fall back to showing when THIS sync
          // request ran instead (see syncedAt on the overall response).
          plaidLastUpdated: acc?.balances?.last_updated_datetime ?? null
        };
      });
      connectionDetails.push({
        item_id: conn.item_id,
        institution: conn.institution_name,
        totalAccountsOnItem: allAccounts.length,
        creditAccountsFound: creditCount,
        accountTypesSeen: allAccounts.map(a => `${a.type}/${a.subtype}`),
        creditAccountBalances
      });
      (liabilities.liabilities?.credit || []).forEach(l => {
        const account = (liabilities.accounts || []).find(a => a.account_id === l.account_id);
        // Prefer official_name when the account's own nickname is missing or
        // is just a generic label like "Credit Card" -- official_name is
        // usually the actual product name.
        const name = cardNameFor(account, conn.institution_name);
        plaidCards.push({
          plaidAccountId: l.account_id,
          // Last 4 digits and bank name stay the same when a bank is connected
          // again, even though Plaid hands out new account ids.
          mask: account?.mask || null,
          institution: conn.institution_name || null,
          name,
          balance: account?.balances?.current ?? null,
          limit: account?.balances?.limit ?? null,
          statementBalance: l.last_statement_balance ?? null,
          min: l.minimum_payment_amount ?? null,
          dueDate: l.next_payment_due_date || null,
          apr: (l.aprs || []).find(a => a.apr_type === 'purchase_apr')?.apr_percentage ?? null,
          lastStatementDate: l.last_statement_issue_date || null
        });
      });
    } catch (err) {
      // item_id lets the app put a "Sign in" button on the right bank, even
      // when the same bank is connected twice. code is Plaid's error_code.
      const code = err.plaid?.error_code || null;
      if (!NO_CARDS_CODES.includes(code)) connectionErrors.push({ item_id: conn.item_id, institution: conn.institution_name, code, error: err.message });
    }
    // Checking/savings balances and transactions. A bank that hasn't agreed
    // to share them is noted and skipped; it never fails the card sync.
    try {
      await syncBankExtras(env, conn, extras);
    } catch (err) {
      extras.status[conn.item_id] = { ...(extras.status[conn.item_id] || {}), error: err.plaid?.error_code || err.message };
    }
  }

  // Pull current Supabase data, merge Plaid updates into matching cards by
  // plaidAccountId (added the first time a card is linked), and push back.
  const sb = supabaseConfig(env);
  const pulled = await pullPayload(sb);
  if (pulled.error) return pulled.error;
  const payload = pulled.payload || { cards: [] };
  const cards = payload.cards || [];
  const history = payload.history || [];
  // Cards you deliberately removed in the app are tracked here so a Plaid
  // sync can't silently resurrect one just because its linked bank account
  // is still connected -- deletion in the app should stick. Each record is
  // { id, deleted, updatedAt, name } rather than a plain id in a "deleted
  // set" -- a plain set could only ever grow when merged, which meant a
  // Restore in the app could never actually survive a merge against any
  // stale copy that still had the old tombstone.
  const cardDeletions = payload.cardDeletions || [];
  const isCardDeleted = (id) => {
    const rec = cardDeletions.find(d => d.id === id);
    return !!(rec && rec.deleted);
  };

  const now = Date.now();
  const today = syncStartedAt.slice(0, 10);
  const entryTime = (h) => new Date(h.date).getTime();

  // Payments logged in the app that already explained a bank balance drop, so
  // one payment can't hide two real ones. { [historyId]: timeMatched }, kept 30 days.
  let aliases = {};
  try { aliases = JSON.parse((await env.PLAID_TOKENS.get(ALIAS_KEY)) || '{}') || {}; } catch (e) { aliases = {}; }
  let aliasesChanged = false;
  let matched = {};
  try { matched = JSON.parse((await env.PLAID_TOKENS.get(MATCH_KEY)) || '{}') || {}; } catch (e) { matched = {}; }
  for (const id of Object.keys(matched)) if (now - matched[id] > 30 * DAY_MS) delete matched[id];
  let matchedChanged = false;
  const skippedAsLogged = [];

  let updatedCount = 0;
  let skippedDeletedCount = 0;
  const cardsNeedingAprReview = [];
  plaidCards.forEach(pc => {
    // This id is deterministic (same formula used below when a card is first
    // created), so it can be checked against the deletion records even for
    // an account that's no longer present in `cards` at all.
    const deterministicId = 'plaid_' + pc.plaidAccountId.slice(0, 8);
    const live = c => !c.deleted && !isCardDeleted(c.id);
    // 1) The card already linked to this account (or linked to it before, under an old id).
    let card = cards.find(c => live(c) && (c.plaidAccountId === pc.plaidAccountId || (c.plaidAltIds || []).includes(pc.plaidAccountId)));
    // 1b) An account this Worker already tied to a card (survives a device writing back an old copy).
    if (!card && aliases[pc.plaidAccountId]) {
      card = cards.find(c => live(c) && c.id === aliases[pc.plaidAccountId]) || null;
      if (card) card.plaidAltIds = [...new Set([...(card.plaidAltIds || []), pc.plaidAccountId])];
    }
    // 2) The same card seen through another connection to the same bank: Plaid gives the
    //    account a new id, but the last 4 digits and the bank match. Remember the new id.
    if (!card && pc.mask && pc.institution) {
      const same = cards.filter(c => live(c) && c.plaidMask === pc.mask && c.plaidInstitution === pc.institution);
      if (same.length === 1) {
        card = same[0];
        card.plaidAltIds = [...new Set([...(card.plaidAltIds || []), pc.plaidAccountId])];
        aliases[pc.plaidAccountId] = card.id;
        aliasesChanged = true;
      }
    }
    if (!card && isCardDeleted(deterministicId)) {
      skippedDeletedCount++;
      return;
    }
    // Never create a second card with an id that is already taken.
    if (!card && cards.some(c => c.id === deterministicId)) {
      skippedDeletedCount++;
      return;
    }
    if (!card) {
      // First time seeing this account -- add it as a new card. If Plaid
      // didn't report an APR, DO NOT silently default to 0% -- that would
      // falsely tell the payoff planner this card costs nothing, causing it
      // to deprioritize a card that might actually have a real high rate.
      // Flag it for manual review instead.
      card = {
        id: deterministicId,
        name: pc.name,
        color: '#4FA3FF',
        apr: pc.apr != null ? pc.apr : null,
        categories: [],
        plaidAccountId: pc.plaidAccountId,
        aprNeedsReview: pc.apr == null
      };
      cards.push(card);
    }
    // Remember which card this account belongs to (see ALIAS_KEY).
    if (aliases[pc.plaidAccountId] !== card.id) { aliases[pc.plaidAccountId] = card.id; aliasesChanged = true; }
    if (card.aprNeedsReview) cardsNeedingAprReview.push(card.name);

    // Log a history entry for whatever changed since the last sync, so a
    // bank-side balance change shows up in the chart, "this month" and
    // streaks like a payment you logged yourself -- unless it's a repeat of
    // one already logged, or a payment you already logged in the app.
    if (pc.balance != null && card.lastPlaidBalance != null) {
      const from = cents(card.lastPlaidBalance);
      const to = cents(pc.balance);
      const delta = cents(from - to); // positive = balance went down = a payment
      if (Math.abs(delta) > 0.005) {
        const type = delta > 0 ? 'payment' : 'charge';
        const amount = Math.abs(delta);
        // Same id for the same change on the same day, so two overlapping
        // runs write one entry, and the app's merge-by-id collapses repeats.
        const id = `bank_${card.id}_${from}_${to}_${today}`;
        const repeat = history.some(h =>
          h.cardId === card.id && h.note === BANK_NOTE &&
          (h.id === id || (h.bankFrom === from && h.bankTo === to && now - entryTime(h) < REPEAT_WINDOW_DAYS * DAY_MS)));
        // A payment you already logged in the app, now posting at the bank.
        const logged = type === 'payment' && !repeat && history.find(h =>
          h.cardId === card.id && h.type === 'payment' && !h.deleted && h.note !== BANK_NOTE &&
          !matched[String(h.id)] &&
          Math.abs((Number(h.amount) || 0) - amount) <= MATCH_TOLERANCE &&
          now - entryTime(h) <= MATCH_WINDOW_DAYS * DAY_MS && entryTime(h) <= now + DAY_MS);
        if (logged) {
          matched[String(logged.id)] = now;
          matchedChanged = true;
          skippedAsLogged.push(card.name);
        } else if (!repeat) {
          history.push({ id, cardId: card.id, type, amount, note: BANK_NOTE, date: syncStartedAt, bankFrom: from, bankTo: to });
        }
      }
    }

    // Only overwrite fields Plaid actually reports -- never clobber things
    // you've set manually that Plaid doesn't know about (like promo APR).
    if (pc.balance != null) {
      card.balance = pc.balance;
      card.lastPlaidBalance = pc.balance;
    }
    // Upgrade a generic bank label (never a name you typed) to the better one.
    if (isGenericCardName(String(card.name || '').replace(/\s*••\d+$/, '')) && pc.name && pc.name !== card.name && !isGenericCardName(pc.name)) card.name = pc.name;
    if (pc.mask) card.plaidMask = pc.mask;
    if (pc.institution) card.plaidInstitution = pc.institution;
    if (pc.limit != null) card.limit = pc.limit;
    if (pc.statementBalance != null) card.statementBalance = pc.statementBalance;
    // Banks report what's still owed toward this bill's minimum: Chase and
    // Capital One drop it to $0 once it's paid. Keep that as minDue (for the
    // due date it belongs to) and keep min as the card's usual minimum, so a
    // paid bill doesn't make the plan think the card has no minimum.
    if (pc.min != null) {
      card.minDue = pc.min;
      card.minDueFor = pc.dueDate || card.dueDate || null;
      card.minDueAt = syncStartedAt;
      if (pc.min > 0.005) card.min = pc.min;
    }
    if (pc.dueDate) card.dueDate = pc.dueDate;
    if (pc.lastStatementDate) card.lastStatementDate = pc.lastStatementDate;
    // Fill in the rate from the bank when the app has none (or a plain 0%
    // with no promo set up). A rate you typed yourself is never replaced.
    if (pc.apr != null) {
      card.plaidApr = pc.apr;
      const noRate = card.apr === null || card.apr === undefined || card.apr === '' || card.aprNeedsReview ||
        (Number(card.apr) === 0 && card.promoApr == null && !card.promoUntil);
      if (noRate && pc.apr > 0) {
        card.apr = pc.apr;
        delete card.aprNeedsReview;
        const i = cardsNeedingAprReview.indexOf(card.name);
        if (i >= 0) cardsNeedingAprReview.splice(i, 1);
      }
    }
    updatedCount++;
  });

  payload.cards = cards;
  payload.history = history;
  payload.lastPlaidSyncAt = syncStartedAt;
  if (extras.touched) {
    // A bank that couldn't be read keeps its last known balances, marked with when they are from.
    const missed = connections.map(c => c.item_id).filter(id => !extras.accountsRead.has(id));
    const kept = (payload.bankAccounts || []).filter(a => missed.includes(a.itemId))
      .map(a => ({ ...a, staleSince: a.staleSince || payload.bankDataAt || syncStartedAt }));
    payload.bankAccounts = [...extras.accounts, ...kept];
    payload.bankTransactions = bankTransactionList(extras.txns, now, connections.map(c => c.item_id));
    payload.bankDataAt = syncStartedAt;
  }
  const pushError = await pushPayload(sb, payload, syncStartedAt);
  if (pushError) return pushError;
  await saveBankExtras(env, extras, now, connections.map(c => c.item_id));
  // Only remember matches once the history they explain is saved.
  if (matchedChanged) await env.PLAID_TOKENS.put(MATCH_KEY, JSON.stringify(matched));
  if (aliasesChanged) await env.PLAID_TOKENS.put(ALIAS_KEY, JSON.stringify(aliases));

  return json({
    ok: true,
    syncedAt: syncStartedAt,
    cardsUpdated: updatedCount,
    connectionsUsed: connections.length,
    cardsSkippedAsDeleted: skippedDeletedCount || undefined,
    skippedAlreadyLogged: skippedAsLogged.length ? skippedAsLogged : undefined,
    cardsNeedingAprReview: cardsNeedingAprReview.length ? cardsNeedingAprReview : undefined,
    connectionErrors: connectionErrors.length ? connectionErrors : undefined,
    bankStatus: extras.status,
    bankAccountsFound: extras.accounts.length,
    transactionsAdded: extras.added || undefined,
    connectionDetails
  });
}

// --- Route: ask the bank for checking and savings balances right now. Plaid
// bills each successful call, so this only runs when the app's button is
// tapped (never on a schedule), only for banks with a checking or savings
// account, and at most once every 10 minutes. ---
const LIVE_KEY = 'live-balance-at';
const LIVE_GAP_MS = 10 * 60 * 1000;
async function handleLiveBalance(env) {
  const token = await acquireSyncLock(env);
  if (!token) return json({ ok: false, busy: true, error: 'A bank sync is running. Try again in a minute.' });
  try {
    return await trackRun(env, 'live', runLiveBalance);
  } finally {
    await releaseSyncLock(env, token);
  }
}

async function runLiveBalance(env) {
  const wait = Number(await env.PLAID_TOKENS.get(LIVE_KEY)) + LIVE_GAP_MS - Date.now();
  if (wait > 0) return json({ ok: false, tooSoon: true, error: `You just checked. Try again in ${Math.ceil(wait / 60000)} min.` });
  const sb = supabaseConfig(env);
  const before = await pullPayload(sb);
  if (before.error) return before.error;
  const known = before.payload?.bankAccounts || [];
  const connections = (await getConnections(env)).filter(c => known.some(a => a.itemId === c.item_id));
  if (!connections.length) return json({ ok: false, error: 'No checking or savings account is connected.' });

  const live = {}, errors = [];
  for (const conn of connections) {
    try {
      const ids = known.filter(a => a.itemId === conn.item_id).map(a => a.id);
      const r = await plaidFetch(env, '/accounts/balance/get', { access_token: conn.access_token, options: { account_ids: ids } });
      for (const a of r.accounts || []) if (ids.includes(a.account_id)) live[a.account_id] = a.balances || {};
    } catch (err) {
      errors.push({ item_id: conn.item_id, institution: conn.institution_name, code: err.plaid?.error_code || null, error: err.message });
    }
  }
  if (!Object.keys(live).length) return json({ ok: false, errors, error: errors.length ? `${errors[0].institution || 'Your bank'} didn't answer: ${errors[0].error}` : 'Your bank sent no balance.' });
  const at = new Date().toISOString();
  await env.PLAID_TOKENS.put(LIVE_KEY, String(Date.now()), { expirationTtl: LIVE_GAP_MS / 1000 });

  // Read again: the bank can take several seconds, and the app may have saved meanwhile.
  const pulled = await pullPayload(sb);
  if (pulled.error) return pulled.error;
  const payload = pulled.payload || before.payload;
  payload.bankAccounts = (payload.bankAccounts || []).map(a => {
    const b = live[a.id];
    // A bank that didn't answer keeps its number and its real age.
    if (!b) return { ...a, staleSince: a.staleSince || payload.bankDataAt || at };
    const { staleSince, ...rest } = a;
    return { ...rest, current: b.current ?? a.current, available: b.available ?? null, liveAt: at };
  });
  payload.bankDataAt = at;
  const pushError = await pushPayload(sb, payload, at);
  if (pushError) return pushError;
  return json({ ok: true, bankDataAt: at, bankAccounts: payload.bankAccounts, bankTransactions: payload.bankTransactions || [], errors: errors.length ? errors : undefined });
}

// --- Route: update a single loyalty/points program balance, called by the
// desktop bookmarklet after you click a balance on a loyalty site while
// already logged in yourself. No credentials are ever stored here -- this
// just writes one number into Supabase, matched by program name. ---
async function handleLoyaltyUpdate(env, program, balance) {
  if (!program || typeof program !== 'string') return json({ ok: false, error: 'Missing program name.' }, 400);
  if (typeof balance !== 'number' || isNaN(balance)) return json({ ok: false, error: 'Missing or invalid balance.' }, 400);

  const sb = supabaseConfig(env);
  const pulled = await pullPayload(sb);
  if (pulled.error) return pulled.error;
  const payload = pulled.payload || {};
  const loyaltyPrograms = payload.loyaltyPrograms || [];

  const now = new Date().toISOString();
  let entry = loyaltyPrograms.find(p => !p.deleted && p.name.toLowerCase() === program.trim().toLowerCase());
  let action;
  if (entry) {
    entry.balance = balance;
    entry.lastUpdated = now;
    action = 'updated';
  } else {
    entry = { id: 'bm_' + Date.now() + '_' + Math.round(Math.random() * 1e6), name: program.trim(), balance, valueCents: null, cardId: null, lastUpdated: now, deleted: false };
    loyaltyPrograms.push(entry);
    action = 'created';
  }

  payload.loyaltyPrograms = loyaltyPrograms;
  const pushError = await pushPayload(sb, payload, now);
  if (pushError) return pushError;

  return json({ ok: true, action, program: entry.name, balance: entry.balance });
}

// --- Route: list current card names, so the bookmarklet can show a pick
// list instead of requiring an exact free-typed match. ---
async function handleCardsList(env) {
  const sb = supabaseConfig(env);
  const pulled = await pullPayload(sb);
  if (pulled.error) return pulled.error;
  const cards = pulled.payload?.cards || [];
  return json({ ok: true, cards: cards.map(c => ({ id: c.id, name: c.name })) });
}

// --- Route: manually push a card's balance (and optionally due date /
// statement balance) -- a stopgap for cards Plaid hasn't populated
// Liabilities data for yet (e.g. a newly-connected account), called
// by the same bookmarklet used for loyalty balances. Matches by exact
// card name (case-insensitive), since that's what /cards-list returns. ---
async function handleCardUpdate(env, cardName, balance, dueDate, statementBalance) {
  if (!cardName || typeof cardName !== 'string') return json({ ok: false, error: 'Missing card name.' }, 400);
  if (typeof balance !== 'number' || isNaN(balance)) return json({ ok: false, error: 'Missing or invalid balance.' }, 400);

  const sb = supabaseConfig(env);
  const pulled = await pullPayload(sb);
  if (pulled.error) return pulled.error;
  const payload = pulled.payload || {};
  const cards = payload.cards || [];

  const card = cards.find(c => (c.name || '').trim().toLowerCase() === cardName.trim().toLowerCase());
  if (!card) {
    return json({ ok: false, error: 'No card found with that exact name.', availableCards: cards.map(c => c.name) }, 404);
  }

  card.balance = balance;
  if (dueDate) card.dueDate = dueDate; // expected as YYYY-MM-DD
  if (statementBalance != null && !isNaN(statementBalance)) card.statementBalance = statementBalance;

  payload.cards = cards;
  const pushError = await pushPayload(sb, payload, new Date().toISOString());
  if (pushError) return pushError;

  return json({ ok: true, card: card.name, balance: card.balance, dueDate: card.dueDate || null, statementBalance: card.statementBalance ?? null });
}

async function route(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });

  // Require a shared secret on every request. Without this, anyone who
  // discovers this Worker's URL could disconnect your bank, trigger a
  // sync, or attempt to hijack the stored connection -- none of which
  // need to be publicly reachable.
  const expected = (env.APP_SECRET || '').trim();
  const provided = (request.headers.get('x-app-secret') || '').trim();
  if (!expected) {
    return json({ ok: false, error: 'Server misconfigured: APP_SECRET is not set.' }, 500);
  }
  if (provided !== expected) {
    return json({ ok: false, error: 'Unauthorized.' }, 401);
  }

  try {
    if (url.pathname === '/create-link-token') {
      return await handleCreateLinkToken(env);
    }
    if (url.pathname === '/create-update-link-token') {
      const itemId = url.searchParams.get('item_id');
      return await handleCreateUpdateLinkToken(env, itemId, url.searchParams.get('share') === '1');
    }
    if (url.pathname === '/exchange-public-token') {
      const body = await request.json();
      return await handleExchangePublicToken(env, body.public_token);
    }
    if (url.pathname === '/sync-balances') {
      return await handleSyncBalances(env);
    }
    if (url.pathname === '/live-balance') {
      if (request.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
      return await handleLiveBalance(env);
    }
    if (url.pathname === '/connections') {
      return await handleListConnections(env);
    }
    if (url.pathname === '/disconnect') {
      const itemId = url.searchParams.get('item_id');
      return await handleDisconnect(env, itemId);
    }
    if (url.pathname === '/loyalty-update') {
      const body = await request.json();
      return await handleLoyaltyUpdate(env, body.program, typeof body.balance === 'string' ? parseFloat(body.balance) : body.balance);
    }
    if (url.pathname === '/cards-list') {
      return await handleCardsList(env);
    }
    if (url.pathname === '/card-update') {
      const body = await request.json();
      return await handleCardUpdate(
        env,
        body.cardName,
        typeof body.balance === 'string' ? parseFloat(body.balance) : body.balance,
        body.dueDate || null,
        body.statementBalance != null ? (typeof body.statementBalance === 'string' ? parseFloat(body.statementBalance) : body.statementBalance) : null
      );
    }
    return json({ ok: false, reason: 'Unknown route. Try /create-link-token, /exchange-public-token, or /sync-balances.' }, 404);
  } catch (err) {
    return json({ ok: false, error: err.message, plaid: err.plaid || null, diagnostic: err.diagnostic || null }, err.status || 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const res = await route(request, env, url);
    for (const [k, v] of Object.entries(corsHeaders(url.pathname))) res.headers.set(k, v);
    return res;
  },

  // Run the balance sync automatically once a day, same pattern as cc-reminder.
  // This bypasses fetch() entirely -- it calls the sync function directly --
  // so the secret check above doesn't apply to (or block) the scheduled run.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(handleSyncBalances(env, 'schedule'));
  }
};
