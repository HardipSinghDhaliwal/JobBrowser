// autopilot-settings.js — the Autopilot settings: defaults, the one place values are checked and typed,
// and how they become the cfg that finder.fits / screen.js read. Shared by autopilot.js (Save button,
// autopilot-settings.json) and assistant.js (accepted changes), so both store the same types.

const os = require('os');
const path = require('path');
const { DEFAULT_SPAM } = require('./screen');

const AREAS = [];   // no default places: the user chooses (empty = anywhere)
const DEFAULTS = { currentCompany: '', currentTitle: '', gpa: '', raceDetail: '', pronouns: '', naturalBorn: true, minHourly: 30,
  batchSize: 30, areas: AREAS.join(', '), remoteOk: true, autoSubmit: false, submitMode: 'stop', boards: '', sources: 'greenhouse,ashby,lever,workable,smartrecruiters',
  // Screening (screen.js): skip postings that ask for more years / shorter contracts / part-time / a language you don't speak / spam companies.
  maxYearsAsked: 5, minContractMonths: 12, allowPartTime: false, languages: 'English', spam: '', appliedFiles: '',
  // Target titles (comma list, empty = the built-in IT / support list) and titles to avoid; they steer every source, the Startups lists too.
  titles: '', excludeTitles: '', startupLists: true,   // sources: add 'startups' for the curated startup boards + VC / YC / Built In lists
  tailorResume: true, tailorWithAI: false,   // a resume tailored to each job (tailor-resume.js); AI only if switched on
  coverLetterFile: true,   // write a cover letter PDF when a form needs one uploaded
  pageHelper: true,   // Claude works pages the filler is stuck on (pagehelper.js)
  onsiteDays: 0   // set by the assistant; nothing reads it yet
};

// What to do after filling: 'stop' (leave it Ready), 'review' (submit only when the Review gate passes), 'auto' (submit).
// A stored autoSubmit: true with no submitMode means 'auto', so settings saved before submitMode keep working.
const SUBMIT_MODES = ['stop', 'review', 'auto'];
const submitModeOf = (s) => (s && SUBMIT_MODES.includes(s.submitMode) ? s.submitMode : s && s.autoSubmit ? 'auto' : 'stop');

// One value, typed like its default. Blank numbers fall back to the default.
function coerce(key, v) {
  const d = DEFAULTS[key];
  if (key === 'submitMode') return SUBMIT_MODES.includes(v) ? v : 'stop';
  if (typeof d === 'number') return v === '' || v == null ? d : Math.max(0, Number(v) || 0);
  if (typeof d === 'boolean') return typeof v === 'string' ? /^(true|yes|on|1)$/i.test(v) : !!v;
  return String(v == null ? '' : v).slice(0, 20000);
}
// Only known keys, typed.
const pick = (o) => {
  const out = Object.fromEntries(Object.entries(o || {}).filter(([k]) => k in DEFAULTS).map(([k, v]) => [k, coerce(k, v)]));
  if ('submitMode' in out) out.autoSubmit = out.submitMode === 'auto';   // keep the old boolean in step
  else if ('autoSubmit' in out) out.submitMode = out.autoSubmit ? 'auto' : 'stop';
  return out;
};

const list = (s) => String(s || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean);
const expandHome = (p) => (p === '~' ? os.homedir() : /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(2)) : p);
const appliedPaths = (s) => list(s).map(expandHome);

// What finder.fits / screen() read (plus the finder's own location, pay and source keys).
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// "IT support, help desk" → /\b(IT\s+support|help\s+desk)\b/i source, or '' for none.
const titleRegex = (terms) => { const t = list(terms).map(x => esc(x).replace(/\s+/g, '\\s+')); return t.length ? `\\b(${t.join('|')})\\b` : ''; };

// With the person's own titles the built-in IT avoid list no longer applies: only their avoid list plus seniority words (unless they asked for those).
const excludeOf = (s) => (!list(s.titles).length && !list(s.excludeTitles).length ? undefined
  : [titleRegex(s.excludeTitles), /senior|\bsr\b|staff|principal|director|head of|intern/i.test(s.titles || '') ? '' : NOPE_SENIOR].filter(Boolean).join('|'));

function screenPrefs(s) {
  return {
    include: titleRegex(s.titles) || undefined,
    exclude: excludeOf(s), queries: list(s.titles), startupLists: s.startupLists !== false, minHourly: s.minHourly, maxYearsAsked: s.maxYearsAsked, minContractMonths: s.minContractMonths, allowPartTime: !!s.allowPartTime,
    languages: list(s.languages), spam: [...DEFAULT_SPAM, ...list(s.spam)] };
}

// Seniority words always kept out, whatever the person's own avoid list says.
const NOPE_SENIOR = '\\b(Senior|Sr\\.?|Staff|Principal|Director|Head of|Intern(ship)?)\\b';

module.exports = { titleRegex, DEFAULTS, AREAS, SUBMIT_MODES, submitModeOf, coerce, pick, list, appliedPaths, screenPrefs };
