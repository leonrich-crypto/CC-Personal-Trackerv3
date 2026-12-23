// cc-push: phone reminders for the Credit Card Payoff Tracker.
//
// The app sends this Worker a short list of upcoming reminders (title, text,
// when to send). Every hour, a cron trigger sends any that are due as a Web
// Push notification to your phone. Nothing else about your accounts is stored.
//
// Bindings and settings (Cloudflare dashboard -> Workers -> cc-push -> Settings):
//   KV namespace binding   PUSH_KV            (create a KV namespace, bind it with this name)
//   Secret                 APP_SECRET         (same value as your plaid-bridge APP_SECRET)
//   Secret                 VAPID_PUBLIC_KEY   (from the key generator step)
//   Secret                 VAPID_PRIVATE_KEY  (from the key generator step)
//   Variable               VAPID_SUBJECT      (mailto:you@example.com)
//   Variable (optional)    ALLOWED_ORIGIN     (e.g. https://leonrich-crypto.github.io)
//   Cron trigger           0 * * * *          (every hour)

const enc = new TextEncoder();

function b64uToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64u(bytes) {
  let bin = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function concat(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hmac(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}
async function sha256Hex(str) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(str)));
  return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}

// ---- VAPID (RFC 8292): a signed token that says this push came from you ----
async function vapidAuthHeader(endpoint, env) {
  const pub = b64uToBytes(env.VAPID_PUBLIC_KEY);          // 65-byte uncompressed P-256 point
  const jwk = {
    kty: 'EC', crv: 'P-256', ext: true,
    x: bytesToB64u(pub.slice(1, 33)), y: bytesToB64u(pub.slice(33, 65)),
    d: env.VAPID_PRIVATE_KEY
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = bytesToB64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = bytesToB64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || 'mailto:noreply@example.com'
  })));
  const unsigned = `${header}.${claims}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${bytesToB64u(sig)}, k=${env.VAPID_PUBLIC_KEY}`;
}

// ---- Payload encryption (RFC 8291, aes128gcm): only your phone can read it ----
async function encryptPayload(subscription, plaintext) {
  const uaPublic = b64uToBytes(subscription.keys.p256dh);
  const authSecret = b64uToBytes(subscription.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));

  const prkKey = await hmac(authSecret, ecdhSecret);
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = (await hmac(prkKey, concat(keyInfo, new Uint8Array([1])))).slice(0, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const padded = concat(enc.encode(plaintext), new Uint8Array([2]));   // 0x02 = last (only) record
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded));

  const rs = new Uint8Array([0, 0, 0x10, 0]);                          // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ciphertext);
}

async function sendPush(subscription, message, env) {
  const body = await encryptPayload(subscription, JSON.stringify(message));
  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': await vapidAuthHeader(subscription.endpoint, env),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Urgency': 'normal'
    },
    body
  });
  return res.status;
}

// ---- HTTP API used by the app ----
function cors(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-App-Secret',
    'Access-Control-Max-Age': '86400'
  };
}
function json(data, status, env) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...cors(env) } });
}

function cleanReminders(list) {
  const now = Date.now();
  return (Array.isArray(list) ? list : [])
    .filter(r => r && typeof r.id === 'string' && Number.isFinite(r.at) && r.at > now - 2 * 86400000 && r.at < now + 400 * 86400000)
    .slice(0, 60)
    .map(r => ({ id: r.id.slice(0, 120), at: r.at, title: String(r.title || '').slice(0, 80), body: String(r.body || '').slice(0, 200), url: String(r.url || './').slice(0, 200) }));
}

async function handleFetch(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env) });
  const url = new URL(request.url);

  if (request.method === 'GET' && url.pathname === '/vapid-public-key') {
    return json({ key: env.VAPID_PUBLIC_KEY || null }, 200, env);
  }
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404, env);
  if (!env.APP_SECRET || request.headers.get('X-App-Secret') !== env.APP_SECRET) return json({ error: 'Wrong APP_SECRET' }, 401, env);

  let data;
  try { data = await request.json(); } catch (e) { return json({ error: 'Bad JSON' }, 400, env); }
  const sub = data && data.subscription;
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    return json({ error: 'Missing or invalid subscription' }, 400, env);
  }
  const kvKey = 'sub:' + await sha256Hex(sub.endpoint);

  if (url.pathname === '/subscribe') {
    const existing = await env.PUSH_KV.get(kvKey, 'json');
    const reminders = cleanReminders(data.reminders);
    const ids = new Set(reminders.map(r => r.id));
    const sent = (existing && Array.isArray(existing.sent) ? existing.sent : []).filter(id => ids.has(id));
    await env.PUSH_KV.put(kvKey, JSON.stringify({ subscription: sub, reminders, sent, updatedAt: Date.now() }));
    return json({ ok: true, scheduled: reminders.filter(r => !sent.includes(r.id)).length }, 200, env);
  }
  if (url.pathname === '/unsubscribe') {
    await env.PUSH_KV.delete(kvKey);
    return json({ ok: true }, 200, env);
  }
  if (url.pathname === '/test') {
    const status = await sendPush(sub, { title: 'Reminders are on', body: "You'll get a heads-up before each card is due.", tag: 'test', url: './' }, env);
    return json({ ok: status >= 200 && status < 300, status }, 200, env);
  }
  return json({ error: 'Not found' }, 404, env);
}

// ---- Hourly: send whatever is due ----
async function runSchedule(env) {
  const now = Date.now();
  let cursor;
  do {
    const page = await env.PUSH_KV.list({ prefix: 'sub:', cursor });
    for (const k of page.keys) {
     // One broken device must not stop the others from getting theirs.
     try {
      const rec = await env.PUSH_KV.get(k.name, 'json');
      if (!rec || !rec.subscription) continue;
      const sent = new Set(rec.sent || []);
      const due = (rec.reminders || []).filter(r => r.at <= now && r.at > now - 36 * 3600000 && !sent.has(r.id));
      if (!due.length) continue;
      const msg = due.length === 1
        ? { title: due[0].title, body: due[0].body, tag: due[0].id, url: due[0].url }
        : { title: `${due.length} reminders`, body: due.map(r => r.title).join('\n').slice(0, 400), tag: 'due-batch', url: './' };
      const status = await sendPush(rec.subscription, msg, env);
      if (status === 404 || status === 410) { await env.PUSH_KV.delete(k.name); continue; }   // phone unsubscribed
      if (status >= 200 && status < 300) {
        due.forEach(r => sent.add(r.id));
        rec.sent = [...sent];
        rec.reminders = (rec.reminders || []).filter(r => r.at > now - 2 * 86400000);
        await env.PUSH_KV.put(k.name, JSON.stringify(rec));
      } else console.log(`A reminder was not accepted (${status}); trying again next hour`);
     } catch (err) {
      console.log(`A device was skipped: ${err && err.name || 'error'}`);   // no names or amounts in logs
     }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

export default {
  fetch: (request, env) => handleFetch(request, env).catch(err => json({ error: String(err && err.message || err) }, 500, env)),
  scheduled: (event, env, ctx) => { ctx.waitUntil(runSchedule(env)); }
};

