// applications.js — "which jobs did I apply to, and which resume did I send?"
//
// Merges three local sources, read-only, at run time (nothing personal is stored in this repo):
//   1. the applications log, a markdown table (same location rule as scripts/claude/applied.js:
//      $JOB_APPLICATIONS_LOG, else the Claude memory log, else <userData>/job-applications-log.md)
//   2. the job-apply queue, queue.jsonl in $JOBAPPLY_WORK (default ~/Documents/JobApply/work)
//   3. the tailored resumes folder ($JOB_RESUMES_DIR, default ~/Documents/Resumes/tailored):
//      upload/<Company>_<Title>/<name>.pdf and <anything>_Resume_<Company>_<Title>.pdf
// A log row is matched to a queue job by company + title (dedupe.js rules) and to a resume by the
// queue's own `upload` path first, then by the job slug (prep-lib's jobSlug). No match → no
// resume; nothing is guessed. The saved job description (and, failing a queue URL, the posting URL)
// comes from the queue, else from the JD folder by id or by strict company + title (applications-jd.js).

const fs = require('fs');
const os = require('os');
const path = require('path');
const dedupe = require('./dedupe');
const jdLib = require('./applications-jd');

const safeSlug = (s) => String(s || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
const jobSlug = (company, title) => (safeSlug(company) + '_' + safeSlug(title)).slice(0, 80).replace(/_$/, '');

function locations(env = process.env, home = os.homedir(), fsImpl = fs, userData = '') {
  const claudeLog = path.join(home, '.claude/projects', '-' + home.slice(1).replace(/\//g, '-'), 'memory/job-applications-log.md');
  const log = env.JOB_APPLICATIONS_LOG
    || (fsImpl.existsSync(claudeLog) ? claudeLog : path.join(userData || path.join(home, 'Library/Application Support/jobbrowser'), 'job-applications-log.md'));
  const work = env.JOBAPPLY_WORK || path.join(home, 'Documents/JobApply/work');
  return { log, queue: env.QUEUE_FILE || path.join(work, 'queue.jsonl'), jd: path.join(work, 'jd'),
    resumes: env.JOB_RESUMES_DIR || path.join(home, 'Documents/Resumes/tailored') };
}

// "| 2026-12-14 | Company (LinkedIn) | Title, Place ($pay) | Source | notes |" → rows (MISTAKE rows skipped).
function parseRows(md) {
  const out = [];
  for (const l of String(md || '').split('\n')) {
    const m = /^\|\s*(20\d\d-\d\d-\d\d)\s*\|(.*)\|\s*$/.exec(l);
    if (!m) continue;
    const c = m[2].split('|').map(s => s.trim());
    if (c.length < 2 || /MISTAKE/.test(c[0])) continue;
    out.push({ date: m[1], company: c[0], title: c[1], source: c[2] || '', notes: c.slice(3).join(' | ') });
  }
  return out;
}

function parseQueue(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    if (!l.trim()) continue;
    try { const j = JSON.parse(l); if (j && typeof j === 'object' && j.company) out.push(j); } catch (_) { /* bad line */ }
  }
  return out;
}

const linkedinUrl = (j) => j.linkedinUrl || (/^\d{6,}$/.test(String(j.id || '')) ? `https://www.linkedin.com/jobs/view/${j.id}/` : '');
const cleanCompany = (c) => String(c || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
const shortTitle = (t) => String(t || '').split(/[,(]/)[0].trim();

// The resume files on disk for a job, best first; `ls(dir)` lists names (missing dir → []).
function findResume({ job, row, dirs, ls, exists }) {
  if (job && job.upload && exists(job.upload)) return job.upload;
  const names = [[job && job.company, job && job.title], [row && row.company, row && row.title], [cleanCompany(row && row.company), shortTitle(row && row.title)],
    [cleanCompany(job && job.company), shortTitle(job && job.title)]].filter(([c, t]) => c && t);
  const slugs = [...new Set(names.map(([c, t]) => jobSlug(c, t)))];
  const up = path.join(dirs.resumes, 'upload');
  for (const s of slugs) {
    const dir = ls(up).find(d => d.toLowerCase() === s.toLowerCase());
    if (!dir) continue;
    const pdf = ls(path.join(up, dir)).find(f => /\.pdf$/i.test(f));
    if (pdf) return path.join(up, dir, pdf);
  }
  const old = ls(dirs.resumes).filter(f => /_Resume_.+\.pdf$/i.test(f));
  for (const s of slugs) {
    const f = old.find(n => n.slice(0, -4).toLowerCase().endsWith('_resume_' + s.toLowerCase()));
    if (f) return path.join(dirs.resumes, f);
  }
  const fuzzy = fuzzyPick(old.map(f => [f.slice(0, -4).replace(/^.*?_Resume_/i, ''), f]), names);
  if (fuzzy) return path.join(dirs.resumes, fuzzy);
  if (job && job.pdf && exists(job.pdf)) return job.pdf;
  return '';
}

// Older resumes were named by hand ("Kinseys_Endpoint_and_IT_Support_Specialist"): the file's words must start
// with the company's words, and its title words must be a start of the job's title words (or the reverse).
const words = (s) => dedupe.norm(String(s || '').replace(/['\u2019]/g, '')).split(' ').filter(w => w && w !== 'and');
function fuzzyPick(files, names) {
  let best = null, bestLen = 0;
  for (const [c, t] of names) {
    const cw = words(c), tw = words(shortTitle(t));
    if (!cw.length || !tw.length) continue;
    for (const [slug, file] of files) {
      const fw = words(slug.replace(/_/g, ' '));
      if (cw.some((w, i) => fw[i] !== w)) continue;
      const ft = fw.slice(cw.length), n = Math.min(ft.length, tw.length);
      if (n < 2 || ft.slice(0, n).some((w, i) => w !== tw[i]) || n <= bestLen) continue;
      best = file; bestLen = n;
    }
  }
  return best;
}

// → entries, newest first: { id, date, company, title, source, status, notes, location, pay, ats, jobUrl, resume, jd }
function build({ rows, queue, dirs, fsImpl = fs, jdItems = [] }) {
  const exists = (p) => { try { return !!p && fsImpl.existsSync(p); } catch (_) { return false; } };
  const ls = (d) => { try { return fsImpl.readdirSync(d); } catch (_) { return []; } };
  const used = new Set();
  const rank = (j) => (j.status === 'applied' ? 4 : 0) + (j.upload ? 2 : 0) + (j.pdf ? 1 : 0);
  const entries = rows.map((r) => {
    const hits = queue.filter(j => dedupe.sameCompany(j.company, r.company) && dedupe.sameTitle(j.title, r.title)).sort((a, b) => rank(b) - rank(a));
    const job = hits[0];
    if (job) used.add(job);
    return fill({ date: r.date, company: r.company, title: r.title, source: r.source, notes: r.notes, status: job && job.status === 'applied' ? 'applied' : 'logged' }, job, r);
  });
  for (const j of queue) {
    if (j.status !== 'applied' || used.has(j)) continue;   // applied through the queue but not (yet) in the log
    entries.push(fill({ date: String(j.markedAt || j.preparedAt || '').slice(0, 10), company: j.company, title: j.title, source: j.route === 'easy' ? 'LinkedIn Easy Apply' : (j.ats || ''), notes: j.note || '', status: 'applied' }, j, null));
  }
  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  entries.forEach((e, i) => { e.id = i; });
  return entries;

  function fill(e, job, row) {
    let jd = job && exists(job.jd) ? job.jd : '';
    let item = jd ? jdItems.find(i => i.file === jd) : null;
    if (!jd && jdItems.length) {
      item = (job && /^\d{6,}$/.test(String(job.id || '')) && jdItems.find(i => i.id === String(job.id)))
        || jdLib.matchJd(jdItems, { company: cleanCompany(e.company), title: e.title, date: e.date })
        || (job && jdLib.matchJd(jdItems, { company: cleanCompany(job.company), title: job.title, date: e.date })) || null;
      jd = item ? item.file : '';
    }
    const jobUrl = (job ? linkedinUrl(job) || job.applyUrl || '' : '') || (item ? item.url : '');
    return { ...e, location: (job && job.location) || '', pay: (job && job.pay) || '', ats: (job && job.ats) || '',
      jobUrl, jd, resume: findResume({ job, row: row || e, dirs, ls, exists }) };
  }
}

// Every word of the query must appear somewhere in the entry (company, title, location, date, ATS/source, status, notes).
function search(entries, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter((e) => {
    const hay = [e.date, e.company, e.title, e.location, e.pay, e.source, e.ats, e.status, e.notes].join(' ').toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

function makeApplications({ env = process.env, home = os.homedir(), userData = '', fsImpl = fs } = {}) {
  let entries = [];
  const jdIndex = jdLib.makeJdIndex({ fsImpl });
  const dirs = () => locations(env, home, fsImpl, userData);
  const read = (p) => { try { return fsImpl.readFileSync(p, 'utf8'); } catch (_) { return ''; } };
  return {
    // Re-reads the files each time: they change while the app runs.
    load() {
      const d = dirs();
      entries = build({ rows: parseRows(read(d.log)), queue: parseQueue(read(d.queue)), dirs: d, fsImpl, jdItems: jdIndex(d.jd) });
      return entries;
    },
    search(query, limit = 200) { return search(this.load(), query).slice(0, limit); },
    get: (id) => entries[id],
    // The saved job description of an entry, cleaned up for reading ('' when there is none).
    jdText(e) { return e && e.jd ? jdLib.trimJd(path.basename(e.jd), read(e.jd)) : ''; },
    dirs
  };
}

module.exports = { safeSlug, jobSlug, locations, parseRows, parseQueue, findResume, build, search, makeApplications, linkedinUrl };
