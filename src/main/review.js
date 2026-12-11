// review.js — the Review gate: before an application is submitted, check what the form says against the
// saved profile. Nothing personal is written here; every expected value comes from the profile (answers.values).
//
//   review({ items, text, v, profile, totalYears, today }) → { pass, fixes, problems }
//     fixes    known-safe corrections (address, LinkedIn format, years capped for exact skill matches)
//     problems everything else, for the person: { field, found, expected, why }
//   runReview(...) reads the page, types the fixes, reads it again, and returns the final result.

const { itemsOf, applyFixes, key } = require('./review-form');
const { essayProblems } = require('./review-essay');

const digits = (s) => String(s || '').replace(/\D/g, '');
const num = (s) => { const m = /^(\d+(?:\.\d+)?)\+?(?:\s*(?:years?|yrs?))?$/i.exec(String(s).trim()); return m ? Number(m[1]) : null; };
const yesNo = (s) => (/^\s*(yes|true)\b/i.test(s) ? 'Yes' : /^\s*(no|false)\b/i.test(s) ? 'No' : '');
const handleOf = (s) => { const m = /linkedin\.com\/in\/([^/?#\s]+)/i.exec(String(s)); return m ? m[1] : /^[\w%-]+$/.test(String(s).trim()) ? String(s).trim() : ''; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseDate(s) {
  s = String(s || '');
  let m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); if (m) return new Date(+m[3], +m[1] - 1, +m[2]);
  m = /(\d{4})-(\d{2})-(\d{2})/.exec(s); if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (m && MONTHS.includes(m[1].toLowerCase())) return new Date(+m[3], MONTHS.indexOf(m[1].toLowerCase()), +m[2]);
  return null;
}

// "Jan 2021 – Mar 2023" / "03/2020 - Present" → { s, e } in months since year 0 (e = null for Present), plus the rest of the line.
const RANGE = /((?:[A-Za-z]{3,9}\.?\s+|\d{1,2}\/)\d{4})\s*(?:-|–|—|to)\s*(Present|Current|Now|(?:[A-Za-z]{3,9}\.?\s+|\d{1,2}\/)\d{4})/i;
function monthsOf(s) {
  let m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(s); if (m && MONTHS.includes(m[1].toLowerCase())) return +m[2] * 12 + MONTHS.indexOf(m[1].toLowerCase());
  m = /^(\d{1,2})\/(\d{4})$/.exec(s); return m ? +m[2] * 12 + (+m[1] - 1) : null;
}
function rangeOf(line) {
  const m = RANGE.exec(line); if (!m) return null;
  const s = monthsOf(m[1]), e = /^(present|current|now)$/i.test(m[2]) ? null : monthsOf(m[2]);
  return s == null ? null : { s, e, rest: line.replace(RANGE, '').trim() };
}
// [{ key, s, e }]: each dated line, named by the text on it or, when it is only dates, the line above.
function employment(text) {
  const lines = String(text || '').split('\n').map(x => x.trim()).filter(Boolean), out = [];
  lines.forEach((l, i) => {
    const r = rangeOf(l); if (!r) return;
    const k = key(r.rest.length >= 6 ? r.rest : lines[i - 1] || '');
    if (k.length >= 6) out.push({ key: k, s: r.s, e: r.e, raw: l });
  });
  return out;
}

// Total years of experience: the profile's number, else the resume facts ("3 years of IT experience").
function totalYears(profile, v) {
  const n = Number(v && v.years);
  if (n > 0) return n;
  const m = /(\d+(?:\.\d+)?)\+?\s*(?:years?|yrs?)(?:\s+of)?\s+(?:total |professional |relevant )?(?:IT |work |hands-on )?experience/i.exec(String((profile || {}).resumeFacts || ''));
  return m ? Number(m[1]) : null;
}

const SKILL_OF = [/\b(?:with|using)\s+(.+?)\s*(?:\?|\.|$)/i, /years? of\s+(?!experience)(.+?)\s+experience/i,
  /years? (?:of experience )?(?:in|on|managing|supporting|administering)\s+(.+?)\s*(?:\?|\.|$)/i, /^(.+?)\s*[-:]\s*years/i];
const skillOf = (label) => { for (const re of SKILL_OF) { const m = re.exec(label); if (m) return m[1].replace(/^(the|any)\s+/i, '').trim(); } return /^[\w .+/#-]{2,40}$/.test(label) && !/years|experience/i.test(label) ? label : ''; };

const STOP_REQ = /cover letter|additional information|anything else|search|security code|not a robot|prove you/i;

function review({ items = [], text = '', v = {}, profile = {}, totalYears: total = null, today = new Date() }) {
  const fixes = [], problems = [];
  const prob = (field, found, expected, why) => problems.push({ field, found: String(found), expected: String(expected == null ? '' : expected), why });
  const fixOrProblem = (it, field, to, why) => {
    if (it.ref && it.kind === 'text') fixes.push({ field, label: it.label, ref: it.ref, from: it.value, to });
    else prob(field, it.value, to, why);
  };
  const bad = new Set();   // wrong address parts already reported (so the text scan doesn't repeat them)
  const profState = String(v.state || '').toLowerCase(), profStateName = String(v.stateName || '').toLowerCase();
  const stateOk = (s) => [profState, profStateName].includes(String(s).trim().toLowerCase());
  const cityOf = (s) => String(s).split(',')[0].trim();
  const L = (it) => it.label;
  // Everything the candidate vouched for: what an answer may state.
  const known = JSON.stringify([profile, v]);

  for (const it of items) {
    const label = L(it), val = String(it.value || '').trim();
    if (!val && !(it.required && it.kind !== 'pair')) continue;
    const t = (re) => re.test(label);

    // 0. long free-text answers: invented anecdotes, unknown numbers or names, contradictions of the resume
    if (val.length >= 120 && it.kind !== 'radio') problems.push(...essayProblems({ label, value: val, known }));

    // 1. address
    if (val && v.city && t(/\bcity\b/i) && !t(/state|location|county|country/i) && key(cityOf(val)) !== key(v.city)) { bad.add(key(cityOf(val))); fixOrProblem(it, 'address', v.city, `${val} ≠ profile ${v.city}`); }
    else if (val && v.zip && t(/\b(zip|postal)\b/i) && digits(val).slice(0, 5) !== digits(v.zip).slice(0, 5)) { bad.add(digits(val).slice(0, 5)); fixOrProblem(it, 'address', v.zip, `${val} ≠ profile ${v.zip}`); }
    else if (val && v.state && t(/^(current |home )?(state|province)\b/i) && !stateOk(val)) fixOrProblem(it, 'address', v.state, `${val} ≠ profile ${v.state}`);
    else if (val && v.street && t(/street|address line 1|^(home )?address$/i) && !t(/e-?mail|web/i) && !(it.kind === 'pair' && /,|\d{5}/.test(val)) && key(val) !== key(v.street)) { bad.add(key(val)); fixOrProblem(it, 'address', v.street, `${val} ≠ profile ${v.street}`); }
    else if (val && v.city && t(/location|city.*state|where .*(located|live)/i) && /,/.test(val) && !/remote/i.test(val)) {
      const [c, s] = val.split(',').map(x => x.trim());
      if (key(c) !== key(v.city) || (s && s.length <= 14 && !stateOk(s))) { bad.add(key(c)); fixOrProblem(it, 'address', `${v.city}, ${v.state}`, `${val} ≠ profile ${v.city}, ${v.state}`); }
    }

    // 2. name, email, phone
    else if (val && t(/^(legal )?first name\b/i) && v.first && key(val) !== key(v.first)) prob('first name', val, v.first, `${val} ≠ profile ${v.first}`);
    else if (val && t(/^(legal )?(last name|surname)\b/i) && v.last && key(val) !== key(v.last)) prob('last name', val, v.last, `${val} ≠ profile ${v.last}`);
    else if (val && t(/^((your|full|legal|full legal) )?name$/i) && v.first && v.last) {
      const k = key(val).split(' ');
      if (k[0] !== key(v.first) || k[k.length - 1] !== key(v.last)) prob('name', val, v.fullName, `${val} ≠ profile ${v.fullName}`);
    }
    else if (val && t(/e-?mail/i) && !t(/friend|referr|manager|supervisor|reference/i) && /@/.test(val) && v.email && val.toLowerCase() !== v.email.toLowerCase()) prob('email', val, v.email, `${val} ≠ profile ${v.email}`);
    else if (val && t(/phone|mobile|cell/i) && !t(/type|country|code|extension|employer|reference/i) && digits(val).length >= 7 && v.phone && digits(val).slice(-10) !== digits(v.phone).slice(-10)) prob('phone', val, v.phone, `${val} ≠ profile ${v.phone}`);

    // 3. LinkedIn
    else if (val && (t(/linkedin/i) || /linkedin\.com/i.test(val)) && !t(/how|hear|source|why/i)) {
      const want = handleOf(v.linkedin), got = handleOf(val), canon = want && `https://www.linkedin.com/in/${want}`;
      if (!want) { /* nothing saved to compare */ }
      else if (got.toLowerCase() !== want.toLowerCase()) prob('LinkedIn', val, canon, `handle ${got || val} ≠ profile ${want}`);
      else if (val !== canon && val !== canon + '/') fixOrProblem(it, 'LinkedIn URL', canon, `${val} is not ${canon}`);
    }

    // 4. years of experience
    else if (/(how many )?(years|yrs)/i.test(label) && /experience|years of|how many/i.test(label) && num(val) != null && total != null) {
      const n = num(val), skill = skillOf(label), shown = skill ? `${skill} years` : 'years of experience';
      const exact = skill && (v.resumeSkills || []).includes(skill.toLowerCase());
      if (n > total) {
        if (exact) fixOrProblem(it, shown, String(total), `${n} > your ${total}`);
        else prob(shown, n, `at most ${total}`, `${n} > your ${total}`);
      } else if (skill && n >= 1 && !exact && !/^(it|information technology|total|overall|professional|work|relevant|related|this|the)\b/i.test(skill)) prob(shown, n, '', `${n} for ${skill}, which your profile does not list`);
    }

    // 5. work authorization / sponsorship / citizenship
    else if (yesNo(val) && t(/authori[sz]ed|legally|eligible to work|permitted to work|right to work|work in the (u\.?s|united states)/i)) {
      const need = /require.*sponsor/i.test(profile.workAuth || ''), want = need ? 'No' : 'Yes';
      if (yesNo(val) !== want) prob('work authorization', val, want, `answered ${yesNo(val)}, profile says ${want}`);
    }
    else if (yesNo(val) && t(/sponsor|visa/i)) {
      const want = /require.*sponsor/i.test(profile.workAuth || '') ? 'Yes' : 'No';
      if (yesNo(val) !== want) prob('sponsorship', val, want, `answered ${yesNo(val)}, profile says ${want}`);
    }
    else if (yesNo(val) && t(/u\.?s\.? citizen|citizen of the/i) && v.citizen != null && yesNo(val) !== (v.citizen ? 'Yes' : 'No')) prob('citizenship', val, v.citizen ? 'Yes' : 'No', `answered ${yesNo(val)}, profile says ${v.citizen ? 'Yes' : 'No'}`);

    // 6. degree
    else if (val && profile.degree && t(/degree|education level/i)) {
      const a = degreeOf(val), b = degreeOf(profile.degree);
      if (a && b && a !== b) prob('degree', val, profile.degree, `${val} ≠ profile ${profile.degree}`);
    }

    // 7. start date
    else if (val && t(/start date|date available|available (to start|from)|earliest .*start|when can you start/i)) {
      const d = parseDate(val), t0 = new Date(today); t0.setHours(0, 0, 0, 0);
      if (d && d < t0) prob('start date', val, v.startDate || 'a future date', `${val} is in the past`);
    }

    // 8. empty required fields
    if (!val && it.required && it.kind !== 'pair' && !STOP_REQ.test(label)) prob(label, '', 'an answer', 'required and empty');
  }

  // Address and dates on the Review page's text, where there is no field to fix.
  const lines = String(text).split('\n');
  for (const l of lines) {
    const re = /(\d{1,6}\s+[A-Za-z0-9 .'-]{2,40}?),?\s+([A-Z][A-Za-z .'-]{2,30}),?\s+([A-Z]{2})\s+(\d{5})(?:-\d{4})?/g;
    for (let m; (m = re.exec(l));) {
      const [, street, city, st, zip] = m;
      if (bad.has(key(city)) || bad.has(zip) || bad.has(key(street))) continue;
      if ((v.zip && zip !== digits(v.zip).slice(0, 5)) || (v.city && key(city) !== key(v.city)) || (v.state && st !== v.state)) {
        bad.add(zip);
        prob('address', `${street}, ${city}, ${st} ${zip}`, [v.street, v.city, `${v.state} ${v.zip}`].filter(Boolean).join(', '), `${city}, ${st} ${zip} ≠ profile ${v.city}, ${v.state} ${v.zip}`);
      }
    }
  }
  if (profile.degree && degreeOf(profile.degree) === 'bs' && /bachelor(?:'s)? of arts|\bB\.A\.(?!\w)/i.test(text) && !problems.some(p => p.field === 'degree')) {
    prob('degree', (/bachelor(?:'s)? of arts|\bB\.A\./i.exec(text) || [''])[0], profile.degree, `page says a BA, profile says ${profile.degree}`);
  }
  const nowM = today.getFullYear() * 12 + today.getMonth(), facts = employment(String(profile.resumeFacts || '') + '\n' + String(profile.baseResumeTex || ''));
  for (const j of employment(text)) {
    if (j.e != null && j.e < j.s) prob('employment dates', j.raw, '', `${j.raw}: ends before it starts`);
    else if (j.s > nowM) prob('employment dates', j.raw, '', `${j.raw}: starts in the future`);
    else {
      const f = facts.find(x => x.key.includes(j.key) || j.key.includes(x.key));
      if (f && (f.s !== j.s || (f.e || 0) !== (j.e || 0))) prob('employment dates', j.raw, f.raw, `${j.raw} ≠ profile ${f.raw}`);
    }
  }
  return { pass: problems.length === 0, fixes, problems };
}

function degreeOf(s) {
  s = String(s).toLowerCase();
  if (/\bb\.?s\.?\b|bachelor(?:'s)? of science|\bb\.?sc\b/.test(s)) return 'bs';
  if (/\bb\.?a\.?\b|bachelor(?:'s)? of arts/.test(s)) return 'ba';
  if (/\bm\.?b\.?a\b/.test(s)) return 'mba';
  if (/\bm\.?s\.?\b|master(?:'s)? of science/.test(s)) return 'ms';
  if (/\bm\.?a\.?\b|master(?:'s)? of arts/.test(s)) return 'ma';
  if (/ph\.?d|doctor/.test(s)) return 'phd';
  if (/associate|\ba\.?a\.?s?\b/.test(s)) return 'associate';
  return '';
}

// Short lines for the job list: "Fixed: address Fresno → Fremont", "Check: Windows years 10 > your 3".
function lines(r) {
  return [...r.fixes.map(f => `Fixed: ${f.field} ${f.from} → ${f.to}`), ...r.problems.map(p => `Check: ${p.field} ${p.why}`)];
}

// Reads the page, types the safe fixes, reads it again. A fix that did not take becomes a problem.
async function runReview({ call, fix, tab, v, profile, today }) {
  const total = totalYears(profile, v);
  const read = async () => review({ items: itemsOf(await fix.snap(tab), await fix.text(tab)), text: await fix.text(tab), v, profile, totalYears: total, today });
  const first = await read();
  if (!first.fixes.length) return { ...first, lines: lines(first) };
  const { applied, failed } = await applyFixes(call, tab, first.fixes);
  const second = await read();
  const stuck = [...failed, ...second.fixes].map(f => ({ field: f.label || f.field, found: f.from, expected: f.to, why: `could not change ${f.from} to ${f.to}` }));
  const out = { pass: second.problems.length + stuck.length === 0, fixes: applied.map(({ ref, label, ...f }) => f), problems: [...second.problems, ...stuck] };
  return { ...out, lines: lines(out) };
}

module.exports = { review, runReview, totalYears, lines, degreeOf, parseDate };
