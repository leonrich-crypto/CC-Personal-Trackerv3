// Checks the signed pass that Cloudflare Access adds to every request.
// Access already blocks strangers before they get here. This is the second
// lock: if Access is ever turned off or skipped, or a setting is missing,
// every request is refused.
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const part = (s) => JSON.parse(new TextDecoder().decode(b64(s)));
let keys = { team: null, at: 0, byId: {} };
export const forgetKeys = () => { keys = { team: null, at: 0, byId: {} }; };

async function signingKey(team, kid, now, fetcher) {
  const fresh = keys.team === team && now - keys.at < 3600000;
  // A new key id can appear at any time, but look at most once a minute.
  if (!fresh || (!keys.byId[kid] && now - keys.at > 60000)) {
    const r = await fetcher(`${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
    if (!r.ok) throw Error('certs');
    const list = (await r.json()).keys || [], byId = {};
    for (const k of list) if (k.kty === 'RSA' && k.kid) byId[k.kid] = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    keys = { team, at: now, byId };
  }
  return keys.byId[kid] || null;
}

// Returns { ok, actor, until } or { ok: false, reason }. Never throws.
export async function signedIn(request, env, now = Date.now(), fetcher = fetch) {
  const no = (reason) => ({ ok: false, reason });
  const team = (env.TEAM_DOMAIN || '').trim().replace(/\/$/, ''), aud = (env.POLICY_AUD || '').trim(), email = (env.ALLOWED_EMAIL || '').trim().toLowerCase();
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !/^[0-9a-f]{64}$/.test(aud) || !email.includes('@')) return no('not-set-up');
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt) return no('no-pass');
  try {
    const bits = jwt.split('.');
    if (bits.length !== 3 || jwt.length > 8192) return no('bad-pass');
    const head = part(bits[0]), body = part(bits[1]);
    if (head.alg !== 'RS256' || typeof head.kid !== 'string') return no('bad-pass');
    const key = await signingKey(team, head.kid, now, fetcher);
    if (!key || !(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(bits[2]), new TextEncoder().encode(`${bits[0]}.${bits[1]}`)))) return no('bad-pass');
    const t = now / 1000;
    if (body.iss !== team || ![].concat(body.aud || []).includes(aud)) return no('wrong-app');
    if (typeof body.exp !== 'number' || body.exp <= t || (typeof body.nbf === 'number' && body.nbf > t + 30)) return no('expired');
    if (typeof body.email !== 'string' || body.email.trim().toLowerCase() !== email || !body.sub) return no('wrong-person');
    return { ok: true, actor: `user-${(await sha(`${aud}:${body.sub}`)).slice(0, 8)}`, until: body.exp * 1000 };
  } catch { return no('bad-pass'); }
}

export async function sha(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
