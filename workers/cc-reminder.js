export default {
  // Runs automatically on the Cron Trigger schedule you set in the dashboard
  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkAndSendReminder(env).then(r => {
      // Shows in Cloudflare's logs. No card names or amounts.
      console.log(r.ok ? `Reminder check done, email sent: ${!!r.sent}` : `Reminder check failed at ${r.step} (${r.status})`);
    }));
  },

  // The only web routes are /unlock-code/send and /unlock-code/verify, for the app's lock screen.
  // Everything else is a plain 404: the reminder check runs from the cron schedule alone, so
  // opening this address can't send email or show anything about your cards.
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/unlock-code/')) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: unlockCors() });
      if (request.method !== 'POST') return unlockJson({ ok: false, error: 'Use POST.' }, 405);
      try { return await handleUnlockCode(url.pathname, request, env); }
      catch (err) { return unlockJson({ ok: false, error: String(err && err.message || err) }, 500); }
    }
    return new Response('Not found', { status: 404 });
  }
};

const APP_URL = 'https://leonrich-crypto.github.io/CC-Personal-Trackerv3/';
const TRIGGER_DAYS = [14, 7, 6, 5, 4, 3, 2, 1, 0]; // heads-up at 2 weeks, then daily for the final week through the due date
const AUTOPAY_DAYS = [3];        // autopay cards: one heads-up, so checking can cover it
const MISSING_DAY = -4;          // autopay or marked "I paid", and the bank still shows it unpaid 4 days after the due date
const PAY_WAIT_DAYS = 5;         // same as the app: how long "I paid" waits for the bank
const REENGAGE_AFTER_DAYS = 7;  // nudge if the app hasn't been opened in this many days

const fmt = (n) => '$' + (n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatDate = (dateStr) => new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const daysAwayLabel = (n) => n < 0 ? `${-n} days ago` : n === 0 ? 'due today' : n === 1 ? 'in 1 day' : `in ${n} days`;

function getEffectiveApr(card) {
  if (card.promoUntil && card.promoApr != null && card.promoApr !== '') {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const promoEnd = new Date(card.promoUntil + 'T00:00:00');
    if (today <= promoEnd) return parseFloat(card.promoApr);
  }
  return card.apr;
}

// What's still owed toward a card's current minimum (the app has the same
// rule). plaid-bridge stores the bank's figure as minDue for the due date in
// minDueFor; Chase and Capital One report $0 once it's paid, Amex keeps the
// full minimum, so payments since the statement closed also count.
function minDueNow(c, history) {
  const bal = Math.max(0, Number(c.balance) || 0);
  const usual = Math.max(0, Number(c.min) || 0);
  const payments = (after) => history
    .filter(h => h.cardId === c.id && h.type === 'payment' && !h.deleted && after(h))
    .reduce((s, h) => s + (Number(h.amount) || 0), 0);
  const paid = c.lastStatementDate ? payments(h => String(h.date || '').slice(0, 10) >= c.lastStatementDate) : null;
  if (c.minDue != null && c.minDueFor && c.minDueFor === c.dueDate) {
    let due = Math.max(0, Number(c.minDue) || 0);
    due = Math.max(0, due - payments(h => h.note !== 'Auto-detected from bank sync' && String(h.date || '') > (c.minDueAt || '')));
    if (paid != null && paid >= Math.max(due, usual) - 0.005) due = 0;
    return Math.min(due, bal);
  }
  if (paid != null) return Math.min(Math.max(0, usual - paid), bal);
  return Math.min(usual, bal);
}

async function checkAndSendReminder(env) {
  const trim = (v) => (typeof v === 'string' ? v.trim() : v);
  const SUPABASE_URL = trim(env.SUPABASE_URL);
  const SUPABASE_ANON_KEY = trim(env.SUPABASE_ANON_KEY);
  const SYNC_CODE = trim(env.SYNC_CODE);
  const RESEND_API_KEY = trim(env.RESEND_API_KEY);
  const REMINDER_EMAIL = trim(env.REMINDER_EMAIL);

  // 1. Pull your latest synced tracker data from Supabase
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/tracker_sync?sync_code=eq.${encodeURIComponent(SYNC_CODE)}&select=payload`,
    {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'x-sync-code': SYNC_CODE   // the database only returns the row for this code
      }
    }
  );

  if (!res.ok) {
    return { ok: false, step: 'supabase-fetch', status: res.status, detail: await res.text() };
  }

  const rows = await res.json();
  if (!rows.length) {
    return { ok: true, sent: false, reason: 'No synced data found for this sync code yet.' };
  }

  const payload = rows[0].payload || {};
  const cards = payload.cards || [];
  const reserves = payload.reserves || [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // --- Check 1: any card at exactly one of the trigger marks (14 or 7 days out)? ---
  const dueSoon = cards
    .map(c => {
      // A genuine $0 minimum (e.g. Chase reporting "no minimum payment due
      // right now" for this cycle) isn't something worth an email about --
      // skip it so you don't get nagged to pay $0. Only balance-and-date
      // checks were here before; now a real minimum owed is required too.
      // Uses what's still owed toward this bill, so a paid bill is skipped
      // too (see minDueNow below).
      const owedNow = minDueNow(c, payload.history || []);
      if (!c.dueDate || !(c.balance > 0.005) || !(owedNow > 0.005)) return null;
      const due = new Date(c.dueDate + 'T00:00:00');
      const daysAway = Math.round((due - today) / (1000 * 60 * 60 * 24));
      const linked = !!(c.plaidAccountId && payload.lastPlaidSyncAt && Date.now() - new Date(payload.lastPlaidSyncAt) < 7 * 86400000);
      const marked = linked && c.payWaitAt && c.payWaitFor === c.dueDate;
      const waiting = marked && Date.now() - new Date(c.payWaitAt) < PAY_WAIT_DAYS * 86400000;
      const days = waiting ? [0] : c.autopay ? AUTOPAY_DAYS : TRIGGER_DAYS;
      const missing = daysAway === MISSING_DAY && linked && (c.autopay || marked) && c.minDueFor === c.dueDate;
      if (!missing && !days.includes(daysAway)) return null;
      const note = missing ? 'Your bank has not shown a payment yet. Check that it went through.'
        : waiting ? 'You marked this as paid, but your bank has not shown it yet. Check that it went through.'
        : c.autopay ? 'Autopay is on for this card. Make sure checking can cover it.' : '';
      return { ...c, min: owedNow, daysAway, linked, note };
    })
    .filter(Boolean);

  // --- Check 2: has it been a week (or a multiple of one) since the app was last opened? ---
  const lastOpenedAt = payload.lastOpenedAt ? new Date(payload.lastOpenedAt) : null;
  let daysSinceOpened = null;
  if (lastOpenedAt) {
    const lastOpenedDay = new Date(lastOpenedAt);
    lastOpenedDay.setHours(0, 0, 0, 0);
    daysSinceOpened = Math.round((today - lastOpenedDay) / (1000 * 60 * 60 * 24));
  }
  const needsReengagement = daysSinceOpened !== null && daysSinceOpened >= REENGAGE_AFTER_DAYS && daysSinceOpened % REENGAGE_AFTER_DAYS === 0;

  if (dueSoon.length === 0 && !needsReengagement) {
    return {
      ok: true,
      sent: false,
      reason: `Nothing due at exactly ${TRIGGER_DAYS.join(' or ')} days out, and app was opened recently.`,
      daysSinceOpened
    };
  }

  const totalOwedAllCards = cards.reduce((s, c) => s + (c.balance || 0), 0);
  const totalMinDueSoon = dueSoon.reduce((s, c) => s + (c.min || 0), 0);
  const totalSetAside = reserves.filter(r => !r.deleted).reduce((s, r) => s + (r.amount || 0), 0);

  const setAsideNote = totalMinDueSoon > 0
    ? (totalSetAside >= totalMinDueSoon
        ? `You currently have ${fmt(totalSetAside)} set aside — enough to cover this.`
        : `You currently have ${fmt(totalSetAside)} set aside, which is ${fmt(totalMinDueSoon - totalSetAside)} short of what's due.`)
    : '';
  const setAsideColor = totalSetAside >= totalMinDueSoon ? '#16a34a' : '#dc2626';

  const windowDays = dueSoon.length ? Math.min(...dueSoon.map(c => c.daysAway)) : null;
  const windowClause = windowDays < 0 ? `that was due ${-windowDays} days ago`
    : dueSoon.some(c => c.daysAway !== windowDays) ? 'coming up'
    : windowDays === 0 ? 'due today'
    : windowDays === 1 ? 'due in 1 day'
    : windowDays === 7 ? 'due in 1 week'
    : windowDays === 14 ? 'due in 2 weeks'
    : `due in ${windowDays} days`;

  // ----- Plain-text version -----
  const dueSoonTextBlocks = dueSoon.map(c => {
    const effectiveApr = getEffectiveApr(c); const monthlyInterest = effectiveApr != null ? c.balance * (effectiveApr / 100 / 12) : null;
    const utilization = c.limit > 0 ? (c.balance / c.limit) * 100 : null;
    const lines = [
      c.name,
      `  Minimum due: ${fmt(c.min)}${c.minMode === 'auto' ? ` (auto — ${c.minPercent || 0}% of statement balance, min ${fmt(c.minFloor || 0)})` : ''}`,
      `  Due date: ${formatDate(c.dueDate)} (${daysAwayLabel(c.daysAway)})`,
      `  Current balance: ${fmt(c.balance)}`,
      ...(c.statementBalance > 0.005 ? [`  Statement balance: ${fmt(c.statementBalance)}`] : []),
      `  APR: ${effectiveApr != null ? effectiveApr + '%' + (effectiveApr !== c.apr ? ' (promo, until ' + c.promoUntil + ')' : '') : 'n/a'}`
    ];
    if (c.note) lines.splice(1, 0, `  ${c.note}`);
    if (monthlyInterest != null) lines.push(`  Costing you about ${fmt(monthlyInterest)}/month in interest`);
    if (utilization != null) lines.push(`  Utilization: ${utilization.toFixed(0)}%${utilization >= 30 ? ' (high — may affect your credit score)' : ''}`);
    if (c.cycleStreak > 0) lines.push(`  🔥 ${c.cycleStreak} on-time cycle${c.cycleStreak === 1 ? '' : 's'} in a row on this card`);
    return lines.join('\n');
  });

  const textSections = [];
  if (dueSoon.length > 0) {
    textSections.push(
      `The following card${dueSoon.length > 1 ? 's have' : ' has'} a payment ${windowClause}:\n\n` +
      dueSoonTextBlocks.join('\n\n') +
      `\n\n---\n` +
      (dueSoon.length > 1 ? `Combined minimum due: ${fmt(totalMinDueSoon)}\n` : '') +
      (setAsideNote ? `${setAsideNote}\n` : '') +
      `Total owed across all cards: ${fmt(totalOwedAllCards)}`
    );
  }
  if (needsReengagement) {
    textSections.push(
      `It's been about ${daysSinceOpened} days since you last opened your tracker. Your current total owed is ${fmt(totalOwedAllCards)} — worth a quick check-in.`
    );
  }

  const howTo = dueSoon.some(c => !c.linked)
    ? "Once you've made this payment, log it in the app so your balances and payoff progress stay accurate."
    : "Pay in your bank's app. Your tracker updates after the next bank sync.";

  const body =
    `Credit Card Payoff Tracker\n\n` +
    textSections.join('\n\n') +
    `\n\nOpen your tracker: ${APP_URL}\n\n` +
    (dueSoon.length > 0 ? `${howTo}\n\n` : '') +
    `Sent automatically by your Credit Card Payoff Tracker.`;

  // ----- HTML version -----
  const dueSoonHtmlBlocks = dueSoon.map(c => {
    const effectiveApr = getEffectiveApr(c); const monthlyInterest = effectiveApr != null ? c.balance * (effectiveApr / 100 / 12) : null;
    const utilization = c.limit > 0 ? (c.balance / c.limit) * 100 : null;
    const highUtil = utilization != null && utilization >= 30;
    return `
    <div style="background:#f8fafc;border-left:4px solid ${esc(c.color || '#4FA3FF')};border-radius:6px;padding:16px 18px;margin-bottom:14px;">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:14px;margin:0 0 10px;">
        <p style="font-size:19px;font-weight:700;margin:0;color:#0f172a;">${esc(c.name)}</p>
        <span style="display:inline-block;background:${c.daysAway <= 1 ? '#fee2e2' : c.daysAway <= 3 ? '#ffedd5' : '#dbeafe'};color:${c.daysAway <= 1 ? '#b91c1c' : c.daysAway <= 3 ? '#c2410c' : '#1d4ed8'};font-size:13px;font-weight:700;padding:4px 10px;border-radius:999px;margin-left:14px;">${c.daysAway < 0 ? `Due ${-c.daysAway} days ago` : c.daysAway === 0 ? 'Due today' : c.daysAway === 1 ? 'Due in 1 day' : `Due in ${c.daysAway} days`}</span>
      </div>
      ${c.note ? `<p style="font-size:14px;margin:0 0 10px;color:#334155;">${esc(c.note)}</p>` : ''}
      <table style="width:100%;font-size:15px;color:#334155;border-collapse:collapse;">
        <tr><td style="padding:3px 0;">Minimum due${c.minMode === 'auto' ? ' <span style="display:inline-block;background:#dbeafe;color:#1d4ed8;font-size:10px;font-weight:700;padding:2px 6px;border-radius:999px;margin-left:4px;">AUTO</span>' : ''}</td><td style="padding:3px 0;text-align:right;font-weight:700;font-size:17px;color:#0f172a;">${fmt(c.min)}</td></tr>
        ${c.minMode === 'auto' ? `<tr><td colspan="2" style="padding:0 0 3px;font-size:12px;color:#64748b;">${c.minPercent || 0}% of statement balance, minimum ${fmt(c.minFloor || 0)}</td></tr>` : ''}
        <tr><td style="padding:3px 0;">Due date</td><td style="padding:3px 0;text-align:right;">${formatDate(c.dueDate)}</td></tr>
        <tr><td style="padding:3px 0;">Current balance</td><td style="padding:3px 0;text-align:right;font-weight:600;">${fmt(c.balance)}</td></tr>
        ${c.statementBalance > 0.005 ? `<tr><td style="padding:3px 0;">Statement balance</td><td style="padding:3px 0;text-align:right;font-weight:600;">${fmt(c.statementBalance)}</td></tr>` : ''}
        <tr><td style="padding:3px 0;">APR</td><td style="padding:3px 0;text-align:right;">${effectiveApr != null ? effectiveApr + '%' + (effectiveApr !== c.apr ? ' (promo)' : '') : 'n/a'}</td></tr>
        ${monthlyInterest != null ? `<tr><td style="padding:3px 0;">Monthly interest cost</td><td style="padding:3px 0;text-align:right;color:#dc2626;font-weight:600;">${fmt(monthlyInterest)}</td></tr>` : ''}
        ${utilization != null ? `<tr><td style="padding:3px 0;">Utilization</td><td style="padding:3px 0;text-align:right;font-weight:600;color:${highUtil ? '#dc2626' : '#334155'};">${utilization.toFixed(0)}%${highUtil ? ' ⚠️' : ''}</td></tr>` : ''}
      </table>
      ${c.cycleStreak > 0 ? `<p style="font-size:14px;color:#b45309;font-weight:600;margin:10px 0 0;">🔥 ${c.cycleStreak} on-time cycle${c.cycleStreak === 1 ? '' : 's'} in a row on this card</p>` : ''}
    </div>
  `;
  }).join('');

  const htmlSections = [];
  if (dueSoon.length > 0) {
    htmlSections.push(`
      <p style="font-size:16px;margin:0 0 18px;line-height:1.5;">The following card${dueSoon.length > 1 ? 's have' : ' has'} a payment ${windowClause}:</p>
      ${dueSoonHtmlBlocks}
      <div style="border-top:1px solid #e2e8f0;margin:22px 0 0;padding-top:18px;">
        ${dueSoon.length > 1 ? `<p style="font-size:16px;margin:0 0 10px;">Combined minimum due: <strong>${fmt(totalMinDueSoon)}</strong></p>` : ''}
        ${setAsideNote ? `<p style="font-size:16px;font-weight:600;margin:0 0 10px;color:${setAsideColor};">${setAsideNote}</p>` : ''}
        <p style="font-size:16px;margin:0;">Total owed across all cards: <strong>${fmt(totalOwedAllCards)}</strong></p>
      </div>
    `);
  }
  if (needsReengagement) {
    htmlSections.push(`
      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:16px 18px;margin-top:${dueSoon.length > 0 ? '22px' : '0'};">
        <p style="font-size:15px;margin:0;color:#92400e;">👋 It's been about <strong>${daysSinceOpened} days</strong> since you last opened your tracker. Your current total owed is <strong>${fmt(totalOwedAllCards)}</strong> — worth a quick check-in.</p>
      </div>
    `);
  }

  const htmlContent = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:28px 24px;color:#1a1a1a;">
      <p style="font-size:22px;font-weight:700;margin:0 0 2px;color:#0f172a;">💳 Credit Card Payoff Tracker</p>
      <p style="font-size:15px;color:#64748b;margin:0 0 22px;">${dueSoon.length > 0 ? 'Payment Reminder' : 'Check-in'}</p>

      ${htmlSections.join('')}

      <a href="${APP_URL}" style="display:inline-block;margin:24px 0 0;padding:13px 26px;background:#4FA3FF;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:700;font-size:16px;">Open your tracker</a>

      ${dueSoon.length > 0 ? `<p style="font-size:14px;color:#64748b;margin:20px 0 0;line-height:1.5;">${howTo}</p>` : ''}

      <p style="font-size:12px;color:#94a3b8;margin:26px 0 0;">Sent automatically by your Credit Card Payoff Tracker.</p>
    </div>
  `;

  const subject = dueSoon.length > 0
    ? `💳 Payment reminder: ${dueSoon.map(c => c.name).join(', ')}`
    : `💳 Checking in on your cards`;

  // 2. Send a normal email to your own inbox via Resend. The free tier only
  //    allows sending to your own account email — which is exactly what we do.
  const sendRes = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: 'Credit Card Payoff Tracker <onboarding@resend.dev>',
      to: REMINDER_EMAIL,
      subject,
      text: body,
      html: htmlContent
    })
  });

  if (!sendRes.ok) {
    const keyPresent = typeof RESEND_API_KEY === 'string' && RESEND_API_KEY.length > 0;
    const keyDiagnostic = keyPresent
      ? { length: RESEND_API_KEY.length, startsWith: RESEND_API_KEY.slice(0, 3), hasWhitespace: /\s/.test(RESEND_API_KEY) }
      : { present: false };
    return { ok: false, step: 'resend-email-send', status: sendRes.status, detail: await sendRes.text(), keyDiagnostic };
  }

  return {
    ok: true,
    sent: true,
    cardsNotified: dueSoon.map(c => c.name),
    reengagementIncluded: needsReengagement,
    daysSinceOpened
  };
}


// ===================== Email unlock code (app lock screen) =====================
// If Face ID / fingerprint can't open the app, it can ask for a 6-digit code.
// The code only ever goes to REMINDER_EMAIL (set in Cloudflare), never to an
// address the caller picks. Only a hash is stored (in the UNLOCK_KV binding),
// it expires in 10 minutes, allows 5 tries, and at most 3 codes are sent per hour.
// Needs: a KV namespace bound as UNLOCK_KV. Optional: APP_SECRET (if set, the app
// must send the same value, like your other Workers).
const UNLOCK_ORIGIN = new URL(APP_URL).origin;

function unlockCors() {
  return {
    'Access-Control-Allow-Origin': UNLOCK_ORIGIN,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-App-Secret',
    'Access-Control-Max-Age': '86400'
  };
}
function unlockJson(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...unlockCors() } });
}
async function sha256Hex(str) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)));
  return Array.from(d, b => b.toString(16).padStart(2, '0')).join('');
}
function maskEmail(e) {
  const [u, d] = String(e).split('@');
  if (!d) return 'your email';
  return (u.length <= 2 ? u[0] + '•' : u[0] + '•'.repeat(Math.min(6, u.length - 2)) + u[u.length - 1]) + '@' + d;
}
function sixDigits() {
  const buf = new Uint32Array(1);
  let n;
  do { crypto.getRandomValues(buf); n = buf[0]; } while (n >= 4294000000);   // avoid modulo bias
  return String(n % 1000000).padStart(6, '0');
}

async function handleUnlockCode(path, request, env) {
  const trim = (v) => (typeof v === 'string' ? v.trim() : v);
  const KV = env.UNLOCK_KV;
  const RESEND_API_KEY = trim(env.RESEND_API_KEY);
  const REMINDER_EMAIL = trim(env.REMINDER_EMAIL);
  if (env.APP_SECRET && request.headers.get('X-App-Secret') !== trim(env.APP_SECRET)) return unlockJson({ ok: false, error: 'Wrong APP_SECRET' }, 401);
  if (!KV) return unlockJson({ ok: false, error: "Email codes need a KV namespace bound to cc-reminder as UNLOCK_KV." });
  if (!RESEND_API_KEY || !REMINDER_EMAIL) return unlockJson({ ok: false, error: 'cc-reminder is missing RESEND_API_KEY or REMINDER_EMAIL.' });
  let data = {};
  try { data = await request.json(); } catch (e) {}
  const now = Date.now();

  if (path === '/unlock-code/send') {
    const rate = (await KV.get('unlock:rate', 'json')) || { sends: [] };
    rate.sends = rate.sends.filter(t => t > now - 3600000);
    if (rate.sends.length >= 3) return unlockJson({ ok: false, error: 'Too many codes sent. Try again in an hour.' });
    const code = sixDigits();
    const salt = crypto.randomUUID();
    await KV.put('unlock:code', JSON.stringify({ hash: await sha256Hex(salt + code), salt, exp: now + 600000, tries: 0 }), { expirationTtl: 900 });
    rate.sends.push(now);
    await KV.put('unlock:rate', JSON.stringify(rate), { expirationTtl: 3700 });
    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Credit Card Payoff Tracker <onboarding@resend.dev>',
        to: REMINDER_EMAIL,
        subject: `${code} is your Payoff Tracker unlock code`,
        text: `Your unlock code is ${code}\n\nIt works for 10 minutes. If you didn't try to unlock the app, you can ignore this email.`,
        html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:420px;margin:0 auto;padding:28px 24px;color:#0f172a;">
          <p style="font-size:20px;font-weight:700;margin:0 0 6px;">💳 Credit Card Payoff Tracker</p>
          <p style="font-size:15px;color:#64748b;margin:0 0 20px;">Your unlock code</p>
          <p style="font-size:34px;font-weight:800;letter-spacing:8px;margin:0 0 20px;font-family:ui-monospace,Menlo,monospace;">${code}</p>
          <p style="font-size:14px;color:#64748b;margin:0;line-height:1.5;">It works for 10 minutes. If you didn't try to unlock the app, you can ignore this email.</p>
        </div>`
      })
    });
    if (!sendRes.ok) {
      await KV.delete('unlock:code');
      let detail = ''; try { detail = (await sendRes.json()).message || ''; } catch (e) {}
      return unlockJson({ ok: false, error: `The email didn't send (Resend said ${sendRes.status}${detail ? ': ' + detail : ''}).` });
    }
    return unlockJson({ ok: true, to: maskEmail(REMINDER_EMAIL) });
  }

  if (path === '/unlock-code/verify') {
    const rec = await KV.get('unlock:code', 'json');
    if (!rec || rec.exp < now) return unlockJson({ ok: false, error: 'That code expired. Send a new one.' });
    if (rec.tries >= 5) { await KV.delete('unlock:code'); return unlockJson({ ok: false, error: 'Too many wrong tries. Send a new code.' }); }
    const code = String(data.code || '').replace(/\D/g, '');
    if (code.length === 6 && await sha256Hex(rec.salt + code) === rec.hash) {
      await KV.delete('unlock:code');
      return unlockJson({ ok: true });
    }
    rec.tries++;
    await KV.put('unlock:code', JSON.stringify(rec), { expirationTtl: 900 });
    return unlockJson({ ok: false, error: rec.tries >= 5 ? 'Too many wrong tries. Send a new code.' : "That code isn't right. Check the email and try again." });
  }
  return unlockJson({ ok: false, error: 'Not found' }, 404);
}
