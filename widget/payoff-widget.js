// Payoff widget for iPhone, runs in the free Scriptable app.
// Reads four numbers from your own cc-widget Worker. The address and password are kept in the
// iPhone's Keychain, never in this file, so don't paste them in here.
//
// Tap the script in Scriptable to set it up. Then add a Scriptable widget to the Home Screen,
// hold it, tap Edit Widget, and pick this script.

const KEY = 'payoff-widget-key', ADDRESS = 'payoff-widget-address', LAST = 'payoff-widget-last';
const APP = 'https://leonrich-crypto.github.io/CC-Personal-Trackerv3/';
const REFRESH_MINUTES = 30;   // the soonest; iPhone picks the real time

const color = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const C = {
  bg: color('#ffffff', '#171e27'), ink: color('#152231', '#f3f6fa'), soft: color('#47576b', '#b5bfcd'),
  accent: color('#12659a', '#85d0fa'), good: color('#1e7b4f', '#6fd8a8'), warn: color('#8a5a00', '#f0c060')
};
const saved = k => (Keychain.contains(k) ? Keychain.get(k) : '');
const money = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- Data ----
async function getSummary() {
  const address = saved(ADDRESS), key = saved(KEY);
  if (!address || !key) return { error: 'Open Scriptable and tap this script to set it up' };
  let error = 'No connection';
  try {
    const req = new Request(address + '/summary');
    req.headers = { 'X-Widget-Key': key };
    req.timeoutInterval = 15;
    const data = await req.loadJSON();
    if (req.response.statusCode === 200 && Array.isArray(data.cards)) {
      Keychain.set(LAST, JSON.stringify(data));
      return { data };
    }
    error = data.error || 'The Worker did not answer';
    // A refused password must not keep showing old balances
    if (req.response.statusCode === 401) { if (Keychain.contains(LAST)) Keychain.remove(LAST); return { error }; }
  } catch (e) {}
  const last = saved(LAST);
  return last ? { data: JSON.parse(last), error } : { error };
}

// ---- Look ----
function text(box, value, font, tint, right) {
  const t = box.addText(String(value));
  t.font = font; t.textColor = tint; t.lineLimit = 1; t.minimumScaleFactor = 0.6;
  if (right) t.rightAlignText();
  return t;
}
function line(box, label, value, tint) {
  const row = box.addStack();
  row.centerAlignContent();
  text(row, label, Font.systemFont(13), C.soft);
  row.addSpacer(6); row.addSpacer();
  text(row, value, Font.semiboldSystemFont(13), tint || C.ink, true);
}
function totals(box, d, offline, gap) {
  text(box, 'Still not covered', Font.systemFont(13), C.soft);
  box.addSpacer(2);
  text(box, money(d.left), Font.boldSystemFont(26), d.left > 0 ? C.accent : C.good);
  box.addSpacer(gap);
  line(box, 'Owed', money(d.owed));
  box.addSpacer(4);
  line(box, 'Reserved', money(d.reserved));
  box.addSpacer(6);
  const at = Date.parse(d.savedAt || '');
  const when = box.addStack();
  if (offline) { text(when, 'Offline, from', Font.systemFont(11), C.warn); when.addSpacer(3); }
  if (at) {
    const old = Date.now() - at > 2 * 86400000;
    if (!offline) { text(when, 'Saved', Font.systemFont(11), old ? C.warn : C.soft); when.addSpacer(3); }
    const f = new DateFormatter();
    f.dateFormat = Date.now() - at < 20 * 3600000 ? 'h:mm a' : 'MMM d';
    text(when, f.string(new Date(at)), Font.systemFont(11), old || offline ? C.warn : C.soft);
  }
}
function cardList(box, d, max) {
  const fits = d.cards.length <= max, show = d.cards.slice(0, fits ? max : max - 1), rest = d.cards.slice(show.length);
  if (!show.length) { text(box, 'No card balances', Font.systemFont(13), C.good); return; }
  show.forEach((c, i) => { if (i) box.addSpacer(6); line(box, c.name, money(c.balance)); });
  if (rest.length) { box.addSpacer(6); line(box, `${rest.length} more`, money(rest.reduce((s, c) => s + c.balance, 0))); }
}
function build(result, size) {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(14, 14, 14, 14);
  w.url = APP;
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60000);
  const d = result.data;
  if (/^accessory/.test(size)) { const t = w.addText('Use a Home Screen widget'); t.font = Font.systemFont(12); return w; }   // balances stay off the Lock Screen
  if (!d) {
    text(w, 'Payoff', Font.semiboldSystemFont(15), C.ink);
    w.addSpacer(6);
    const t = w.addText(result.error); t.font = Font.systemFont(13); t.textColor = C.soft;
    return w;
  }
  const offline = !!result.error;
  if (size === 'small') totals(w, d, offline);
  else if (size === 'medium') {
    w.addSpacer();
    const row = w.addStack();
    const left = row.addStack(); left.layoutVertically(); left.size = new Size(138, 0); totals(left, d, offline, 10);
    row.addSpacer(18);
    const right = row.addStack(); right.layoutVertically(); cardList(right, d, 5);
    w.addSpacer();
  } else {
    const top = w.addStack(); top.layoutVertically(); top.size = new Size(0, 128); totals(top, d, offline);
    w.addSpacer(16);
    cardList(w, d, 7);
    w.addSpacer();
  }
  return w;
}

// ---- Set up, only when you tap the script ----
async function say(title, message) { const a = new Alert(); a.title = title; a.message = message; a.addAction('OK'); await a.presentAlert(); }
async function setPassword() {
  if (saved(KEY)) {
    const a = new Alert(); a.title = 'Make a new password?'; a.message = 'The widget stops working until you save the new one in Cloudflare.';
    a.addDestructiveAction('Make a new one'); a.addCancelAction('Cancel');
    if (await a.presentAlert() !== 0) return;
  }
  Keychain.set(KEY, (UUID.string() + UUID.string()).replace(/-/g, '').toLowerCase());
  await copyPassword();
}
async function copyPassword() {
  if (!saved(KEY)) return say('No password yet', 'Tap "Make password" first.');
  Pasteboard.copy(saved(KEY));
  await say('Password copied', 'In Cloudflare, paste it into the secret WIDGET_KEY on the cc-widget Worker. Don’t send it to anyone or paste it in a chat.');
}
async function setAddress() {
  const a = new Alert(); a.title = 'Worker address'; a.message = 'From the cc-widget page in Cloudflare. It ends in workers.dev.';
  a.addTextField('https://cc-widget...workers.dev', saved(ADDRESS)); a.addAction('Save'); a.addCancelAction('Cancel');
  if (await a.presentAlert() !== 0) return;
  let v = a.textFieldValue(0).trim().replace(/^http:\/\//i, '').replace(/^https:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  // The password only ever goes to a Cloudflare Worker, over https
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/.test(v)) return say('That address doesn’t look right', 'It should end in workers.dev.');
  Keychain.set(ADDRESS, 'https://' + v);
}
async function menu() {
  for (;;) {
    const a = new Alert();
    a.title = 'Payoff widget';
    a.message = `1. Password: ${saved(KEY) ? 'made' : 'not made yet'}\n2. Address: ${saved(ADDRESS) ? 'saved' : 'not saved yet'}`;
    ['Test and preview', saved(KEY) ? 'Copy password' : 'Make password', 'Set Worker address'].forEach(x => a.addAction(x));
    if (saved(KEY)) a.addDestructiveAction('Make a new password');
    a.addCancelAction('Done');
    const pick = await a.presentSheet();
    if (pick === 0) {
      const r = await getSummary();
      if (r.error) await say('Not working yet', r.error); else await build(r, 'medium').presentMedium();
    } else if (pick === 1) await (saved(KEY) ? copyPassword() : setPassword());
    else if (pick === 2) await setAddress();
    else if (pick === 3) await setPassword();
    else return;
  }
}

if (config.runsInWidget) Script.setWidget(build(await getSummary(), config.widgetFamily));
else await menu();
Script.complete();
