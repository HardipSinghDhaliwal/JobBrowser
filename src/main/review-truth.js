// review-truth.js — the Review gate's check that a written answer is about THIS person and THIS job.
// Heuristics only, no AI. For every long answer it flags:
//   years     claims more years of experience than the profile / resume support
//   company   names a company it is applying to that is not this job's company
//   title     names a job title it is applying for that is not this job's title
// Each problem has truth: true, so Autopilot never submits it: it rewrites the answer once with the right
// job description, and otherwise hands the job to the person.
//
//   truthProblems({ label, value, job: { company, title }, years, known }) → [{ field, found, expected, why, truth: true }]
//     years: the most the person can claim (profile years, resume years); known: text the candidate vouched for

const sentences = (s) => String(s).replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z"'(])/).map(x => x.trim()).filter(Boolean);
const plain = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const words = (s) => plain(s).split(' ').filter(w => w.length > 2 && !['the', 'and', 'inc', 'llc', 'ltd', 'corp', 'for', 'with'].includes(w));
const clip = (s, n = 110) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

const NUMWORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
const YEARS = new RegExp(`\\b(\\d{1,2}|${Object.keys(NUMWORD).join('|')})\\s*\\+?\\s*(?:-\\s*\\w+\\s*)?(?:years?|yrs?)\\b`, 'gi');
const EXPERIENCE = /experience|experienced|background|career|track record|worked|working|expertise|in the (?:field|industry)|professional/i;
const NOT_CLAIM = /\b(?:next|within|over the next|in the next|first|past|last|for the past|ago|old|from now|roadmap|plan|goal|hope to|aim to|grow|ahead)\b/i;

function yearsClaims(sentence) {
  if (NOT_CLAIM.test(sentence) || !EXPERIENCE.test(sentence)) return [];
  return [...sentence.matchAll(YEARS)].map(m => (NUMWORD[m[1].toLowerCase()] != null ? NUMWORD[m[1].toLowerCase()] : Number(m[1])));
}

// Company names after "join", "apply to/at", "opportunity at", "excited about" …
const COMPANY_AT = /\b(?:join(?:ing)?|apply(?:ing)? (?:to|at|with)|opportunity (?:at|with)|(?:role|position|team|openings?) (?:at|with)|interest in|excited (?:about|by)|drawn to|working (?:at|for)|work (?:at|for)|careers? at)\s+(?:the\s+)?([A-Z][\w&.'-]*(?:\s+(?:[A-Z][\w&.'-]*|&|of|and)){0,3})/g;
// Titles after "apply for the", "as a", "position of" … that read like a job title.
const TITLE_AFTER = /\b(?:apply(?:ing)? for|application for|interest in|candidacy for|position of|role of|opening for|(?:the|this)\s+(?=[A-Z])|as an?)\s*(?:the\s+)?(?:an?\s+)?([A-Z][\w/&.'-]*(?:\s+(?:[A-Z][\w/&.'-]*|&|of|and|II|III|I)){0,5})\s+(?:position|role|opening|opportunity)?/g;
const TITLE_WORD = /\b(engineer|technician|specialist|analyst|administrator|support|manager|associate|coordinator|developer|representative|agent|assistant|operator|architect|designer|scientist|consultant|lead|tech|admin)\b/i;

const sameCompany = (a, b) => {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return true;
  return x.some(w => y.includes(w)) || plain(a).includes(plain(b)) || plain(b).includes(plain(a));
};

function truthProblems({ label = '', value = '', job = {}, years = null, known = '' }) {
  const text = String(value || '').trim();
  if (text.length < 120) return [];
  const out = [], plainKnown = plain(known);
  const flag = (kind, s, why, expected = '') => out.push({ field: label, found: clip(s, 160), expected, kind, truth: true, why: `${label}: ${why}: "${clip(s)}"` });
  for (const s of sentences(text)) {
    if (years != null) {
      const over = yearsClaims(s).find(n => n > years);
      if (over) { flag('years', s, `claims ${over} years of experience; your profile and resume support ${years}`, String(years)); continue; }
    }
    if (job.company) {
      const bad = [...s.matchAll(COMPANY_AT)].map(m => m[1].replace(/\s+(?:and|of|&)$/, '').trim())
        .find(n => !sameCompany(n, job.company) && !/^(?:the|my|your|our|this|that|a|an|it|i)\b/i.test(n) && !plainKnown.includes(plain(n)));
      if (bad) { flag('company', s, `names ${bad}, but this job is at ${job.company}`, job.company); continue; }
    }
    if (job.title) {
      const bad = [...s.matchAll(TITLE_AFTER)].map(m => m[1].replace(/\s+(?:and|of|&)$/, '').trim())
        .find(n => TITLE_WORD.test(n) && words(n).some(w => !words(job.title).includes(w)) && words(n).filter(w => words(job.title).includes(w)).length / words(n).length < 0.5 && !plainKnown.includes(plain(n)));
      if (bad) flag('title', s, `names the role "${bad}", but this job is ${job.title}`, job.title);
    }
  }
  return out;
}

module.exports = { truthProblems, yearsClaims };
