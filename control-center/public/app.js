// Control Center page. It only reads the private API on this same address.
// All text is written as text, never as HTML, so nothing it shows can run.
'use strict';
(() => {
const store = { get: () => { try { return localStorage.getItem('control-center-theme'); } catch { return null; } }, set: (v) => { try { localStorage.setItem('control-center-theme', v); } catch { /* private window */ } } };
const root = document.documentElement;
root.dataset.theme = store.get() === 'light' ? 'light' : 'dark';

// ---- Small helpers ----
const SVG = 'http://www.w3.org/2000/svg', MIN = 60000, H = 3600000, D = 24 * H;
function put(el, kids) { for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : String(k)); return el; }
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'on') for (const [e, f] of Object.entries(v)) el.addEventListener(e, f);
    else if (k === 'css') for (const [p, x] of Object.entries(v)) el.style[p] = x;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return put(el, kids);
}
function s(tag, props, ...kids) { const el = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(props || {})) el.setAttribute(k, v); return put(el, kids); }
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? nf.format(v) : null);
const span = (v) => (typeof v !== 'number' ? null : v < 1000 ? `${n(v)} ms` : `${n(v / 1000)} s`);
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayOf = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const when = (t) => { t = typeof t === 'string' ? Date.parse(t) : t; if (!t) return null; const now = Date.now(); return sameDay(t, now) ? `Today ${clock(t)}` : sameDay(t, now - D) ? `Yesterday ${clock(t)}` : sameDay(t, now + D) ? `Tomorrow ${clock(t)}` : `${dayOf(t)}, ${clock(t)}`; };
const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - t) / MIN)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const utcDay = (t) => new Date(t).toISOString().slice(0, 10);

const SHAPE = { ok: () => s('circle', { cx: 6, cy: 6, r: 5, fill: 'currentColor' }), wr: () => s('path', { d: 'M6 .8 11.6 11H.4Z', fill: 'currentColor' }), bd: () => s('rect', { x: 1, y: 1, width: 10, height: 10, rx: 2, fill: 'currentColor' }), nm: () => s('circle', { cx: 6, cy: 6, r: 4.4, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-dasharray': '2.4 2' }) };
const st = (k, text) => h(`span.st.${k}`, null, s('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, SHAPE[k]()), text);
const missing = (text = 'Not measured') => st('nm', text);
const or = (v, text) => (v === null || v === undefined || v === '' ? missing(text) : v);

// ---- Data ----
let S = null, HIST = [], RUNS = [], LOGS = [], SEC = null, problem = null, loaded = 0, stamp = 0;
let page = 'overview', period = 'today', logShow = 'all', logMore = false, busy = false, runLimit = 15;
const opened = new Set();
class SignedOut extends Error {}
async function api(path, options) {
  const r = await fetch(path, { redirect: 'manual', cache: 'no-store', ...options });
  if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403 && !(r.headers.get('Content-Type') || '').includes('json')) throw new SignedOut();
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(b.message || 'That did not work. Try again.'), { code: b.error });
  return b;
}
async function act(action, input = {}) {
  const { token } = await api(`/api/token?action=${action}`);
  return api(`/api/do/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, ...input }) });
}
async function load(force) {
  try {
    const next = await api('/api/state'), at = Math.max(0, ...Object.values(next.snaps).map((x) => x.at || 0));
    const changed = force || at !== stamp || !S;
    S = next; stamp = at; problem = null; loaded = Date.now();
    if (changed) { [HIST, RUNS] = await Promise.all([api('/api/history').then((x) => x.days), api('/api/runs').then((x) => x.runs)]); await pageData(); draw(); } else tick();
  } catch (e) { const was = problem; problem = e instanceof SignedOut ? 'signed-out' : 'offline'; if (problem !== was) draw(); }
}
async function pageData() {
  if (page === 'logs') { LOGS = (await api(`/api/logs?show=${logShow}`)).logs; logMore = LOGS.length === 100; }
  if (page === 'security') SEC = await api('/api/security');
}
const snap = (id) => S.snaps[id], data = (id) => S.snaps[id]?.data;
const stale = (id) => { const x = snap(id); return !!x?.good_at && Date.now() - x.good_at > Math.max(40, x.every * 2.5) * MIN; };
// One honest answer about a source: null when its numbers are current.
function gap(id) { const x = snap(id); if (!x?.good_at) return missing(x?.error === 'not-set-up' ? 'Not set up' : 'Not measured'); return stale(id) ? st('wr', 'Out of date') : null; }
const series = (service, metric, days) => { const by = new Map(HIST.filter((r) => r.service === service && r.metric === metric).map((r) => [r.day, r.value])); return Array.from({ length: days }, (_, i) => { const d = utcDay(Date.now() - (days - 1 - i) * D); return { d, v: by.has(d) ? by.get(d) : null }; }); };
const total = (service, metric, month) => { const now = Date.now(), rows = HIST.filter((r) => r.service === service && r.metric === metric && (month ? r.day.startsWith(utcDay(now).slice(0, 7)) : r.day === utcDay(now))); return rows.length ? rows.reduce((a, r) => a + r.value, 0) : null; };

// Next or previous times for a simple cron line, in the browser's clock.
function times(cron, from, to) {
  const f = cron.split(' '), hit = (x, v) => x === '*' || x.split(',').some((y) => (y.startsWith('*/') ? v % Number(y.slice(2)) === 0 : Number(y) === v)), out = [];
  for (let t = Math.ceil(from / MIN) * MIN; t < to && out.length < 200; t += MIN) { const d = new Date(t); if (hit(f[0], d.getUTCMinutes()) && hit(f[1], d.getUTCHours()) && hit(f[2], d.getUTCDate()) && hit(f[3], d.getUTCMonth() + 1) && hit(f[4], d.getUTCDay())) out.push(t); }
  return out;
}
const cronsOf = (w) => data('setup')?.workers?.[w]?.crons ?? (data('setup')?.workers?.[w]?.deployed ? S.registry[w]?.crons || [] : null);

// ---- Building blocks ----
const table = (heads, rows, none = 'Nothing yet.') => (rows.length ? h('.b.scroll', null, h('table', null, h('thead', null, h('tr', null, heads.map(([t, c]) => h('th', { class: c, scope: 'col' }, t)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c, i) => h('td', { class: heads[i][1] }, c))))))) : h('.b.empty', null, none));
const h2 = (t, note) => h('h2', null, t, note && h('small', null, note));
const facts = (rows, two) => h(two ? 'dl.two' : 'dl', null, rows.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v))));
const sub = (a, b) => [a, b && h('small', null, b)];
function meter(label, value, limit) {
  const pct = Math.min(100, (value / limit) * 100), bar = h('i', { css: { width: `${pct}%` } }); if (pct >= S.limits.quotaPct) bar.className = 'w';
  return h('div', null, label, h('.q', { role: 'meter', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `${Math.round(pct)}% used` }, bar));
}
function chart(title, head, note, unit, lines, labels) {
  const all = lines.flatMap((l) => l.d).filter((v) => v !== null);
  if (!all.length || labels.length < 2) return h('.b.pad', null, h('h3', null, title), h('.none', null, missing('Not measured yet')));
  const W = 600, T = 110, max = Math.max(...all) * 1.15 || 1, X = (i) => (i / (labels.length - 1)) * W, Y = (v) => T - (v / max) * T;
  const tip = h('.tip'), box = h('.ch', null, s('svg', { viewBox: `0 0 ${W} ${T}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${title}. Highest ${n(Math.max(...all))} ${unit}.` },
    [0, 0.5, 1].map((g) => s('line', { x1: 0, x2: W, y1: T * g, y2: T * g, stroke: 'var(--ln)', 'vector-effect': 'non-scaling-stroke' })),
    lines.map((l) => { let d = '', pen = false; l.d.forEach((v, i) => { if (v === null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`; pen = true; }); return s('path', { d, fill: 'none', stroke: `var(--${l.c})`, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }); })), tip);
  box.addEventListener('pointermove', (e) => { const r = box.getBoundingClientRect(), i = Math.max(0, Math.min(labels.length - 1, Math.round(((e.clientX - r.left) / r.width) * (labels.length - 1)))); tip.textContent = `${labels[i]}: ${lines.map((l) => `${lines.length > 1 ? `${l.n} ` : ''}${l.d[i] === null ? 'not measured' : n(l.d[i])}`).join(', ')} ${unit}`; tip.style.opacity = 1; tip.style.left = `${Math.min(r.width - tip.offsetWidth, Math.max(0, (i / (labels.length - 1)) * r.width - tip.offsetWidth / 2))}px`; });
  box.addEventListener('pointerleave', () => { tip.style.opacity = 0; });
  return h('.b.pad', null, h('h3', null, title), h('.v', null, head, note && h('small', null, note)), box, h('.x', null, h('span', null, labels[0]), h('span', null, labels.at(-1))),
    lines.length > 1 && h('.key.in', null, lines.map((l) => h('span', null, h(`i.line.${l.c}`), l.n))),
    h('table.sr-only', null, h('caption', null, title), h('tbody', null, labels.map((x, i) => h('tr', null, h('th', null, x), lines.map((l) => h('td', null, l.d[i] === null ? 'not measured' : n(l.d[i]))))))));
}
const dayLabels = (k) => Array.from({ length: k }, (_, i) => new Date(`${utcDay(Date.now() - (k - 1 - i) * D)}T12:00:00Z`).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' }));
const issue = (kind, word, title, detail, to) => h('div', null, st(kind, word), h('div', null, h('b', null, title), detail && h('p', null, detail)), to && to !== page ? h('a.bt', { href: `#${to}` }, 'Open') : h('span'));
const alertRow = (a) => issue(a.level === 'bad' ? 'bd' : 'wr', a.level === 'bad' ? 'Fix' : 'Check', a.title, a.detail, a.page);
const ofPage = (p) => S.alerts.filter((a) => a.page === p);
const alertsFor = (p) => { const list = ofPage(p); return list.length ? h('.b.iss', null, list.map(alertRow)) : null; };

function workerState(w) {
  const info = data('setup')?.workers?.[w]; if (info?.deployed === false) return missing('Not deployed');
  const mine = S.alerts.filter((a) => a.key.endsWith(`:${w}`) || w === 'rewards-agent' && a.key === 'agent:rewards');
  if (mine.some((a) => a.level === 'bad')) return st('bd', 'Failing'); if (mine.some((a) => a.page !== 'security')) return st('wr', 'Check');
  if (w === 'rewards-agent' && data('rewards')?.paused) return missing('Paused');
  const g = gap('cloudflare'); if (g) return g;
  const x = data('cloudflare').workers[w]; return !x?.requests ? missing('No activity') : x.errors ? st('wr', 'Some errors') : st('ok', 'Healthy');
}
const upRow = (name) => (data('uptime') || []).find((x) => x.service === name);
const pct = (ok, all) => (all ? `${ok === all ? 100 : Math.min(99.9, Math.floor((ok / all) * 1000) / 10)}%` : null);
const LONG = { 'tracker-site': 'Tracker website', supabase: 'Supabase', 'plaid-bridge': 'plaid-bridge', 'rewards-agent': 'rewards-agent' };

// ---- Words for steps and problems ----
const PROBLEM = { 'page-unavailable': 'The page refused the request', 'page-incomplete': 'The page had no readable text', 'page-unreachable': 'The page could not be reached', 'redirect-blocked': 'The page tried to send the agent to another site', 'too-many-redirects': 'The page redirected too often', 'model-failed': 'The AI model call failed', 'model-reply-unreadable': "The AI model's reply could not be read", 'scan-failed': 'The scan stopped early', 'supabase-pull': 'The saved data could not be read', 'supabase-push': 'The result could not be saved', 'no-bank': 'No bank is connected', stopped: 'The sync stopped early' };
const ERR = { 'key-refused': 'its key was refused', 'function-missing': 'the database function is missing', 'timed-out': 'it took too long', 'rate-limited': 'it asked us to slow down', 'not-set-up': 'not set up yet' };
const STEP = {
  started: (x) => [x.trigger === 'manual' ? 'You started the run' : 'The schedule started the run', ''],
  'page-request': (x) => ['The agent asked for the public page', x.host],
  'page-retry': (x) => ['The site had a problem, so the agent tried again', x.status ? `Status ${x.status}` : 'No answer'],
  'backup-page': (x) => [x.ok ? 'The agent switched to a backup page' : 'The agent skipped a backup page', x.ok ? x.host : `${x.host} does not allow automated visitors`],
  'page-response': (x) => [`The site answered ${x.status}`, ''],
  'page-trimmed': (x) => ['The agent kept the parts about offers', `${n(x.chars_before)} characters cut to ${n(x.chars_after)}`],
  'model-request': (x) => ['The agent asked the AI model for offers', `Instructions and ${n(x.chars)} characters of public text`],
  'model-response': (x) => [x.ok ? `The model suggested ${n(x.candidates)} ${x.candidates === 1 ? 'offer' : 'offers'}` : x.status ? `The model answered ${x.status}` : "The model's reply could not be used", x.tokens_in ? `${n(x.tokens_in)} tokens in, ${n(x.tokens_out)} out${x.neurons ? `, ${n(x.neurons)} neurons` : ''}` : ''],
  verified: (x) => [`The agent checked each one against the page: ${n(x.verified)} verified`, x.rejected ? `${n(x.rejected)} rejected, because the page did not prove them` : ''],
  saved: (x) => ['The agent saved the result', `${n(x.offers)} current offers in total`],
  'kept-previous': (x) => ['The agent kept the last verified offers', `${n(x.offers)} offers, nothing was overwritten`] };
function runRow(r) {
  const d = r.data, bank = r.service === 'plaid-bridge', bad = r.status === 'failed', key = `run:${r.id}`;
  const steps = bank ? [] : d.steps || [];
  const el = h('details.run', { open: opened.has(key) }, h('summary', null, st(bad ? 'bd' : r.status === 'partial' ? 'wr' : 'ok', bad ? 'Failed' : r.status === 'partial' ? 'Partly' : 'Worked'),
    h('span.w', null, bank ? 'Bank sync' : d.program || 'Scan', h('small', null, [when(r.at), d.trigger === 'manual' || d.trigger === 'app' ? 'started by you' : null, d.retries ? `${d.retries} ${d.retries === 1 ? 'retry' : 'retries'}` : null].filter(Boolean).join(', '))),
    h('span.ms', null, span(r.ms) || ''), h('span.sr', null, h('code', null, r.id)), h('span.c', { 'aria-hidden': 'true' }, '›')),
    steps.length > 0 && h('ol.tl', null, steps.map((x) => { const [a, b] = (STEP[x.name] || (() => [x.name, '']))(x); return h('li', null, h('time', null, span(x.t)), h(x.ok ? 'span.d' : 'span.d.e'), h('div', null, a, b && h('p', null, b))); })),
    facts([['Result', d.problem ? PROBLEM[d.problem] || d.problem : bank ? `${n(d.banks - (d.banksFailed || 0))} of ${n(d.banks)} banks` : `${n(d.verified ?? 0)} verified, ${n(d.rejected ?? 0)} rejected`], d.backup && ['Read from', `${d.host}, because: ${(PROBLEM[d.main_problem] || 'the main page failed').toLowerCase()}`],
      ...(bank ? [['Records received', n(d.received)], ['Plaid calls', `${n(d.calls)}, ${n(d.failedCalls)} failed`]] : [['Tokens', d.tokens_in === null || d.tokens_in === undefined ? missing() : `${n(d.tokens_in)} in, ${n(d.tokens_out)} out`], ['Estimated cost', typeof d.neurons === 'number' ? `$${(d.neurons * S.quotas['ai.neurons'].usdPerUnit).toFixed(5)} at the paid rate` : missing()]]),
      ['Run ID', h('code', null, r.id)], d.cid && ['Request ID', h('code', null, d.cid)], d.model && ['Model', d.model]].filter(Boolean)),
    d.offers?.length > 0 && facts(d.offers.map((o) => [o.title, `${o.benefit}, until ${o.expires_on}`])));
  el.addEventListener('toggle', () => (el.open ? opened.add(key) : opened.delete(key)));
  return el;
}

// ---- Pages ----
const V = {
  overview() {
    const off = Object.values(S.snaps).filter((x) => !x.good_at), old = Object.values(S.snaps).filter((x) => stale(x.id));
    const rows = S.alerts.map(alertRow);
    if (old.length) rows.push(issue('wr', 'Out of date', old.map((x) => x.label).join(', '), `Last good check ${ago(Math.min(...old.map((x) => x.good_at)))}.`));
    if (off.length) rows.push(issue('nm', 'Not measured', off.map((x) => x.label).join(', '), off.every((x) => x.error === 'not-set-up') ? 'Not set up yet.' : 'No successful check yet.'));
    if (!rows.length) rows.push(issue('ok', 'All clear', 'Every service answered its last check', `Checked ${ago(stamp)}.`));
    const cf = data('cloudflare'), start = new Date().setHours(0, 0, 0, 0), now = Date.now(), lanes = [];
    for (const [w, reg] of Object.entries(S.registry)) {
      if (w === 'control-center') continue;
      const crons = cronsOf(w), jobs = (cf?.jobs || []).filter((j) => j.w === w), dueToday = (crons || []).flatMap((c) => times(c, start, start + D)), marks = [];
      const left = (t) => ({ left: `${((t - start) / D) * 100}%` });
      const covered = cf ? Math.max(cf.firstHour, Date.parse(data('setup')?.workers?.[w]?.published || 0) || 0) : Infinity;
      for (const t of dueToday) {
        const j = jobs.find((x) => Math.abs(x.at - t) < 10 * MIN);
        if (j) marks.push(h(`i.${j.ok ? 'k-ok' : 'k-bad'}`, { css: left(t), title: `${clock(t)} ${j.ok ? 'worked' : 'failed'}` }));
        else if (t > now) marks.push(h('i.k-next', { css: left(t), title: `${clock(t)} still to come` }));
        else if (t > covered) marks.push(h('i.k-none', { css: left(t), title: `${clock(t)} no record yet` }));
      }
      const next = crons ? times(crons[0] || '', now, now + 2 * D)[0] : null, done = jobs.filter((j) => j.at >= start);
      lanes.push(h('.lane', null, h('div', null, reg.label, h('small', null, w)), h('.track', { role: 'img', 'aria-label': `${reg.label}: ${done.filter((j) => j.ok).length} worked and ${done.filter((j) => !j.ok).length} failed today` }, marks, h('i.k-now', { css: left(now) })), h('.nx', null, h('small', null, 'Next run'), w === 'rewards-agent' && data('rewards')?.paused ? 'Paused' : next ? when(next) : missing())));
    }
    const hours = cf ? Object.values(cf.workers).reduce((a, w) => a.map((v, i) => v + w.hours[i]), Array(24).fill(0)) : [], errors = cf ? Object.values(cf.workers).reduce((a, w) => a + w.errors, 0) : 0;
    const near = quotaRows().filter((q) => q.value !== null).sort((a, b) => b.value / b.limit - a.value / a.limit).slice(0, 3);
    return [h('.b.iss', null, rows), h2("Today's scheduled runs", 'Your local time. The blue line is now.'),
      h('.b', null, lanes, h('.axis', null, h('i'), h('div', null, [0, 6, 12, 18, 24].map((x) => h('span', null, x === 24 ? '' : clock(start + x * H).replace(':00', ''))))), h('.key', null, [['k-ok', 'Worked'], ['k-bad', 'Failed'], ['k-next', 'Still to come'], ['k-none', 'No record yet']].map(([c, t]) => h('span', null, h(`i.${c}`), t)))),
      h('.g2.gap', null, chart('Requests, last 24 hours', n(hours.reduce((a, b) => a + b, 0)), `${n(errors)} errors`, 'requests', [{ n: 'Requests', c: 's1', d: hours }], hours.map((_, i) => clock(cf.firstHour + i * H))),
        h('.b.pad', null, h('h3', null, 'Closest to a free limit'), near.length ? h('.stack', null, near.map((q) => meter(`${q.label}, ${n(q.value)} of ${n(q.limit)}${['crons'].includes(q.key) ? '' : ` ${q.unit}`}`, q.value, q.limit))) : h('.none', null, missing('Not measured yet'))))];
  },
  workers() {
    const cf = data('cloudflare'), set = data('setup')?.workers || {}, names = [...new Set([...Object.keys(S.registry), ...Object.keys(set), ...Object.keys(cf?.workers || {})])];
    const cpu = ['plaid-bridge', 'rewards-agent'].map((w, i) => ({ n: w, c: `s${i + 1}`, d: series(w, 'cpu', 14).map((x) => x.v) })).filter((l) => l.d.some((v) => v !== null));
    const top = Math.max(0, ...cpu.flatMap((l) => l.d.slice(-1)).filter((v) => v !== null));
    const lists = (k) => { const have = Object.entries(set).filter(([, x]) => x[k]); return have.length ? have.filter(([, x]) => x[k].length).map(([w, x]) => `${w}: ${x[k].join(', ')}`).join('; ') || 'None' : missing(); };
    const stopped = cf ? Object.values(cf.workers).reduce((a, w) => a + w.stopped, 0) : null;
    const services = [...new Set([...(data('uptime') || []).map((x) => x.service)])];
    return [alertsFor('workers'), h2('Last 24 hours', cf && stale('cloudflare') ? `Out of date, from ${when(snap('cloudflare').good_at)}` : null),
      table([['Worker'], ['Status'], ['Requests', 'r'], ['Errors', 'r m0'], ['CPU, typical / slowest', 'r m0'], ['Time taken', 'r m0'], ['Version', 'm0']], names.map((w) => { const x = cf?.workers[w]; return [sub(w, S.registry[w]?.label || 'Not in the list yet'), workerState(w), cf ? n(x?.requests || 0) : missing(), cf ? sub(n(x?.errors || 0), x?.errors ? `${pct(x.errors, x.requests)} of requests` : null) : missing(), x?.cpuTypical !== undefined ? `${n(x.cpuTypical)} / ${n(x.cpuSlowest)} ms` : missing(), x?.wallTypical !== undefined ? span(x.wallTypical) : missing(), set[w]?.version ? sub(set[w].version, dayOf(Date.parse(set[w].published))) : missing()]; })),
      h('.g2.gap', null, chart('CPU time, slowest run per day', top ? `${n(top)} ms` : 'No runs yet today', `free plan guide is ${S.cpuGuide} ms`, 'ms', cpu, dayLabels(14)), h('.b', null, facts([['Missing settings', lists('missing')], ['Stopped by a Cloudflare limit', stopped === null ? missing() : `${n(stopped)} runs in 24 hours`], ['Rate-limited requests', missing()], ['Schedules in use', data('setup') ? `${n(Object.values(set).reduce((a, x) => a + (x.crons?.length || 0), 0))} of ${S.quotas.crons.limit}` : missing()]], true))),
      h2('Is it answering?', 'Checked every 15 minutes'),
      table([['Service'], ['Now'], ['Answer time', 'r m0'], ['24 hours', 'r'], ['7 days', 'r m0'], ['Last good answer', 'm0']], services.map((x) => { const u = upRow(x), now = u.last_ok && stamp - u.last_ok < 25 * MIN; return [LONG[x] || x, now ? st('ok', 'Answering') : st('bd', 'No answer'), or(span(u.ms)), or(pct(u.ok1, u.n1)), u.n7 < 96 ? missing('Collecting') : pct(u.ok7, u.n7), or(when(u.last_ok), 'Never')]; }), 'No checks yet.')];
  },
  agents() {
    const a = data('rewards'), g = gap('rewards'), runs = RUNS.filter((r) => r.service === 'rewards-agent');
    if (!a) return [alertsFor('agents'), h('.b.empty', null, g, h('p', null, 'The Rewards Agent has not answered yet.'))];
    const fails = S.alerts.some((x) => x.key === 'agent:rewards'), last = runs[0], neurons = total('ai', 'neurons'), rate = S.quotas['ai.neurons'];
    const status = g || (a.paused ? missing('Paused') : fails ? st('bd', 'Failing') : !last ? missing('No runs yet') : last.status === 'ok' ? st('ok', 'Working') : st('wr', 'Last scan failed'));
    const ok = a.sources.filter((x) => x.status === 'ok').length, tried = a.sources.filter((x) => x.last_attempt).length;
    return [alertsFor('agents'), h('.b', { class: ofPage('agents').length ? 'b gap' : 'b' }, h('.pad', null, h('h3', null, a.name), h('.quiet', null, a.purpose)),
      facts([['Status', status], ['Hosted by', a.host], ['Model', a.model.split('/').pop()], ['Last run', last ? sub(when(last.at), last.data.program) : missing('None yet')], ['Next run', a.next_run ? sub(when(a.next_run), a.next_source) : missing(a.paused ? 'Paused' : undefined)], ['Verified offers', `${n(a.offers)} current`], ['Pages checked', `${tried} of ${a.sources.length}, ${ok} readable`],
        ['Tokens today', total('ai', 'tokens_in') === null ? missing() : `${n(total('ai', 'tokens_in'))} in, ${n(total('ai', 'tokens_out'))} out`], ['Estimated cost today', neurons === null ? missing() : sub(neurons <= rate.limit ? '$0.00' : `$${((neurons - rate.limit) * rate.usdPerUnit).toFixed(2)}`, neurons <= rate.limit ? 'inside the free allowance' : 'above the free allowance')], ['Actual bill', missing()]]),
      h('.act', null, h('button.bt.p', { type: 'button', on: { click: () => askRun(a) } }, 'Run scan'), h('button.bt', { type: 'button', on: { click: () => askPause(a.paused) } }, a.paused ? 'Resume agent' : 'Pause agent'))),
      h2('Runs', 'Open one to see each step'), runList(runs, 'No runs recorded yet. The agent checks one page an hour.'),
      fold('sources', `Public pages it checks (${a.sources.length})`, h('table', null, h('thead', null, h('tr', null, ['Page', 'Last result', 'Verified'].map((t, i) => h('th', { class: i === 2 ? 'r' : '', scope: 'col' }, t)))), h('tbody', null, a.sources.map((x) => h('tr', null, h('td', null, sub(x.program, x.backup || x.host)), h('td', null, x.status === 'ok' ? st('ok', x.backup ? 'Backup page' : 'Readable') : x.status === 'unavailable' ? st('wr', 'Not available') : missing('Not checked'), x.last_attempt && h('small', null, when(x.last_attempt))), h('td.r', null, x.verified ?? ''))))),
      ), h2('Instructions sent to the model', 'Cleaned copy. Its private reasoning is never collected.'), h('.b.sys-wrap', null, h('.sys', null, a.instructions))];
  },
  banks() {
    const b = data('banks'), g = gap('banks'), runs = RUNS.filter((r) => r.service === 'plaid-bridge'), month = b?.months?.[utcDay(Date.now()).slice(0, 7)];
    if (!b) return [alertsFor('banks'), h('.b.empty', null, g, h('p', null, 'Bank connections have not answered yet.'))];
    const STATE = { ok: () => st('ok', 'Healthy'), 'sign-in': () => st('bd', 'Sign in again'), error: () => st('wr', 'Error'), 'sync-failed': () => st('wr', 'Sync failed'), 'not-measured': () => missing('Waiting for a sync') }, TX = { ok: 'Moving forward', pending: st('wr', 'Getting ready'), 'needs-consent': st('wr', 'Not shared'), error: st('bd', 'Stopped') };
    const rec = series('plaid', 'received', 14).map((x) => x.v), first = rec.findIndex((v) => v !== null), last = runs[0], week = runs.filter((r) => Date.now() - r.at < 7 * D);
    return [alertsFor('banks'), h2('Connections', g ? g : null),
      table([['Bank'], ['Connection'], ['Balances', 'm0'], ['Transactions', 'm0'], ['Last good sync'], ['Records, last sync', 'r m0']], b.banks.map((x) => [x.institution, [STATE[x.state]?.() || missing(), x.code && h('small', null, x.state === 'sign-in' ? 'Bank sign-in expired' : x.code.toLowerCase().replaceAll('_', ' '))], x.balances === 'ok' ? 'Updating' : x.balances === 'stopped' ? st('wr', 'Stopped') : missing(), TX[x.transactions]?.cloneNode?.(true) || TX[x.transactions] || missing(), or(when(x.lastGoodSync)), or(n(x.received))]), 'No bank is connected.'),
      h('.g2.gap', null, chart('Records received per day', n(rec.at(-1)) ?? '0', 'today, counts only', 'records', [{ n: 'Records', c: 's1', d: first < 0 ? [] : rec.slice(first) }], first < 0 ? [] : dayLabels(14).slice(first)), h('.b', null, facts([['Last sync took', last ? span(last.ms) : missing()], ['Failed syncs, 7 days', runs.length ? n(week.filter((r) => r.status !== 'ok').length) : missing()], ['Bank notices (webhooks)', b.webhooks === 'not-used' ? missing('Not used') : missing()], ['Live balance calls', month ? `${n(month.live)} this month` : missing()]], true))),
      h2('Syncs', 'Times and counts only'), runList(runs, 'No syncs recorded yet. The next one runs once a day, or when you sync in the tracker.'), h('p.small', null, 'Balances, account numbers and transactions never reach this dashboard.')];
  },
  database() {
    const d = data('supabase'), g = gap('supabase'), u = upRow('supabase');
    if (!d) return [alertsFor('database'), h('.b.empty', null, g, h('p', null, 'Supabase is not connected to the Control Center yet.'))];
    const q = S.quotas['supabase.mb'];
    return [alertsFor('database'), h2('Now'), h('.b', null, facts([['Supabase', g || (snap('supabase').error ? st('bd', 'No answer') : st('ok', 'Available'))], ['Answer time', or(u && span(u.ms))], ['Last tracker save', or(when(d.tracker_saved_at))], ['Storage', meter(`${n(d.mb)} of ${n(q.limit)} MB`, d.mb, q.limit)], ['Tracker saves', d.writes === null ? missing() : sub(n(d.writes), d.stats_since ? `since ${dayOf(Date.parse(d.stats_since))}` : 'since counting began')], ['Undone changes', d.commits ? sub(n(d.rollbacks), `of ${n(d.commits + d.rollbacks)} transactions`) : missing()], ['Open connections', or(n(d.connections))], ['Failed API requests', missing()]])),
      h2('Access rules', 'Read only. Nothing here can change them.'), table([['Table'], ['Protection'], ['Rules', 'm0'], ['Public key can try', 'm0']], d.tables.map((t) => [sub(t.name, t.schema === 'public' ? null : t.schema), !t.rls && t.exposed || t.policies.some((p) => p.open) && t.exposed ? st('bd', 'Open') : t.rls || !t.exposed ? st('ok', 'Protected') : missing(), t.policies.length ? t.policies.map((p) => p.name).join(', ') : t.rls ? 'None, so nobody gets in' : 'None', t.exposed ? 'Yes, the rules decide' : 'No'])),
      d.functions.length > 0 && h('p.small', null, `Functions anyone with the public key can call with extra rights: ${d.functions.join(', ')}.`),
      h2('Slowest tracker queries', 'Shapes only, never values'), table([['Query'], ['Calls', 'r m0'], ['Average', 'r']], d.queries.map((x) => [h('code', null, x.shape), n(x.calls), span(x.avg_ms)]), 'Query speed is not available.')];
  },
  usage() {
    const month = period === 'month', val = (k) => { const [a, b] = k.split('.'); return total(a, b, month); };
    const cost = (() => { if (!HIST.length) return null; const r = S.quotas['ai.neurons'], rows = HIST.filter((x) => x.service === 'ai' && x.metric === 'neurons' && (month ? x.day.startsWith(utcDay(Date.now()).slice(0, 7)) : x.day === utcDay(Date.now()))); return rows.length ? rows.reduce((a, x) => a + Math.max(0, x.value - r.limit) * r.usdPerUnit, 0) : null; })();
    const err = { 'workers.requests': val('workers.errors'), 'ai.neurons': val('ai.errors') };
    const rows = quotaRows().map((q) => { const v = q.per === 'day' ? val(q.key) : q.value; return [q.label, v === null ? missing() : month && q.per === 'day' ? `${n(v)} ${q.unit}` : meter(`${n(v)} of ${n(q.limit)} ${q.unit}`, v, q.limit), q.key in err ? or(n(err[q.key])) : '', v === null ? missing() : q.key === 'ai.neurons' ? sub(`$${(cost || 0).toFixed(2)}`, 'estimated') : sub('$0.00', 'free allowance')]; });
    const calls = val('plaid.calls');
    rows.push(['Plaid', calls === null ? missing() : sub(`${n(calls)} calls`, 'counted by plaid-bridge'), or(n(val('plaid.failedCalls'))), missing()]);
    const L = S.limits, neurons = series('ai', 'neurons', 14).map((x) => x.v), req = series('workers', 'requests', 14).map((x) => x.v);
    return [alertsFor('usage'), h('.f', { class: ofPage('usage').length ? 'f gap' : 'f' }, [['today', 'Today'], ['month', 'This month']].map(([k, t]) => h('button.bt', { type: 'button', class: period === k ? 'bt on' : 'bt', 'aria-pressed': period === k ? 'true' : 'false', on: { click: () => { period = k; draw(); } } }, t))),
      table([['Service'], ['Used'], ['Errors', 'r m0'], ['Spend', 'r']], rows), h('p.small', null, 'Days start at 00:00 UTC, when the free allowances reset. Cloudflare estimates some counts from samples. No bill is read, so spend is always an estimate.'),
      h('.g2', null, chart('Workers AI, 14 days', n(neurons.at(-1)), 'neurons today', 'neurons', [{ n: 'Neurons', c: 's1', d: neurons }], dayLabels(14)), chart('Workers requests, 14 days', n(req.at(-1)), 'today', 'requests', [{ n: 'Requests', c: 's1', d: req }], dayLabels(14))),
      h2('Alerts'), h('.b', null, facts([['Any free limit passes', `${n(L.quotaPct)}%`], ['Use above a usual day', `${n(L.spikeTimes)} times`], ['Estimated daily spend above', `$${L.spendUsd.toFixed(2)}`]]), h('.act', null, h('button.bt', { type: 'button', on: { click: askLimits } }, 'Edit limits')))];
  },
  security() {
    const keep = S.keep, WHAT = { run: 'Asked for a Rewards scan', pause: 'Paused the Rewards Agent', resume: 'Resumed the Rewards Agent', limits: 'Changed the alert limits' }, RES = { asked: () => missing('Asked'), worked: () => st('ok', 'Worked'), done: () => st('ok', 'Done'), saved: () => st('ok', 'Saved'), wait: () => st('wr', 'Had to wait'), failed: () => st('bd', 'Failed') };
    const WHY = { 'no-pass': 'No sign-in', 'bad-pass': 'Sign-in not valid', 'wrong-app': 'Sign-in for another app', expired: 'Sign-in expired', 'wrong-person': 'Someone else signed in', 'not-set-up': 'Sign-in not set up', 'other-site': 'Came from another website', 'bad-token': 'Old or reused action' };
    const list = S.alerts.filter((a) => a.page === 'security' || a.key.startsWith('table:'));
    const final = (SEC?.audit || []).filter((a, i, all) => a.result !== 'asked' || !all.some((b) => b.cid === a.cid && b.result !== 'asked'));
    return [h('.b.iss', null, list.length ? list.map(alertRow) : issue('ok', 'All clear', 'No security problems found in what is measured', 'Settings, access rules and refused requests.')),
      h2('Your changes', `Kept ${keep.audit / D} days`), table([['When'], ['What'], ['Result'], ['Request ID', 'm0']], final.map((a) => [when(a.at), sub(WHAT[a.action] || a.action, a.action === 'run' ? a.detail?.replace('source auto', 'next unchecked page').replace('source ', '') : null), RES[a.result]?.() || a.result, h('code', null, a.cid)]), 'No changes yet.'),
      h2('Refused requests', 'Last 7 days. No addresses are kept.'), table([['Hour'], ['Why'], ['Count', 'r']], (SEC?.refusals || []).map((r) => [when(r.hour * H), WHY[r.reason] || r.reason, n(r.n)]), 'None.'),
      h('p.small', null, `Sign-ins that Cloudflare Access blocks before they get here are in Cloudflare's own Access log. Kept: logs ${keep.logs / D} days, changes ${keep.audit / D} days, daily totals ${Math.round(keep.dailyDays / 30.4)} months.`)];
  },
  deploys() {
    const set = data('setup')?.workers;
    if (!set) return [h('.b.empty', null, gap('setup') || missing())];
    const names = Object.keys(set).filter((w) => set[w].deployed), all = names.flatMap((w) => (set[w].history || []).map((x) => ({ w, ...x }))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 25);
    const fresh = (x) => (!x.changed ? missing() : Date.parse(x.published) >= Date.parse(x.changed) ? st('ok', 'Yes, by date') : st('wr', 'Newer on GitHub'));
    return [table([['Worker'], ['Version', 'm0'], ['Published'], ['Up to date'], ['GitHub last changed', 'm0']], names.map((w) => [w, or(set[w].version), when(set[w].published), fresh(set[w]), or(when(set[w].changed))])),
      h('p.small', null, '"Up to date" compares when the Worker was published with when its file last changed on GitHub. It does not compare the code.'),
      h2('History'), table([['When'], ['Worker'], ['What'], ['Version', 'm0']], all.map((x) => [when(x.at), x.w, x.by === 'secret' ? 'Setting changed' : x.by === 'rollback' ? 'Rolled back' : 'New version', or(x.version)]))];
  },
  logs() {
    const L = { info: ['ok', 'Info'], warn: ['wr', 'Warning'], error: ['bd', 'Error'] };
    return [h('.f', null, [['all', 'All'], ['errors', 'Problems'], ['security', 'Security']].map(([k, t]) => h('button.bt', { type: 'button', class: logShow === k ? 'bt on' : 'bt', 'aria-pressed': logShow === k ? 'true' : 'false', on: { click: async () => { logShow = k; await safely(pageData); draw(); } } }, t))),
      LOGS.length ? h('.b.log', null, LOGS.map((l) => h('div', { title: when(l.at) }, h('span', null, sameDay(l.at, Date.now()) ? clock(l.at) : dayOf(l.at)), h(`span.${(L[l.level] || L.info)[0]}`, null, (L[l.level] || L.info)[1]), h('span', null, l.service), h('span.msg', null, l.message), h('span.id', null, l.cid || '')))) : h('.b.empty', null, 'Nothing logged here yet.'),
      logMore && h('button.bt.full.gap', { type: 'button', on: { click: async () => { await safely(async () => { const more = (await api(`/api/logs?show=${logShow}&before=${LOGS.at(-1).id}`)).logs; LOGS.push(...more); logMore = more.length === 100; }); draw(true); } } }, 'Show older'), h('p.small', null, `Kept ${S.keep.logs / D} days. Private details are removed before anything is saved.`)];
  },
  more() { return [h('.b.more', null, PAGES.slice(4).map(([k, t]) => h('a', { href: `#${k}` }, t, h('span.up', null, ofPage(k).length || '')))), h('button.bt.full', { type: 'button', on: { click: flip } }, 'Switch light or dark')]; }
};
function quotaRows() {
  const set = data('setup')?.workers;
  return Object.entries(S.quotas).map(([key, q]) => { const [a, b] = key.split('.'); return { key, ...q, value: key === 'crons' ? (set ? Object.values(set).reduce((x, w) => x + (w.crons?.length || 0), 0) : null) : key === 'supabase.mb' ? data('supabase')?.mb ?? null : total(a, b) }; });
}
function runList(runs, none) {
  if (!runs.length) return h('.b.empty', null, none);
  return h('.b', null, runs.slice(0, runLimit).map(runRow), runs.length > runLimit && h('.more-row', null, h('button.bt', { type: 'button', on: { click: () => { runLimit += 25; draw(true); } } }, 'Show more')));
}
function fold(id, title, body) { const el = h('details.b.fold', { open: opened.has(id) }, h('summary', null, title, h('span.c', { 'aria-hidden': 'true' }, '›')), body); el.addEventListener('toggle', () => (el.open ? opened.add(id) : opened.delete(id))); return el; }

// ---- Confirm windows ----
const box = document.getElementById('ask'), sayBox = document.getElementById('say'); let sayTimer;
function say(text) { sayBox.textContent = text; sayBox.classList.add('on'); clearTimeout(sayTimer); sayTimer = setTimeout(() => sayBox.classList.remove('on'), 5000); }
function ask(title, text, button, go, extra) {
  const err = h('p.err', { role: 'alert', hidden: true }), yes = h('button.bt.p', { type: 'button' }, button), no = h('button.bt', { type: 'button', on: { click: () => box.close() } }, 'Cancel');
  yes.addEventListener('click', async () => {
    yes.disabled = no.disabled = true; yes.textContent = 'Working…'; err.hidden = true;
    try { const message = await go(); box.close(); say(message); await load(true); } catch (e) { if (e instanceof SignedOut) { box.close(); problem = 'signed-out'; draw(); return; } err.textContent = e.message; err.hidden = false; yes.disabled = no.disabled = false; yes.textContent = button; }
  });
  box.replaceChildren(h('h2', { id: 'ask-title' }, title), h('p', null, text), extra || '', err, h('.btns', null, no, yes)); box.showModal();
}
function askRun(a) {
  const pick = h('select', null, h('option', { value: 'auto' }, 'Next unchecked page'), a.sources.map((x) => h('option', { value: x.id }, x.program)));
  ask('Run one scan now?', "It checks one program's public page, or a backup page if that one is blocked, and uses some of today's free AI allowance. It is written to the audit log.", 'Run scan', async () => { const r = await act('run', { source: pick.value }); return r.ok ? `${r.program}: ${r.verified} verified ${r.verified === 1 ? 'offer' : 'offers'}` : `${r.program}: ${(PROBLEM[r.problem] || 'the scan failed').replace(/^The/, 'the')}. Saved offers were kept.`; }, h('label', null, 'Page to check', pick));
}
const askPause = (paused) => (paused ? ask('Resume the Rewards Agent?', 'It goes back to checking one page an hour.', 'Resume agent', async () => { await act('resume'); return 'Rewards Agent resumed'; }) : ask('Pause the Rewards Agent?', 'Hourly scans stop until you resume them. Saved offers stay.', 'Pause agent', async () => { await act('pause'); return 'Rewards Agent paused'; }));
function askLimits() {
  const f = {}, field = (k, label) => { const [lo, hi] = S.ranges[k]; f[k] = h('input', { type: 'number', inputmode: 'decimal', min: lo, max: hi, step: 'any', value: S.limits[k] }); return h('label', null, `${label} (${lo} to ${hi})`, f[k]); };
  ask('Change alert limits?', 'Alerts are checked again right away. The change is written to the audit log.', 'Save limits', async () => {
    const limits = {}; for (const [k, i] of Object.entries(f)) { limits[k] = i.value === '' ? NaN : Number(i.value); const [lo, hi] = S.ranges[k]; if (!(limits[k] >= lo && limits[k] <= hi)) throw Error(`Use a number from ${lo} to ${hi}.`); }
    await act('limits', { limits }); return 'Alert limits saved';
  }, h('div', null, field('quotaPct', 'Percent of a free limit'), field('spikeTimes', 'Times a usual day'), field('spendUsd', 'Dollars a day')));
}
async function safely(f) { try { await f(); } catch (e) { if (e instanceof SignedOut) problem = 'signed-out'; else say(e.message); } }

// ---- Frame ----
const PAGES = [['overview', 'Overview'], ['workers', 'Workers'], ['agents', 'AI agents'], ['banks', 'Bank connections'], ['database', 'Database'], ['usage', 'API usage'], ['security', 'Security'], ['deploys', 'Deployments'], ['logs', 'System logs']];
const ICON = { overview: ['M3 12h4l3-8 4 16 3-8h4'], workers: ['M6 4h12a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M6 14h12a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2z'], agents: ['M8 8h8a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3z', 'M12 4v4M9.5 13v1.5M14.5 13v1.500'], banks: ['M4 9l8-5 8 5zM6 9v8M12 9v8M18 9v8M4 20h16'], more: ['M5 12h.01M12 12h.01M19 12h.01'] };
function flip() { root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'; store.set(root.dataset.theme); draw(true); }
const updated = () => (!stamp ? 'No checks yet' : `Updated ${clock(stamp)}, ${ago(stamp)}`);
function tick() { const u = document.querySelector('.upd'); if (u && S && !problem) { u.textContent = updated(); u.className = Date.now() - stamp > 40 * MIN ? 'upd up' : 'upd'; } }
function draw(stay) {
  const main = document.getElementById('main'), title = (PAGES.find((p) => p[0] === page) || [0, 'More'])[1], y = scrollY;
  document.title = `${title}, Control Center`;
  const badge = (k) => (S && ofPage(k).length) || '';
  document.querySelector('nav').replaceChildren(h('.brand', null, 'Control Center'), ...PAGES.map(([k, t]) => h('a', { href: `#${k}`, 'aria-current': k === page ? 'page' : null }, t, h('i', badge(k) ? { 'aria-label': `${badge(k)} to check` } : null, badge(k)))), h('.ft', null, S && problem !== 'signed-out' ? `Signed in until ${clock(S.until)}` : 'Signed out'));
  document.querySelector('.tabs').replaceChildren(...[['overview', 'Overview'], ['workers', 'Workers'], ['agents', 'Agents'], ['banks', 'Banks'], ['more', 'More']].map(([k, t]) => h('a', { href: `#${k}`, 'aria-current': k === page || (k === 'more' && PAGES.findIndex((p) => p[0] === page) > 3) ? 'page' : null }, s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, ICON[k].map((d) => s('path', k === 'more' ? { d, 'stroke-width': 3 } : { d }))), t)));
  const refresh = h('button.bt', { type: 'button', on: { click: async () => { if (busy) return; busy = true; draw(true); await safely(async () => { const r = await act('refresh'); if (r.skipped) say('Checked less than 2 minutes ago'); }); busy = false; await load(true); if (problem) draw(true); } } }, busy ? 'Checking…' : 'Refresh'); refresh.disabled = busy;
  const head = h('header', null, h('h1', null, title), h('span.upd', null, S ? updated() : ''), h('span.sp'), h('button.bt.theme', { type: 'button', on: { click: flip } }, `${root.dataset.theme === 'dark' ? 'Light' : 'Dark'} mode`), S && refresh);
  let body;
  if (problem === 'signed-out') body = [h('.b.iss', null, h('div', null, st('wr', 'Signed out'), h('div', null, h('b', null, 'Your sign-in ended'), h('p', null, 'Sign in again to keep watching.')), h('button.bt', { type: 'button', on: { click: () => location.reload() } }, 'Sign in')))];
  else if (!S) body = [problem ? h('.b.iss', null, h('div', null, st('bd', 'No answer'), h('div', null, h('b', null, 'The Control Center did not answer'), h('p', null, 'It tries again every minute.')), h('span'))) : h('.b', { 'aria-busy': 'true', 'aria-label': 'Loading' }, h('.skip'), h('.skip'), h('.skip'))];
  else { body = V[page](); if (problem) body.unshift(h('.b.iss', null, issue('wr', 'Out of date', 'Not connected right now', `Showing what was loaded ${ago(loaded)}.`)), h('.gap')); }
  main.replaceChildren(put(h(stay ? 'div' : '.page'), [head, body])); tick(); scrollTo(0, stay ? y : 0);
}
async function go() { const k = location.hash.slice(1); page = V[k] ? k : 'overview'; runLimit = 15; if (S && !problem) await safely(pageData); draw(); document.getElementById('main').focus({ preventScroll: true }); }
box.addEventListener('click', (e) => { if (e.target === box) box.close(); });
addEventListener('hashchange', go);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - loaded > MIN) load(); });
setInterval(() => { if (!document.hidden && !box.open && !busy && problem !== 'signed-out') load(); }, MIN);
page = V[location.hash.slice(1)] ? location.hash.slice(1) : 'overview'; draw(); load();
})();
