// review-essay.js — the Review gate's honesty check for long free-text answers (the ones the AI wrote).
// Heuristics only, no AI: an answer is flagged when a sentence reads like an invented anecdote, carries a
// specific number or person's name that the profile and resume never state, or contradicts a resume fact.
//
//   essayProblems({ label, value, known }) → [{ field, found, expected, why }]
//     known: all the text the candidate vouched for (profile values, resume facts, resume, answer bank)

const MIN_LEN = 120;

const ANECDOTE = [
  /\bone (?:example|time|day|instance|incident|occasion)\b/i,
  /\b(?:a|one|an?) (?:user|customer|client|coworker|colleague|employee|manager|teammate|patient|student) (?:once |recently )?(?:reported|called|asked|emailed|complained|came|had|told|couldn'?t|could not)\b/i,
  /\bwhen (?:a|one) (?:user|customer|client|coworker|colleague|employee) (?:reported|called|asked|emailed|complained|had|came)\b/i,
  /\bI once\b/i,
  /\bduring (?:a|an|one|my|the|our)\b[^.!?]{0,80}\bI (?:initially|first|originally|accidentally)\b/i,
  /\bI (?:initially|originally|accidentally) (?:missed|forgot|overlooked|failed|broke|deleted|lost|caused|misconfigured)\b/i
];

// [what the answer admits, what the resume claims that it contradicts]
const CONTRADICTS = [
  [/\b(?:data (?:was |got )?lost|lost (?:\w+ ){0,3}data|data loss|missed (?:\w+ ){0,4}(?:data|migration)|(?:data )?migration (?:step|error))/i, /\b(?:zero|no|without(?: any)?) data loss\b/i, 'data loss'],
  [/\b(?:downtime|outage|took (?:\w+ ){0,3}down)\b/i, /\b(?:zero|no|without(?: any)?) (?:unplanned )?downtime\b/i, 'downtime'],
  [/\b(?:made|caused|introduced) (?:a|an|some) (?:serious |major )?(?:error|mistake|bug)s?\b/i, /\b(?:zero|no) (?:errors?|mistakes?|defects?)\b|\berror-free\b/i, 'errors'],
  [/\b(?:missed|failed|breached) (?:\w+ ){0,2}(?:deadline|SLA)s?\b/i, /\b(?:100% )?(?:SLA|on-time)\b[^.]{0,30}(?:met|compliance|adherence)|\bmet (?:all )?(?:SLAs?|deadlines)\b/i, 'missed deadlines']
];

const PLAIN = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9%.+ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const numbersIn = (s) => (String(s).match(/\d[\d,]*(?:\.\d+)?%?\+?/g) || []).map(n => n.replace(/[,+]/g, '').replace(/\.$/, ''));
const sentences = (s) => String(s).replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z"'(])/).map(x => x.trim()).filter(Boolean);
const clip = (s, n = 160) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
// A person: "named Priya", "my manager Dan", "Dr. Lee".
const PERSON = /\b(?:named|called|my (?:manager|supervisor|coworker|colleague|teammate|boss|lead|director)|(?:Mr|Ms|Mrs|Dr)\.?)\s+([A-Z][a-z]{2,})\b/g;

function essayProblems({ label = '', value = '', known = '' }) {
  const text = String(value || '').trim();
  if (text.length < MIN_LEN) return [];
  const out = [], plainKnown = PLAIN(known), knownNums = new Set(numbersIn(known));
  const flag = (sentence, why) => out.push({ field: label, found: clip(sentence), expected: '', why: `${label}: ${why}: "${clip(sentence, 110)}"` });
  for (const s of sentences(text)) {
    if (plainKnown.includes(PLAIN(s))) continue;        // the candidate's own words (answer bank, resume)
    const hit = ANECDOTE.find(re => re.test(s));
    if (hit) { flag(s, 'reads like an invented anecdote'); continue; }
    const claim = s.replace(/\b(?:zero|no|without(?: any)?)\s+(?:unplanned\s+)?(?:data loss|downtime|outages?|errors?|mistakes?)/gi, '');   // "zero data loss" is not an admission
    const c = CONTRADICTS.find(([a, f]) => a.test(claim) && f.test(known));
    if (c) { flag(s, `contradicts your resume (${c[2]})`); continue; }
    const num = numbersIn(s).find(n => !knownNums.has(n) && !(n.length === 1 && Number(n) <= 3));
    if (num) { flag(s, `the number ${num} is not in your profile or resume`); continue; }
    const name = [...s.matchAll(PERSON)].map(m => m[1]).find(n => !plainKnown.includes(n.toLowerCase()));
    if (name) flag(s, `the name ${name} is not in your profile or resume`);
  }
  return out;
}

module.exports = { essayProblems, MIN_LEN };
