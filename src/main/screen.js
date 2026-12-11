// screen.js — does a posting fit the person? Pure text rules ported from the manual workflow (lg.js).
//
// screen(job, postingText, prefs) → { ok, reasons[], codes[], warnings[], facts }
//   reasons   short human-readable failure strings ("contract 6 months < 12", "requires Korean")
//   codes     one category per reason ('pay', 'years', 'contract', 'part-time', 'clearance', 'language', 'spam')
//   warnings  things worth a look that do not fail the job ("contract length unknown", "Korean is a plus")
//   facts     { payMin, payMax, payUnit, yearsMin, contractMonths, contract, partTime, clearance, languages[], languagesPlus[] }
// prefs: { minHourly, maxYearsAsked = 5, minContractMonths = 12, allowPartTime, languages: [spoken], spam: [names] }

const HOURS = 2080;

// Aggregators and reposters. Real staffing / MSP vendors (Robert Half, TEKsystems, Insight Global, iSoftStone, Akraya …) are NOT here.
const DEFAULT_SPAM = ['FindCore', 'Talentoma', 'Jobgether', 'Crossing Hurdles', 'Remote Hunter', 'TalentHop', 'Jobot Remote', 'Hyring',
  'Applicantz', 'Lensa', 'Dice Remote', 'Recruit Hire', 'micro1', 'New Era Technology', // New Era: user is already in process with them (2026-12-08)
  'Jobs via', 'CyberCoders', 'Crossover', 'Talentify', 'Jooble', 'ZipRecruiter', 'Hirenza'];

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const spamRegex = (list) => {
  const names = (list || []).map(s => String(s).trim()).filter(Boolean);
  return names.length ? new RegExp(`\\b(${names.map(esc).join('|')})\\b`, 'i') : /(?!)/;
};

const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15 };
const NUM = `\\d+(?:\\.\\d+)?|${Object.keys(NUM_WORDS).join('|')}`;
const toNum = (s) => (NUM_WORDS[String(s).toLowerCase()] != null ? NUM_WORDS[String(s).toLowerCase()] : Number(s));
const money = (s) => Number(String(s).replace(/,/g, ''));
const fmt = (n) => String(Math.round(n * 100) / 100);

// --- pay -------------------------------------------------------------------
const UNIT_HOUR = /^[^a-z$]{0,6}(?:\/\s*|per\s+|an?\s+)?(?:hour|hr)\b/i;
const UNIT_YEAR = /^[^a-z$]{0,6}(?:\/\s*|per\s+|an?\s+)?(?:annual|annually|year|yr|annum|yearly|salary)\b/i;

function parsePay(text) {
  const re = /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*((?:\/\s*|per\s+|an?\s+)?(?:hour|hr|year|yr|annual\w*)\b)?\s*(?:(?:-|–|—|to)\s*\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?)?/gi;
  let m;
  while ((m = re.exec(text))) {
    let lo = money(m[1]) * (m[2] ? 1000 : 1);
    let hi = m[4] ? money(m[4]) * (m[5] || m[2] ? 1000 : 1) : lo;
    const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 24);
    const kind = (u) => (UNIT_HOUR.test(u) ? 'hour' : UNIT_YEAR.test(u) ? 'year' : null);
    let unit = kind(m[3] || '') || kind(tail);
    if (!unit && !m[4]) continue;   // a lone "$500 bonus" is not pay
    if (hi < lo) [lo, hi] = [hi, lo];
    if (!unit) unit = hi >= 1000 ? 'year' : 'hour';
    if (unit === 'hour' && (lo < 8 || hi > 500)) continue;
    if (unit === 'year' && (lo < 15000 || hi > 2000000)) continue;
    return unit === 'year' ? { payMin: lo / HOURS, payMax: hi / HOURS, payUnit: 'year', rawMin: lo, rawMax: hi } : { payMin: lo, payMax: hi, payUnit: 'hour' };
  }
  return null;
}

// --- years asked -----------------------------------------------------------
function parseYears(text) {
  const re = new RegExp(`\\b(${NUM})\\s*(?:\\(\\d+\\)\\s*)?(\\+)?\\s*(?:(?:-|–|—|to)\\s*(${NUM})\\s*(?:\\(\\d+\\)\\s*)?(\\+)?\\s*)?(?:or more\\s+)?(?:years?|yrs?)\\b`, 'gi');
  let best = null, m;
  while ((m = re.exec(text))) {
    const lo = toNum(m[1]);
    if (!(lo >= 0 && lo <= 30)) continue;
    const before = text.slice(Math.max(0, m.index - 70), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
    const around = before + ' ' + after;
    if (!/experience|\bexp\b|proven|hands[- ]on|working (in|with|as)|background/i.test(around) && !/\b(minimum|at least|required)\b/i.test(before)) continue;
    if (/^\s*(?:of\s+(?:data|history|growth|innovation|excellence|service|combined|operation)|old\b|in business|ago\b|and counting)/i.test(after)) continue;
    if (/(?:past|last|next|over the|founded|for \d+)\s*$/i.test(before) || /\bfounded\b|in business\b/i.test(before.slice(-40))) continue;
    const pref = Math.max(before.search(/(?:preferred|nice to have|bonus)[^.]*$/i));
    const req = before.search(/(?:required|minimum|must have|basic qualifications|requirements)[^.]*$/i);
    if (pref >= 0 && pref >= req) continue;
    if (best == null || lo > best) best = lo;
  }
  return best;
}

// --- contract --------------------------------------------------------------
const CTOH = /contract[- ]to[- ](?:hire|perm\w*)|temp[- ]to[- ](?:hire|perm\w*)|\bC2H\b|\bCTH\b/i;
function parseContract(text, title) {
  const ctoh = CTOH.test(text) || CTOH.test(title);
  const contract = /\bduration\s*:/i.test(text) || /\b(?:contract|contractor|temporary|temp)\b/i.test(title)
    || /\b(?:contract|temporary|temp)\s+(?:position|role|assignment|opportunity|basis|job|work|engagement)\b/i.test(text)
    || /\b(?:job|employment|position|work)\s+type\b[^.]{0,80}\b(?:contract|temporary|temp)\b/i.test(text)
    || /\b\d+\+?[- ]?(?:month|mo)s?[- ]+(?:contract|temp|assignment)\b/i.test(text) || /\bcontract\s*\(/i.test(text)
    || /\bW2\b[^.]{0,40}\bcontract\b|\bcontract\b[^.]{0,40}\bW2\b/i.test(text);
  let months = null, m;
  const unit = (n, u) => (/^y/i.test(u) ? n * 12 : n);
  if ((m = /\bduration\s*:?\s*(?:approx\w*\s+)?(\d+)\+?\s*(?:(?:-|–|to)\s*\d+\+?\s*)?(months?|mos?|years?|yrs?)\b/i.exec(text))) months = unit(Number(m[1]), m[2]);
  else if ((m = new RegExp(`\\b(${NUM})\\+?[- ]?(months?|mos?|years?|yrs?)(?:[- ]|\\b)\\s*(?:contract|temp|assignment|term|engagement|project|duration)`, 'i').exec(text))
    || (m = new RegExp(`\\b(?:contract|assignment|term|engagement)\\s+(?:length\\s+)?(?:of|is|:)\\s*(?:approximately\\s+)?(${NUM})\\+?[- ]?(months?|mos?|years?|yrs?)\\b`, 'i').exec(text))) months = unit(toNum(m[1]), m[2]);
  return { contract: contract || months != null, ctoh, months };
}

// --- part-time, clearance --------------------------------------------------
function isPartTime(text, title) {
  if (/\bpart[- ]time\b/i.test(title)) return !/\bfull[- ]time\b/i.test(title);
  const type = /\b(?:job|employment|position|work)\s+type\b\s*:?[^.\n]{0,80}/i.exec(text);
  if (type && /part[- ]time/i.test(type[0])) return !/full[- ]time/i.test(type[0]);
  return /\bpart[- ]time\b/i.test(text) && !/\bfull[- ]time\b/i.test(text);
}
const CLEARANCE = /\b(?:security clearance|secret clearance|top secret|TS\/SCI|polygraph|DoD clearance|active clearance|clearance required|public trust)\b|\bclearance\b(?=[^.]{0,40}\b(?:required|active|eligib|obtain|secret|sci)\b)/i;
const hasClearance = (text) => CLEARANCE.test(text) && !/\b(?:no|not require\w*|without)\s+(?:a\s+)?(?:security\s+)?clearance\b|clearance\s+(?:is\s+)?not\s+(?:required|needed)/i.test(text);

// --- languages -------------------------------------------------------------
const LANGS = ['Korean', 'Mandarin', 'Cantonese', 'Chinese', 'Japanese', 'Spanish', 'French', 'German', 'Vietnamese', 'Tagalog', 'Portuguese', 'Arabic', 'Russian', 'Italian', 'Hindi', 'Punjabi', 'Taiwanese', 'Hebrew', 'Polish', 'Thai'];
function parseLanguages(text) {
  const need = new Set(), plus = new Set();
  for (const lang of LANGS) {
    const re = new RegExp(`\\b${lang}\\b`, 'gi');
    let m;
    while ((m = re.exec(text))) {
      const w = text.slice(Math.max(0, m.index - 70), m.index + lang.length + 70);
      const strong = /strongly\s+(?:preferred|desired|recommended)|\b(?:required|must|mandatory)\b/i.test(w);
      const soft = /\b(?:plus|nice to have|bonus|preferred|advantage|asset|desirable|desired|helpful)\b/i.test(w);
      const used = /fluen|bilingual|multilingual|proficien|speak|spoken|written|verbal|communicat|support(?:ing)?\s+in|\bin\s+english\s+and|english\s+and|and\s+english|language|native/i.test(w);
      if (!used && !strong) continue;
      (strong || !soft ? need : plus).add(lang);
    }
  }
  const fix = (set) => { if ((set.has('Mandarin') || set.has('Cantonese')) && set.has('Chinese')) set.delete('Chinese'); return [...set]; };
  const n = fix(need);
  return { need: n, plus: fix(plus).filter(l => !n.includes(l)) };
}

// --- screen ----------------------------------------------------------------
function screen(job, postingText, prefs) {
  job = job || {}; prefs = prefs || {};
  const title = String(job.title || '');
  const text = String(postingText != null && postingText !== '' ? postingText : job.description || '').replace(/\s+/g, ' ');
  const maxYears = prefs.maxYearsAsked != null ? prefs.maxYearsAsked : 5;
  const minMonths = prefs.minContractMonths != null ? prefs.minContractMonths : 12;
  const min = Number(prefs.minHourly) || 0;
  const reasons = [], codes = [], warnings = [];
  const fail = (code, why) => { codes.push(code); reasons.push(why); };

  const spam = (prefs.spam ? spamRegex(prefs.spam) : spamRegex(DEFAULT_SPAM));
  const hit = spam.exec(job.company || '') || spam.exec(title);
  if (hit) fail('spam', `aggregator/spam: ${hit[1]}`);

  let pay = parsePay(text);
  if (!pay && job.hourly != null && job.hourly > 0) pay = { payMin: job.hourly, payMax: job.hourly, payUnit: 'hour' };
  if (pay && min) {
    const shown = `$${fmt(pay.payMin)}${pay.payMax !== pay.payMin ? '-' + fmt(pay.payMax) : ''}/hr`;
    if (pay.payMax < min) fail('pay', `pay ${shown} < $${fmt(min)}/hr`);
    else if (pay.payMin < min && pay.payMax < min * 1.15) fail('pay', `pay tops out near floor ${shown} (< $${fmt(min * 1.15)}/hr)`);
  }

  const yearsMin = parseYears(text);
  if (yearsMin != null && yearsMin > maxYears) fail('years', `asks ${yearsMin}+ years`);

  const c = parseContract(text, title);
  if (c.contract && !c.ctoh) {
    if (c.months == null) warnings.push('contract length unknown');
    else if (c.months < minMonths) fail('contract', `contract ${c.months} months < ${minMonths}`);
  }

  const partTime = isPartTime(text, title);
  if (partTime && !prefs.allowPartTime) fail('part-time', 'part-time');

  const clearance = hasClearance(text);
  if (clearance) fail('clearance', 'requires security clearance');

  const spoken = new Set((prefs.languages || []).map(l => String(l).toLowerCase()));
  const lang = parseLanguages(text);
  const missing = lang.need.filter(l => !spoken.has(l.toLowerCase()));
  for (const l of missing) fail('language', `requires ${l}`);
  for (const l of lang.plus.filter(l => !spoken.has(l.toLowerCase()))) warnings.push(`${l} is a plus`);

  return { ok: !reasons.length, reasons, codes, warnings,
    facts: { payMin: pay ? pay.payMin : null, payMax: pay ? pay.payMax : null, payUnit: pay ? pay.payUnit : null, yearsMin,
      contractMonths: c.months, contract: c.contract, contractToHire: c.ctoh, partTime, clearance, languages: lang.need, languagesPlus: lang.plus } };
}

module.exports = { screen, parsePay, parseYears, parseContract, parseLanguages, hasClearance, isPartTime, DEFAULT_SPAM, spamRegex, HOURS };
