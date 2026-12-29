// Cleans text before it is stored or shown. The first line of defence is that
// only listed fields are ever saved (see pick); this is the second.
const RULES = [
  [/\b(?:access|public|link|processor)-(?:sandbox|development|production)-[\w-]+/gi, '[token removed]'],
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, '[token removed]'],
  [/\b(?:sb_(?:secret|publishable)|sbp|sk|pk|re|ghp|gho|ghs|github_pat|cfut|cfat|cfk)_[\w-]{8,}/g, '[key removed]'],
  [/\b(bearer|basic|token|secret|password|passwd|api[-_ ]?key|apikey|x-app-secret|x-sync-code|sync[-_ ]?code|authorization|client[-_ ]?id)(["']?\s*[:=]\s*["']?|\s+)(?=\S*[\d_\-=/+]|\S{16})[^\s"',;&}]+/gi, '$1 [removed]'],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email removed]'],
  [/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, '$1'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[address removed]'],
  [/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}\b/gi, '[address removed]'],
  [/(?:[$€£]\s?-?[\d,]+(?:\.\d+)?|-?\b\d[\d,]*\.\d{2}\b(?!\s*(?:ms|s|MB|%)\b)|\b\d[\d,]*(?:\.\d+)?\s?(?:USD|dollars)\b)/gi, '[amount removed]'],
  [/\b(?:ending(?: in)?|last (?:4|four)|acct\.?|account(?: number)?|card(?: number)?)\s*[:#]?\s*\d{3,}\b/gi, '[account removed]'],
  [/[•*x]{2,}\s?\d{3,4}\b/gi, '[account removed]'],
  [/\b(?:\d[ -]?){9,19}\b/g, '[number removed]'],
  // Long random strings: at least 24 characters mixing letters and digits.
  [/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,}\b/gi, '[key removed]']
];

export function redact(value, max = 300) {
  let s = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');
  if (s.length > 4000) s = s.slice(0, 4000);
  for (const [re, to] of RULES) s = s.replace(re, to);
  return s.trim().slice(0, max);
}

// Keeps only the listed fields. Strings are cleaned, everything unexpected is dropped.
export function pick(obj, fields, max) {
  const out = {};
  for (const f of fields) {
    const v = obj?.[f];
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[f] = v;
    else if (typeof v === 'string') out[f] = redact(v, max);
  }
  return out;
}

// An error code safe to store: letters, digits and dashes only.
export const code = (v, fallback = 'failed') => (/^[a-zA-Z][\w-]{1,60}$/.test(v || '') ? v : fallback);
export const iso = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
