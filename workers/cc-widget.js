// cc-widget: read-only numbers for the iPhone Home Screen widget (widget/payoff-widget.js).
//
// One route: GET /summary with the header X-Widget-Key. It answers with short card names and
// balances, total set-aside cash, total owed, what is not covered, and when the data was saved.
// It never writes, never talks to Plaid, and has no KV binding. Don't add one.
//
// Settings, all as Secrets: WIDGET_KEY (made by the widget script, used nowhere else),
// SUPABASE_URL, SUPABASE_ANON_KEY, SYNC_CODE (same values as cc-reminder).
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/summary') return json({ error: 'Not found' }, 404);
    if (request.method !== 'GET') return json({ error: 'Use GET' }, 405);
    const key = trim(env.WIDGET_KEY);
    if (key.length < 32) return json({ error: 'WIDGET_KEY is not set in Cloudflare, or is too short' }, 503);
    if (!await sameText(request.headers.get('X-Widget-Key') || '', key)) return json({ error: 'Wrong widget password' }, 401);
    const missing = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SYNC_CODE'].filter(k => !trim(env[k]));
    if (missing.length) return json({ error: `Missing in Cloudflare: ${missing.join(', ')}` }, 503);
    try {
      const row = await readTracker(env);
      if (!row) return json({ error: 'No saved tracker data for this sync code' }, 404);
      return json(summary(row));
    } catch (e) {
      console.log('Widget read failed', e && e.status || 'network');   // no names, amounts or keys
      return json({ error: 'Could not read the tracker data' }, 502);
    }
  }
};

const trim = v => (typeof v === 'string' ? v.trim() : '');
// No CORS headers on purpose: web pages have no reason to read this
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});

// Compares hashes byte by byte, so the time it takes says nothing about the password
async function sameText(a, b) {
  const hash = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// Asks the database for these four parts only, not the whole tracker
async function readTracker(env) {
  const base = trim(env.SUPABASE_URL).replace(/\/$/, ''), key = trim(env.SUPABASE_ANON_KEY), code = trim(env.SYNC_CODE);
  const select = 'cards:payload->cards,reserves:payload->reserves,deletions:payload->cardDeletions,bankAt:payload->>lastPlaidSyncAt,updated_at';
  const res = await fetch(`${base}/rest/v1/tracker_sync?sync_code=eq.${encodeURIComponent(code)}&select=${encodeURIComponent(select)}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'x-sync-code': code }
  });
  if (!res.ok) throw Object.assign(new Error('database'), { status: res.status });
  return (await res.json())[0] || null;
}

// Same rules as widgetData() in index.html: tests/cc-widget.test.mjs compares the two
function summary(row) {
  const cents = n => Math.round((Number(n) || 0) * 100) / 100, sum = a => cents(a.reduce((s, n) => s + n, 0));
  const gone = new Set((row.deletions || []).filter(d => d.deleted).map(d => d.id));
  const list = (row.cards || []).filter(c => !c.deleted && !c.archived && !gone.has(c.id) && cents(c.balance) > 0).sort((a, b) => b.balance - a.balance);
  const names = widgetUnique(widgetNames(list).map(n => n.slice(0, 24).trim()));
  const owed = sum(list.map(c => cents(c.balance)));
  const reserved = Math.max(0, sum((row.reserves || []).filter(r => !r.deleted).map(r => Number(r.amount) || 0)));
  return {
    cards: list.map((c, i) => ({ name: names[i], balance: cents(c.balance) })),
    owed, reserved, left: Math.max(0, cents(owed - reserved)),
    bankAt: row.bankAt || null, savedAt: row.updated_at || null
  };
}

// ---- Short card names, copied from index.html ----
const WIDGET_BRANDS = [[/\b(amex|american express)\b/i, 'Amex'], [/\bcapital one\b/i, 'Capital One'], [/\bbank of america\b|\bbofa\b/i, 'BofA'], [/\bwells fargo\b/i, 'Wells Fargo'],
  [/\bu\.?s\.? bank\b/i, 'US Bank'], [/\bbest buy\b/i, 'Best Buy'], [/\bchase\b/i, 'Chase'], [/\bciti(bank)?\b/i, 'Citi'], [/\bdiscover\b/i, 'Discover'], [/\bapple\b/i, 'Apple'], [/\bbarclays\b/i, 'Barclays'],
  [/\bsynchrony\b/i, 'Synchrony'], [/\bpaypal\b/i, 'PayPal'], [/\bamazon\b/i, 'Amazon'], [/\btarget\b/i, 'Target'], [/\bcostco\b/i, 'Costco']];
// Letters only, so card endings never get copied
function widgetWords(name) {
  return String(name || '').replace(/\S*\p{N}\S*/gu, ' ').replace(/[^\p{L}&.'\- ]+/gu, ' ').split(/\s+/)
    .filter(w => /\p{L}/u.test(w) && !/^(card|credit|the|visa|mastercard|ending|in|from|by)$/i.test(w));
}
function widgetNames(list) {
  const parts = list.map(c => {
    const clean = String(c.name || '').replace(/[\p{N}]+/gu, ' '), brand = WIDGET_BRANDS.find(([re]) => re.test(clean));
    if (brand) return { short: brand[1], rest: widgetWords(clean.replace(brand[0], ' ')) };
    const w = widgetWords(c.name);
    return { short: w.slice(0, 2).join(' ') || 'Card', rest: w.slice(2) };
  });
  const same = parts.map(a => parts.filter(b => b.short === a.short).length > 1);
  return parts.map((a, i) => same[i] && a.rest.length ? `${a.short} ${a.rest[0]}` : a.short);
}
// Two cards must never read the same: Chase, Chase B
function widgetUnique(names) {
  const seen = new Set();
  return names.map(n => {
    let out = n;
    for (let k = 1; seen.has(out.toLowerCase()) && k < 26; k++) out = `${n} ${String.fromCharCode(65 + k)}`;
    seen.add(out.toLowerCase());
    return out;
  });
}
