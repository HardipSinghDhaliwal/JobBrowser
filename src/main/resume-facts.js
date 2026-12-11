// resume-facts.js — what the person's own resume says, read without any AI: their current job
// (employer, title, place), their jobs with dates, and their total years of experience.
// Pure. Works on LaTeX or plain text. Used so "Current company / location" answers come from the
// resume's job marked Present (not a stale profile field) and so essays can't claim more years than exist.
//
//   plain(tex)            → text lines (LaTeX commands unwrapped)
//   jobs(text)            → [{ company, title, location, s, e, current, raw }]  (s, e in months since year 0)
//   currentJob(text)      → the most recent job marked Present / Current, or null
//   yearsOfExperience(text, now) → years covered by the dated jobs (union, so overlaps count once)
//   overlay(profile)      → fields to lay over the profile before filling: { currentCompany, currentTitle, location }

const { rangeOf } = require('./resume-dates');

const TITLE = /\b(engineer|analyst|technician|specialist|manager|coordinator|administrator|developer|associate|assistant|intern|director|lead|consultant|agent|representative|dispatcher|support|officer|architect|scientist|designer|clerk|supervisor|advisor|researcher|teacher|nurse|driver|operator|tech|admin|owner|founder|president|head|generalist|programmer|tutor|cashier)\b/i;
const PLACE = /,\s*[A-Z]{2}\b|^remote\b|\bremote$/i;

// LaTeX → lines. \hfill and \quad\textbar\quad become " | "; \resumeSubheading{a}{b}{c}{d} → "a | b | c | d".
function plain(tex) {
  let s = String(tex || '').replace(/\r/g, '');
  const body = s.indexOf('\\begin{document}');
  if (body >= 0) s = s.slice(body);
  s = s.split('\n').map(l => l.replace(/(^|[^\\])%.*$/, '$1')).join('\n');
  s = s.replace(/\\(?:resumeSubheading|resumeSubSubheading|cventry|cvitem|resumeProjectHeading)\s*((?:\{[^{}]*\}\s*){2,6})/g, (_m, args) => '\n' + [...args.matchAll(/\{([^{}]*)\}/g)].map(x => x[1]).join(' | ') + '\n');
  s = s.replace(/\\hfill|\\quad\s*\\textbar\s*\\quad|\\textbar|\\qquad/g, ' | ').replace(/\\\\(\[[^\]]*\])?/g, '\n').replace(/\\(?:item|par)\b/g, '\n• ');
  s = s.replace(/\\(?:href)\{[^{}]*\}\{([^{}]*)\}/g, '$1').replace(/\\&/g, '&').replace(/\\%/g, '%').replace(/\\\$/g, '$').replace(/\\_/g, '_').replace(/~/g, ' ').replace(/---?/g, '–');
  for (let i = 0; i < 4; i++) s = s.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?\{([^{}]*)\}/g, '$1');
  s = s.replace(/\\[a-zA-Z]+\*?/g, ' ').replace(/[{}]/g, '');
  return s.split('\n').map(l => l.replace(/[ \t]+/g, ' ').replace(/(\|\s*){2,}/g, '| ').trim()).filter(Boolean);
}

const monthsNow = (now) => now.getFullYear() * 12 + now.getMonth();

// The text between the Experience section header and the next section (the whole text when there is none).
function experience(lines) {
  const at = lines.findIndex(l => /^(professional |work |relevant )?(experience|employment)( history)?$/i.test(l.replace(/\|.*$/, '').trim()));
  if (at < 0) return lines;
  const end = lines.findIndex((l, i) => i > at && /^(education|projects?|skills|technical skills|certifications?|publications|awards|summary|volunteer|references)\b/i.test(l) && l.length < 40);
  return lines.slice(at + 1, end < 0 ? undefined : end);
}

function jobs(text, now = new Date()) {
  const lines = experience(plain(text)), out = [];
  lines.forEach((l, i) => {
    if (l.startsWith('•')) return;
    const r = rangeOf(l.replace(/\|/g, ' '));
    if (!r) return;
    const near = (j) => (lines[j] && !lines[j].startsWith('•') && !rangeOf(lines[j].replace(/\|/g, ' ')) ? lines[j].split('|').map(x => x.trim()).filter(Boolean) : []);
    const own = l.split('|').map(x => x.replace(/((?:[A-Za-z]{3,9}\.?\s+|\d{1,2}\/)\d{4})\s*(?:-|–|—|to)\s*(Present|Current|Now|(?:[A-Za-z]{3,9}\.?\s+|\d{1,2}\/)\d{4})/i, '').trim()).filter(Boolean);
    const parts = [...own, ...near(i + 1)];
    if (!own.length) parts.push(...near(i - 1));
    const title = parts.find(p => TITLE.test(p) && !PLACE.test(p)) || '';
    const location = parts.find(p => PLACE.test(p) && p !== title) || '';
    const company = parts.find(p => p !== title && p !== location && !/^[•–-]/.test(p)) || '';
    const e = r.e == null ? monthsNow(now) : r.e;
    if (company || title) out.push({ company, title, location, s: r.s, e, current: r.e == null, raw: l });
  });
  return out;
}

const currentJob = (text, now) => jobs(text, now).filter(j => j.current).sort((a, b) => b.s - a.s)[0] || null;

function yearsOfExperience(text, now = new Date()) {
  const spans = jobs(text, now).map(j => [j.s, Math.max(j.s, j.e) + 1]).sort((a, b) => a[0] - b[0]);
  let total = 0, cur = null;
  for (const [s, e] of spans) { if (cur && s <= cur[1]) cur[1] = Math.max(cur[1], e); else { if (cur) total += cur[1] - cur[0]; cur = [s, e]; } }
  if (cur) total += cur[1] - cur[0];
  return Math.round(total / 12 * 10) / 10;
}

// What to lay over the saved profile: the resume's current job, and the profile's own city and state as the location.
function overlay(profile = {}, now) {
  const out = {}, cj = currentJob(String(profile.baseResumeTex || '') || String(profile.resumeFacts || ''), now) || currentJob(String(profile.resumeFacts || ''), now);
  if (cj && cj.company) { out.currentCompany = cj.company; if (cj.title) out.currentTitle = cj.title; }
  const city = String(profile.city || '').trim(), st = String(profile.state || '').trim();
  if (city && st) out.location = `${city}, ${st}`;
  else if (!profile.location && cj && cj.location) out.location = cj.location;
  return out;
}

module.exports = { plain, jobs, currentJob, yearsOfExperience, overlay };
