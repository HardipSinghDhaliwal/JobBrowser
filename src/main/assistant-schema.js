// assistant-schema.js — what "Talk to Autopilot" may change, and the checks every proposal must pass.
//
// The assistant's answer is JSON: { reply, proposals: [{ field, old, new, quote }] }.
// A proposal is kept only if
//   - `field` is one of FIELDS below (anything else is dropped, never guessed at),
//   - `new` has that field's type (and, for choices, is one of the allowed options),
//   - neither `new` nor `quote` looks like an SSN, a card or bank number, or a password,
//   - `quote` is words the person actually said, or a line of their saved resume facts.
// Nothing is written until the person accepts (assistant.js). Accepted values are
// mapped to the real keys: `profile` fields go to the extension's profile (store.js,
// the same keys as its Settings page), `autopilot` fields to the Autopilot settings.

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const OPT = {
  workAuth: ['Citizen', 'Permanent Resident', 'Work Visa / Work Permit', 'Require Sponsorship'],
  schedulePreference: ['Full-time', 'Part-time', 'Either'],
  yesNo: ['Yes', 'No']
};
const str = (max = 200) => ({ type: 'string', max });

// target: where it is saved. label: shown on the review card. eeo: only if the person volunteers it.
const FIELDS = {
  fullName: { target: 'profile', label: 'Full name', ...str(100) },
  legalFirstName: { target: 'profile', label: 'Legal first name', ...str(60) },
  legalLastName: { target: 'profile', label: 'Legal last name', ...str(60) },
  email: { target: 'profile', label: 'Email', ...str(120), pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
  phone: { target: 'profile', label: 'Phone', ...str(30), pattern: /^[+\d][\d\s().-]{6,24}$/ },
  streetAddress: { target: 'profile', label: 'Street address', ...str(150) },
  city: { target: 'profile', label: 'City', ...str(80) },
  state: { target: 'profile', label: 'State', ...str(40) },
  zipCode: { target: 'profile', label: 'ZIP code', ...str(12) },
  country: { target: 'profile', label: 'Country', ...str(60) },
  location: { target: 'profile', label: 'Location', ...str(120) },
  linkedin: { target: 'profile', label: 'LinkedIn', ...str(200) },
  portfolio: { target: 'profile', label: 'Website or portfolio', ...str(200) },
  workAuth: { target: 'profile', label: 'Work authorization', type: 'enum', options: OPT.workAuth },
  jobTitle: { target: 'profile', label: 'Job titles wanted', ...str(200) },
  yearsExp: { target: 'profile', label: 'Years of experience', type: 'number', min: 0, max: 60 },
  salary: { target: 'profile', label: 'Desired yearly pay (USD)', type: 'number', min: 0, max: 5000000 },
  languages: { target: 'profile', label: 'Languages', ...str(150) },
  institutionName: { target: 'profile', label: 'School', ...str(150) },
  degree: { target: 'profile', label: 'Degree', ...str(100) },
  major: { target: 'profile', label: 'Major', ...str(100) },
  graduationYear: { target: 'profile', label: 'Graduation year', type: 'number', min: 1950, max: 2100 },
  gpa: { target: 'profile', label: 'GPA', ...str(8) },
  schedulePreference: { target: 'profile', label: 'Full or part time', type: 'enum', options: OPT.schedulePreference },
  willingRelocate: { target: 'profile', label: 'Willing to relocate', type: 'enum', options: OPT.yesNo },
  availableStartDate: { target: 'profile', label: 'Available to start', ...str(40) },
  resumeFacts: { target: 'profile', label: 'Experience, skills and certifications (added)', ...str(1500), append: true },
  gender: { target: 'profile', label: 'Gender (EEO)', ...str(40), eeo: true },
  ethnicity: { target: 'profile', label: 'Ethnicity (EEO)', ...str(60), eeo: true },
  race: { target: 'profile', label: 'Race (EEO)', ...str(60), eeo: true },
  veteranStatus: { target: 'profile', label: 'Veteran status (EEO)', ...str(60), eeo: true },
  disabilityStatus: { target: 'profile', label: 'Disability status (EEO)', ...str(60), eeo: true },
  minHourly: { target: 'autopilot', label: 'Lowest hourly pay (USD)', type: 'number', min: 0, max: 1000 },
  areas: { target: 'autopilot', label: 'Places to look', ...str(1000) },
  remoteOk: { target: 'autopilot', label: 'Remote jobs OK', type: 'boolean' },
  currentTitle: { target: 'autopilot', label: 'Current job title', ...str(100) },
  currentCompany: { target: 'autopilot', label: 'Current employer', ...str(100) },
  // These land on the keys finder.fits / screen.js read. `key` is the saved name when it differs from the field's
  // (the profile already has `languages`, so the spoken-language list is `spokenLanguages` here and `languages` there).
  maxYearsAsked: { target: 'autopilot', label: 'Most years of experience a job may ask for', type: 'number', min: 0, max: 30 },
  minContractMonths: { target: 'autopilot', label: 'Shortest contract (months)', type: 'number', min: 0, max: 120 },
  allowPartTime: { target: 'autopilot', label: 'Part-time jobs OK', type: 'boolean' },
  spokenLanguages: { target: 'autopilot', key: 'languages', label: 'Languages I speak (job filter)', ...str(150) },
  titles: { target: 'autopilot', label: 'Job titles to look for (comma list)', ...str(500) },
  excludeTitles: { target: 'autopilot', label: 'Job titles to avoid (comma list)', ...str(500) },
  tailorResume: { target: 'autopilot', label: 'Tailor my resume to each job', type: 'boolean' },
  coverLetterFile: { target: 'autopilot', label: 'Write a cover letter when a form needs one', type: 'boolean' },
  onsiteDays: { target: 'autopilot', label: 'Days on site per week', type: 'number', min: 0, max: 7 }   // stored only: nothing reads it yet
};

// Things the assistant must never collect or save. Checked on values and on quotes.
const SENSITIVE = [
  [/\b\d{3}[- ]\d{2}[- ]\d{4}\b/, 'a Social Security number'],
  [/\b(?:\d[ -]?){13,19}\b/, 'a card or bank account number'],
  [/\b(ssn|social security|routing number|account number|iban|swift code|credit card|debit card|card number|cvv|cvc|pin code)\b/i, 'bank, card or ID details'],
  [/\b(password|passcode|passphrase)\b/i, 'a password']
];
function sensitiveKind(text) {
  const t = String(text == null ? '' : text);
  for (const [re, what] of SENSITIVE) if (re.test(t)) return what;
  if (/^\d{9}$/.test(t.trim())) return 'a Social Security number';
  return '';
}

const norm = (s) => clean(s).toLowerCase().replace(/[“”"'’]/g, '');

// Coerce `value` to the field's type; returns { ok, value } or { ok:false, error }.
function coerce(spec, value) {
  if (spec.type === 'number') {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n) || n < spec.min || n > spec.max) return { ok: false, error: 'number out of range' };
    return { ok: true, value: n };
  }
  if (spec.type === 'boolean') {
    if (typeof value === 'boolean') return { ok: true, value };
    if (/^(yes|true)$/i.test(String(value))) return { ok: true, value: true };
    if (/^(no|false)$/i.test(String(value))) return { ok: true, value: false };
    return { ok: false, error: 'not yes or no' };
  }
  if (typeof value !== 'string' && typeof value !== 'number') return { ok: false, error: 'not text' };
  const s = clean(value);
  if (!s) return { ok: false, error: 'empty' };
  if (spec.type === 'enum') {
    const hit = spec.options.find(o => o.toLowerCase() === s.toLowerCase());
    return hit ? { ok: true, value: hit } : { ok: false, error: 'not one of: ' + spec.options.join(', ') };
  }
  if (s.length > spec.max) return { ok: false, error: 'too long' };
  if (spec.pattern && !spec.pattern.test(s)) return { ok: false, error: 'wrong format' };
  return { ok: true, value: s };
}

// sources: texts the quote may come from (the person's own messages, their saved resume facts).
function validateProposal(p, sources = []) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, error: 'not an object' };
  const extra = Object.keys(p).filter(k => !['field', 'old', 'new', 'quote'].includes(k));
  if (extra.length) return { ok: false, error: 'unknown keys: ' + extra.join(', ') };
  if (typeof p.field !== 'string' || !Object.prototype.hasOwnProperty.call(FIELDS, p.field)) return { ok: false, error: 'unknown field' };
  const spec = FIELDS[p.field];
  const bad = sensitiveKind(p.new) || sensitiveKind(p.quote);
  if (bad) return { ok: false, error: 'refused: ' + bad };
  const c = coerce(spec, p.new);
  if (!c.ok) return { ok: false, error: c.error };
  const q = norm(p.quote);
  if (q.length < 2 || !sources.some(s => norm(s).includes(q))) return { ok: false, error: 'quote not found in what you said' };
  return { ok: true, proposal: { field: p.field, label: spec.label, target: spec.target, eeo: !!spec.eeo, append: !!spec.append, new: c.value, quote: clean(p.quote).slice(0, 300) } };
}

// The model's whole answer. Returns { reply, question?, proposals:[valid], rejected:[{field,error}] } or throws.
function validateTurn(obj, sources = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('The assistant sent an answer in the wrong shape.');
  if (typeof obj.reply !== 'string' || !obj.reply.trim()) throw new Error('The assistant sent an empty reply.');
  const list = obj.proposals == null ? [] : obj.proposals;
  if (!Array.isArray(list) || list.length > 40) throw new Error('The assistant sent a bad list of changes.');
  const proposals = [], rejected = [], seen = new Set();
  for (const p of list) {
    const v = validateProposal(p, sources);
    if (!v.ok) { rejected.push({ field: String(p && p.field || '').slice(0, 40), error: v.error }); continue; }
    if (seen.has(v.proposal.field)) continue;   // one change per field per turn
    seen.add(v.proposal.field);
    proposals.push(v.proposal);
  }
  return { reply: obj.reply.trim().slice(0, 1500), proposals, rejected };
}

// Pull the JSON object out of a reply that may have text or a code fence around it.
function extractJson(text) {
  const s = String(text || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('The assistant did not answer in the expected form.');
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { throw new Error('The assistant did not answer in the expected form.', { cause: e }); }
}

// The name a field is saved under (almost always the field's own).
const keyOf = (field) => (FIELDS[field] && FIELDS[field].key) || field;

const show = (v) => (v === true ? 'Yes' : v === false ? 'No' : v == null ? '' : String(v));

// Accepted proposals + current saved values → the keys to write.
// current: { profile: {...store.local}, autopilot: {...autopilotSettings} }
function toStoreKeys(accepted, current = {}) {
  const out = { profile: {}, autopilot: {} };
  for (const p of accepted) {
    const spec = FIELDS[p.field];
    if (!spec) continue;
    const key = keyOf(p.field);
    const now = (current[spec.target] || {})[key];
    let v = p.new;
    if (spec.append) {
      const old = String(now || '').trim();
      if (old.toLowerCase().includes(String(v).toLowerCase())) continue;
      v = old ? `${old}\n${v}` : v;
    } else if (spec.target === 'profile' && spec.type !== 'string') v = spec.type === 'number' ? String(v) : v;   // the extension's inputs hold text
    out[spec.target][key] = v;
  }
  return out;
}

module.exports = { FIELDS, validateProposal, validateTurn, toStoreKeys, sensitiveKind, extractJson, show, clean, keyOf };
