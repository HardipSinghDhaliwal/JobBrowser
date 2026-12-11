// dedupe.js — "have I already applied here?", ported from scripts/claude/applied.js.
//
// Company names are normalized (parentheticals, Inc/LLC/Corp/Co/The/USA dropped) and compared by
// whole words, so "Cisco" is not "Community Youth Center of San Francisco". Two names that start
// with the same two words are the same company ("... of San Francisco (CYC)" ~ "... of SF").
// A job is the SAME JOB when the company matches and one title contains the other; otherwise it is
// only the same company. External applied lists (the Claude memory log, a "company | title" file)
// are parsed here too; callers pass the paths, nothing is hard-coded.

const fs = require('fs');

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\([^)]*\)/g, ' ').replace(/\b(inc|llc|ltd|corp(oration)?|co|the|usa)\b\.?/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').trim();

const head2 = (s) => s.split(' ').slice(0, 2).join(' ');
const has = (a, b) => (' ' + a + ' ').includes(' ' + b + ' ');

function sameCompany(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  return has(x, y) || has(y, x) || (x.split(' ').length > 1 && y.split(' ').length > 1 && head2(x) === head2(y));
}

// Titles match when equal or one contains the other (a short title must be at least 8 characters to count as contained).
function sameTitle(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.length >= 8 && l.includes(s);
}

// Two postings or history entries ({ company, title, url }) are the same job.
const sameJob = (a, b) => !!a && !!b && ((!!a.url && a.url === b.url) || (sameCompany(a.company, b.company) && sameTitle(a.title, b.title)));

// → entries of `applied` ({ company, title }) at the same company, each flagged sameJob.
function check(applied, company, title) {
  return (applied || []).filter(a => sameCompany(a.company, company))
    .map(a => ({ ...a, sameJob: !!title && !!a.title && sameTitle(a.title, title) }));
}

// → 'job' | 'company' | null
function status(applied, job) {
  const hits = check(applied, job.company, job.title);
  if (hits.some(h => h.sameJob) || (applied || []).some(a => a.url && a.url === job.url)) return 'job';
  return hits.length ? 'company' : null;
}

// "| 2026-12-02 | Company | Title | Source | notes |" rows of the applications log (rows marked MISTAKE are skipped).
function parseLog(md) {
  const out = [];
  for (const l of String(md || '').split('\n')) {
    const m = /^\|\s*20\d\d-\d\d-\d\d\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|/.exec(l);
    if (m && !/MISTAKE/.test(m[1])) out.push({ company: m[1], title: m[2], src: 'log' });
  }
  return out;
}

// "company | title" per line.
function parseLines(txt) {
  const out = [];
  for (const l of String(txt || '').split('\n')) {
    const i = l.indexOf('|');
    const company = (i < 0 ? l : l.slice(0, i)).trim();
    if (company && !company.startsWith('#')) out.push({ company, title: i < 0 ? '' : l.slice(i + 1).trim(), src: 'list' });
  }
  return out;
}

// sources: paths (.md = log table, anything else = "company | title" lines). Missing files are skipped.
function loadApplied(sources = [], fsImpl = fs) {
  const out = [];
  for (const p of [].concat(sources || []).filter(Boolean)) {
    try {
      const txt = fsImpl.readFileSync(p, 'utf8');
      out.push(...(/\.md$/i.test(p) ? parseLog(txt) : parseLines(txt)));
    } catch (_) { /* unreadable list: skip */ }
  }
  return out;
}

module.exports = { norm, sameCompany, sameTitle, sameJob, check, status, parseLog, parseLines, loadApplied };
