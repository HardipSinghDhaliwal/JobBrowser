// applications-jd.js — saved job descriptions (the job-apply skill's work/jd folder) for the Applications panel.
//
// Each file is page text saved when a job was looked at. This module turns the folder into an index of
// { file, url, company, title, mtime } and matches an applications-log row to one file, strictly:
//   <digits>.txt                  LinkedIn job id → https://www.linkedin.com/jobs/view/<id>/ ; company and title are
//                                 the two lines after the "For Business" / "Reactivate Premium" nav block
//   greenhouse_<board>_<id>.txt   → https://job-boards.greenhouse.io/<board>/jobs/<id>, company = the board
//   anything else (wd_*, amazon_*) → URL only if a line near the top is a bare http(s) link; title = first line
// Files whose company/title cannot be read are indexed (so their URL still works by id) but never matched by name.

const path = require('path');
const dedupe = require('./dedupe');

const NAV_END = /^(reactivate premium.*|try premium.*|for business|premium|try for free.*)$/i;
const TAIL = /^(about the company|meet the hiring team|interested in working with us.*|looking for talent\??|company photos|people also viewed|similar jobs|english \(english\))$/i;
const FLUFF = /^(use ai to assess how you fit|get ai-powered advice.*|save|easy apply|apply|show more|show less)$/i;

const lines = (text) => String(text || '').split(/\r?\n/).map(s => s.trim());

// "4500505450.txt" → https://www.linkedin.com/jobs/view/4500505450/ ; greenhouse files likewise; else ''.
function urlFromName(name) {
  const base = path.basename(String(name || ''));
  let m = /^(\d{6,})\.txt$/i.exec(base);
  if (m) return `https://www.linkedin.com/jobs/view/${m[1]}/`;
  m = /^greenhouse_(.+)_(\d+)\.txt$/i.exec(base);
  if (m) return `https://job-boards.greenhouse.io/${m[1]}/jobs/${m[2]}`;
  return '';
}

// A bare posting link in the first lines of a non-LinkedIn file.
function urlFromText(text) {
  for (const l of lines(text).slice(0, 8)) if (/^https?:\/\/\S+$/i.test(l)) return l;
  return '';
}

// → { company, title } from a LinkedIn page-text file, or a "Company:" / "Title:" header; blanks when unknown.
function extractMeta(name, text) {
  const ls = lines(text);
  const base = path.basename(String(name || ''));
  const head = (key) => { const l = ls.slice(0, 15).find(x => new RegExp('^' + key + '\\s*:\\s*\\S', 'i').test(x)); return l ? l.replace(/^[^:]*:\s*/, '') : ''; };
  const hc = head('company'), ht = head('(?:job )?title');
  if (hc && ht) return { company: hc, title: ht };
  if (/^\d{6,}\.txt$/i.test(base)) {
    let end = -1;
    ls.slice(0, 45).forEach((l, i) => { if (NAV_END.test(l)) end = i; });
    if (end < 0) return { company: '', title: '' };
    const next = ls.slice(end + 1, end + 12).filter(Boolean);
    return { company: next[0] || '', title: next[1] || '' };
  }
  const g = /^greenhouse_(.+)_\d+\.txt$/i.exec(base);
  const first = (ls.find(Boolean) || '').split(/\s+\|\s+/)[0].trim();
  return { company: hc || (g ? g[1] : ''), title: ht || first };
}

// The job description as people should read it: LinkedIn nav boilerplate before the company/title block and
// the "About the company" / hiring-team / footer / language-list junk after the description are cut.
function trimJd(name, text) {
  let ls = lines(text);
  const linkedin = /^\d{6,}\.txt$/i.test(path.basename(String(name || '')));
  if (linkedin) {
    let end = -1;
    ls.slice(0, 45).forEach((l, i) => { if (NAV_END.test(l)) end = i; });
    if (end >= 0) ls = ls.slice(end + 1);
  }
  const tail = ls.findIndex((l, i) => i > 4 && TAIL.test(l));
  if (tail > 0) ls = ls.slice(0, tail);
  const out = [];
  ls.forEach((l, i) => {
    if (linkedin && i < 25 && FLUFF.test(l)) return;
    if (!l && !out.length) return;
    if (!l && !out[out.length - 1]) return;
    out.push(l);
  });
  while (out.length && !out[out.length - 1]) out.pop();
  return out.join('\n');
}

// dir → [{ file, name, id, url, company, title, mtime }]; cached until the directory changes.
function makeJdIndex({ fsImpl = require('fs') } = {}) {
  let cache = null;
  const stat = (p) => { try { return fsImpl.statSync(p); } catch (_) { return null; } };
  return function index(dir) {
    let names;
    try { names = fsImpl.readdirSync(dir).filter(n => /\.txt$/i.test(n)).sort(); } catch (_) { return []; }
    const st = stat(dir);
    const key = dir + '|' + names.length + '|' + (st ? st.mtimeMs : 0);
    if (cache && cache.key === key) return cache.items;
    const items = names.map((name) => {
      const file = path.join(dir, name);
      let text = '';
      try { text = fsImpl.readFileSync(file, 'utf8'); } catch (_) { /* unreadable */ }
      const fst = stat(file);
      const meta = extractMeta(name, text);
      return { file, name, id: (/^(\d{6,})\.txt$/i.exec(name) || [])[1] || '', url: urlFromName(name) || urlFromText(text),
        company: meta.company, title: meta.title, mtime: fst ? fst.mtimeMs : 0 };
    });
    cache = { key, items };
    return items;
  };
}

const squash = (s) => dedupe.norm(s).replace(/ /g, '');
function companyMatch(a, b) {
  const x = squash(a), y = squash(b);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x))) || dedupe.sameCompany(a, b);
}
const tokens = (s) => new Set(dedupe.norm(s).split(' ').filter(w => w.length > 1 && w !== 'and'));
function titleMatch(a, b) {
  const x = String(a || '').split(/[,(|]/)[0], y = String(b || '').split(/[,(|]/)[0];
  if (!dedupe.norm(x) || !dedupe.norm(y)) return false;
  if (dedupe.sameTitle(x, y)) return true;
  const tx = tokens(x), ty = tokens(y);
  const inter = [...tx].filter(w => ty.has(w)).length;
  return tx.size >= 2 && ty.size >= 2 && inter / Math.min(tx.size, ty.size) >= 0.8 && inter / Math.max(tx.size, ty.size) >= 0.6;
}

// → the best index item for { company, title, date } or null. Several hits: the file saved closest to
// (and not after) the log date wins; if all were saved later, the earliest of those.
function matchJd(items, { company, title, date }) {
  const hits = items.filter(it => it.company && it.title && companyMatch(it.company, company) && titleMatch(it.title, title));
  if (!hits.length) return null;
  const t = /^\d{4}-\d\d-\d\d/.test(String(date || '')) ? Date.parse(String(date).slice(0, 10) + 'T23:59:59Z') : NaN;
  if (Number.isNaN(t) || !hits.some(h => h.mtime)) return hits[0];
  const before = hits.filter(h => h.mtime <= t).sort((a, b) => b.mtime - a.mtime);
  return before[0] || hits.sort((a, b) => a.mtime - b.mtime)[0];
}

// The text copied by "Copy interview-prep prompt": generic, filled from one entry and its job description.
function interviewPrompt(e, jdText, resumePath) {
  const via = e.source || e.ats || 'an online application';
  return [`Help me prepare for an interview for ${e.title} at ${e.company}. I applied on ${e.date} via ${via}.`,
    '', 'Here is the job description:', '', jdText || '(no saved job description)', '',
    resumePath ? `My resume is at ${resumePath} (attached if you can read files); ask me to paste it if you cannot read it.`
      : 'Ask me to paste my resume so you can tailor your answers to it.',
    '', 'Give me:', '- likely interview questions, with suggested answers drawn from my real experience',
    '- what to research about the company before the interview', '- good questions for me to ask them'].join('\n');
}

module.exports = { interviewPrompt, urlFromName, urlFromText, extractMeta, trimJd, makeJdIndex, matchJd, companyMatch, titleMatch };
