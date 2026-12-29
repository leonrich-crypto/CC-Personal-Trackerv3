// Request limits, one-time action tokens, the audit log and page protection.
import { sha } from './auth.mjs';
import { redact } from './redact.mjs';

export const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'",
  'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=31536000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()', 'X-Robots-Tag': 'noindex, nofollow'
};
export function protect(res) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(HEADERS)) out.headers.set(k, v);
  return out;
}
export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

// Counts one request in a fixed window. True while still under the limit.
export async function under(db, key, max, seconds, now = Date.now()) {
  const row = await db.prepare('INSERT INTO limits (key, n, until) VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET n = CASE WHEN until <= ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until <= ?3 THEN ?2 ELSE until END RETURNING n')
    .bind(key, now + seconds * 1000, now).first();
  return row.n <= max;
}

// The request must come from this same page. Browsers set these headers; pages can't fake them.
export function sameSite(request) {
  const origin = new URL(request.url).origin, site = request.headers.get('Sec-Fetch-Site');
  return request.headers.get('Origin') === origin && (site === null || site === 'same-origin') &&
    (request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json');
}

// A token works once, for one action, for one person, for 5 minutes.
export async function newToken(db, actor, action, now = Date.now()) {
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await db.prepare('INSERT INTO tokens (hash, actor, action, until) VALUES (?1, ?2, ?3, ?4)').bind(await sha(token), actor, action, now + 300000).run();
  return token;
}
export async function useToken(db, token, actor, action, now = Date.now()) {
  if (typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) return false;
  return !!(await db.prepare('DELETE FROM tokens WHERE hash = ?1 AND actor = ?2 AND action = ?3 AND until > ?4 RETURNING hash').bind(await sha(token), actor, action, now).first());
}

export async function audit(db, { actor, action, detail = '', result, cid }, now = Date.now()) {
  await db.prepare('INSERT INTO audit (at, actor, action, detail, result, cid) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(now, actor, action, redact(detail, 160), result, cid).run();
}

// Refused requests are counted, not described: no address, no headers, no path.
// Each running copy writes at most 30 a minute, so a flood can't use up the database.
let burst = { minute: 0, n: 0 };
export async function refused(db, reason, now = Date.now()) {
  const minute = Math.floor(now / 60000);
  if (burst.minute !== minute) burst = { minute, n: 0 };
  if (++burst.n > 30) return;
  try { await db.prepare('INSERT INTO refusals (hour, reason, n) VALUES (?1, ?2, 1) ON CONFLICT(hour, reason) DO UPDATE SET n = n + 1').bind(Math.floor(now / 3600000), reason).run(); } catch { /* refusing matters more */ }
}
