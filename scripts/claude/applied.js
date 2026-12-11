// node applied.js "<company>" ["<title>"] — has the person already applied? Checks the
// Claude memory log (Submitted table) and the Indeed Applied list cache (refresh with --refresh-indeed).
const fs = require('fs'), os = require('os'), path = require('path');
const CLAUDE_LOG = path.join(os.homedir(), '.claude/projects', '-' + os.homedir().slice(1).replace(/\//g, '-'), 'memory/job-applications-log.md');
const LOG = process.env.JOB_APPLICATIONS_LOG || (fs.existsSync(CLAUDE_LOG) ? CLAUDE_LOG : path.join(os.homedir(), 'Library/Application Support/jobbrowser/job-applications-log.md'));
const CACHE = path.join(os.homedir(), 'Library/Application Support/jobbrowser/indeed-applied.txt');
const norm = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\b(inc|llc|ltd|corp(oration)?|co|the|usa)\b\.?/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
// Same company: one name contains the other, or both start with the same two words
// ("Community Youth Center of San Francisco (CYC)" ~ "Community Youth Center of SF").
const head2 = (s) => s.split(' ').slice(0, 2).join(' ');
const has = (a, b) => (' ' + a + ' ').includes(' ' + b + ' ');   // whole words: "francisco" is not "cisco"
const sameCo = (a, b) => a && b && (has(a, b) || has(b, a) || (a.split(' ').length > 1 && head2(a) === head2(b)));

function applied() {
  const out = [];
  if (fs.existsSync(LOG)) for (const l of fs.readFileSync(LOG, 'utf8').split('\n')) {
    const m = /^\| 20\d\d-\d\d-\d\d \| ([^|]+) \| ([^|]+) \|/.exec(l);
    if (m && !/MISTAKE/.test(m[1])) out.push({ company: m[1].trim(), title: m[2].trim(), src: 'log' });
  }
  if (fs.existsSync(CACHE)) for (const l of fs.readFileSync(CACHE, 'utf8').split('\n')) {
    const [company, title] = l.split(' | '); if (company) out.push({ company, title, src: 'indeed' });
  }
  return out;
}

// Indeed's Applied page text → "company | title" lines: title, "job description opens…", company.
function parseIndeed(text) {
  const L = text.split('\n'), rows = [];
  for (let i = 1; i < L.length - 1; i++) if (/job description opens/.test(L[i])) rows.push(`${L[i + 1].trim()} | ${L[i - 1].trim()}`);
  return [...new Set(rows)];
}

function check(company, title) {
  const c = norm(company), t = norm(title);
  return applied().filter(a => { const ac = norm(a.company); return sameCo(ac, c) && (!t || !a.title || norm(a.title).includes(t) || t.includes(norm(a.title)) || true); })
    .map(a => ({ ...a, sameTitle: !!t && (norm(a.title) === t || norm(a.title).includes(t) || t.includes(norm(a.title))) }));
}

module.exports = { applied, check, parseIndeed, CACHE };
if (require.main === module) {
  if (process.argv[2] === '--refresh-indeed') {
    const rows = parseIndeed(fs.readFileSync(process.argv[3], 'utf8'));
    fs.writeFileSync(CACHE, rows.join('\n') + '\n'); console.log('cached', rows.length);
  } else {
    const hits = check(process.argv[2], process.argv[3]);
    console.log(hits.length ? hits.map(h => `${h.sameTitle ? 'SAME JOB' : 'same company'} · ${h.company} · ${h.title} (${h.src})`).join('\n') : 'NEW');
  }
}
