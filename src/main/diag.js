// diag.js — what Autopilot knows about a job, for the person and for a problem report.
//
//   redact()      removes secrets and personal data from any text before it is
//                 shown in a log, kept, or put in a report (pure, tested)
//   makeLogs()    one capped, timestamped step log per job, newest jobs kept
//   whyStuck()    a plain-English reason a job needs the person (pure, tested)
//   BANNER_SCRIPT runs in the job's page and returns its visible error banners
//
// Nothing here touches the network or the disk.

const SECRET_KEY = /key|token|secret|ssn|social|password|passwd|bank|routing|iban|card/i;
const MASK = '[hidden]';

// Pieces of the profile that must never leave the machine, found by key name
// (secrets) or by well-known key (email, phone, street). `sources` are plain
// objects such as the store's local data; blobs (resume, LaTeX) are skipped.
function knownOf(...sources) {
  const k = { secrets: [], emails: [], phones: [], streets: [] };
  const take = (list, v) => { v = String(v || '').trim(); if (v.length >= 4 && v.length <= 200 && !list.includes(v)) list.push(v); };
  for (const src of sources) {
    for (const [key, v] of Object.entries(src || {})) {
      if (typeof v !== 'string') continue;
      if (/^(accountEmail|email)$/i.test(key)) take(k.emails, v);
      else if (/phone/i.test(key)) take(k.phones, v);
      else if (/^(streetAddress|street|address)$/i.test(key)) take(k.streets, v);
      else if (SECRET_KEY.test(key)) take(k.secrets, v);
    }
  }
  return k;
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const maskEmail = (e) => { const [l, d] = e.split('@'); return `${l.slice(0, 1)}***@${d}`; };
const STREET = /\b\d{1,6}\s+(?:[A-Z][\w.'-]*\s+){1,3}(?:St(?:reet)?|Ave(?:nue)?|Rd|Road|Blvd|Boulevard|Dr(?:ive)?|Ln|Lane|Way|Ct|Court|Pl(?:ace)?|Pkwy|Parkway|Hwy|Highway)\b\.?(?:\s*(?:#|Apt\.?|Suite|Ste\.?|Unit)\s*[\w-]+)?/g;

// redact(text, known, { mailbox }): mailbox false keeps emails (used for the
// on-screen step log, where only secrets matter); true is the report level.
function redact(text, known = {}, { mailbox = true } = {}) {
  let s = String(text == null ? '' : text);
  const exact = (list, to) => { for (const v of list || []) if (v && v.length >= 4) s = s.split(v).join(to); };
  exact(known.secrets, MASK);                                   // the saved password, API keys, SSN…
  s = s.replace(/(authorization|proxy-authorization)(\s*[:=]\s*)(?:(?:bearer|basic|token)\s+)?[^\s,;'"]+/gi, `$1$2${MASK}`)
    .replace(/\bbearer\s+[\w.~+/-]{8,}=*/gi, `Bearer ${MASK}`)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, MASK)                                   // JWTs
    .replace(/\b(?:sk|pk|rk)-[\w-]{12,}|\bgh[pousr]_\w{16,}|\bxox[abprs]-[\w-]{10,}|\bAIza[\w-]{20,}|\bya29\.[\w.-]{20,}/g, MASK)
    .replace(/\b((?:pass(?:word|wd)?|pwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token|ssn|social security(?: number)?|routing(?: number)?|account number|iban)\s*[:=]\s*)(?!\[hidden\])[^\s,;'"|]+/gi, `$1${MASK}`);
  exact(known.streets, '[address]');
  if (mailbox) {
    for (const e of known.emails || []) s = s.split(e).join(maskEmail(e));
    s = s.replace(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\b/g, (m, l, d) => (/^\w\*\*\*$/.test(l) ? m : maskEmail(`${l}@${d}`)));
  }
  s = s.replace(STREET, '[address]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[ssn]')
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, '[bank]')                                 // IBAN
    .replace(/\b\d{4}(?:[ -]\d{4}){2,4}\b/g, '[number]')                                    // card-like groups
    .replace(/(?<![\d.])(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g, '[phone]');
  for (const p of known.phones || []) {
    const d = p.replace(/\D/g, '');
    if (d.length >= 7) s = s.replace(new RegExp(d.split('').map(esc).join('\\D{0,3}'), 'g'), '[phone]');
  }
  return s.replace(/(?<![\d.$])\d{8,17}(?![\d])/g, '[number]');                           // account / routing numbers
}

// ── step logs ────────────────────────────────────────────────────────────
// A capped ring per job (the oldest line drops first) and only the newest
// `keepJobs` jobs are remembered, so memory and the store stay small.
function makeRing(cap = 300) {
  let items = [];
  return {
    push(line) { items.push(line); if (items.length > cap) items = items.slice(items.length - cap); return line; },
    items: () => items.slice(),
    size: () => items.length,
    load(list) { items = (Array.isArray(list) ? list : []).slice(-cap); }
  };
}

function makeLogs({ cap = 300, keepJobs = 25, known = () => ({}), now = () => Date.now() } = {}) {
  const rings = new Map();   // job id → { ring, ...extras }
  const entry = (id) => {
    if (!rings.has(id)) {
      rings.set(id, { ring: makeRing(cap), why: '', text: '', shot: '' });
      while (rings.size > keepJobs) rings.delete(rings.keys().next().value);
    } else { const e = rings.get(id); rings.delete(id); rings.set(id, e); }   // most recent last
    return rings.get(id);
  };
  return {
    add(id, text, level = '') {
      const line = { t: now(), text: redact(String(text).slice(0, 400), known(), { mailbox: false }), level };
      entry(id).ring.push(line);
      return line;
    },
    lines: (id) => (rings.has(id) ? rings.get(id).ring.items() : []),
    count: (id) => (rings.has(id) ? rings.get(id).ring.size() : 0),
    extra: (id) => (rings.has(id) ? rings.get(id) : null),
    setExtra(id, patch) { Object.assign(entry(id), patch); },
    has: (id) => rings.has(id),
    ids: () => [...rings.keys()],
    dump() { return [...rings].map(([id, e]) => ({ id, lines: e.ring.items(), why: e.why, text: e.text, shot: e.shot })); },
    load(list) {
      rings.clear();
      for (const r of (Array.isArray(list) ? list : []).slice(-keepJobs)) {
        const e = { ring: makeRing(cap), why: r.why || '', text: r.text || '', shot: r.shot || '' };
        e.ring.load(r.lines);
        rings.set(r.id, e);
      }
    }
  };
}

// ── why stuck ────────────────────────────────────────────────────────────
// Banners the page shows, picked from its text: lines that start "Error".
function bannersFromText(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(l => /^error\b/i.test(l) && l.length < 200).slice(0, 5);
}

const clip = (s, n = 140) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// One or two plain sentences: the reason first, then what the page itself says.
function whyStuck({ message = '', note = '', todo = [], banners = [], pageText = '' } = {}) {
  const m = `${message} ${note} ${todo.join(' ')}`;
  let reason = '';
  if (/captcha/i.test(m)) reason = 'A CAPTCHA is showing, and only you can solve it.';
  else if (/signature pad|signature|attestation/i.test(m)) reason = 'This page needs your signature or an attestation that only you can give.';
  else if (/sign-?in|account page|account creation|log ?in/i.test(m)) reason = 'The site wants you to sign in or create an account first.';
  else if (/the tab was closed|tab was closed/i.test(m)) reason = 'The application tab was closed before it finished.';
  else if (/did not finish loading|next did not move|cleared \d+ value|page reports/i.test(m)) reason = clip(message || note, 160);
  else if (/field.*need you|need you/i.test(m)) reason = clip(message || note, 160);
  else if (todo.length) reason = `${todo.length} question${todo.length > 1 ? 's are' : ' is'} left that Autopilot could not answer: ${clip(todo.slice(0, 3).join('; '), 140)}.`;
  else if (note || message) reason = clip(note || message, 160);
  else reason = 'Autopilot stopped here and did not say why; the step log may help.';
  const seen = new Set();
  const found = [...banners, ...bannersFromText(pageText)].map(b => clip(b, 120)).filter(b => b && !seen.has(b.toLowerCase()) && seen.add(b.toLowerCase())).slice(0, 3);
  if (found.length && !found.every(f => reason.includes(f))) reason += ` The page says: ${found.join(' · ')}.`;
  return reason;
}

// Runs inside the job's page: visible error banners and what they point at.
// Labels only; never a field's value.
const BANNER_SCRIPT = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const t = (e) => (e && e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
  const out = [];
  for (const e of document.querySelectorAll('[role=alert],[data-automation-id*=error i],[class*=error i][role],.error-message,[id*=error i]:not(input)')) if (vis(e) && t(e)) out.push(t(e));
  for (const e of document.querySelectorAll('[aria-invalid=true]')) {
    const lab = e.getAttribute('aria-label') || t(e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]')) || t(e.closest('label'))
      || t(document.getElementById((e.getAttribute('aria-labelledby') || '').split(' ')[0])) || e.name || 'a field';
    const why = t(document.getElementById((e.getAttribute('aria-describedby') || '').split(' ')[0]));
    out.push(lab + ' is invalid' + (why ? ': ' + why : ''));
  }
  const text = document.body ? document.body.innerText : '';
  return { banners: [...new Set(out)].slice(0, 8), text: text.slice(0, 20000) };
})()`;

module.exports = { redact, knownOf, makeRing, makeLogs, whyStuck, bannersFromText, BANNER_SCRIPT, maskEmail, MASK };
