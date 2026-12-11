// startups.js — the "Startups" source of Autopilot's finder.
//
// Finds company hiring boards worth reading: the shipped slug list (startup-boards.js) tried on Greenhouse,
// Ashby and Lever, plus the companies behind matching postings on VC job boards (Getro: Accel, General Catalyst,
// Khosla, Insight, 8VC, DCVC; a16z), Y Combinator and Built In. Links are resolved to the company's own
// application form (ats-url.js); a company on Greenhouse / Ashby / Lever becomes a board spec that finder.js
// reads in full (description, pay), anything else (Workday, iCIMS …) is kept as a single posting.
//   discover({ queries, fetchImpl, onProgress }) → { specs: ['greenhouse:x', …], singles: [job, …] }

const ats = require('./ats-url');
const agg = require('./aggregators');
const SLUGS = require('./startup-boards');

const DEFAULT_QUERIES = ['IT support', 'help desk', 'IT technician', 'desktop support', 'IT operations', 'service desk', 'technical support', 'systems administrator'];
const BOARD_SYSTEMS = ['greenhouse', 'ashby', 'lever'];
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The curated list × the three systems, plus the user's own slugs ("stripe" or "ashby:linear").
function listedSpecs(extra = []) {
  const out = new Set();
  for (const s of [...SLUGS, ...extra]) {
    const x = String(s).trim();
    if (!x) continue;
    if (x.includes(':')) out.add(x); else for (const a of BOARD_SYSTEMS) out.add(`${a}:${x}`);
  }
  return [...out];
}

// "Acme Robotics" → likely board slugs. Checked against the three systems' job lists by title.
const slugGuesses = (company) => {
  const base = String(company || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  return [...new Set([base.replace(/ /g, ''), base.replace(/ /g, '-'), base.split(' ')[0]])].filter(x => x.length >= 2);
};

// Rows without a direct form (YC, Built In without a redirect): find the company's board and the matching title.
async function resolveByCompany(row, fetchBoard, titleOk) {
  for (const slug of slugGuesses(row.company)) {
    for (const a of BOARD_SYSTEMS) {
      const jobs = await fetchBoard(`${a}:${slug}`).catch(() => []);
      if (jobs.some(j => titleOk(j.title, row.title))) return `${a}:${slug}`;
    }
  }
  return '';
}

const sameWords = (a, b) => {
  const w = (s) => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(x => x.length > 2);
  const x = w(a), y = new Set(w(b));
  return x.length > 0 && x.filter(t => y.has(t)).length / x.length >= 0.7;
};

async function discover({ queries = DEFAULT_QUERIES, extra = [], fetchImpl = fetch, fetchBoard, onProgress = () => {}, vc = true } = {}) {
  const specs = new Set(listedSpecs(extra)), singles = [], rows = [];
  if (vc) {
    const tasks = [
      ...agg.GETRO_HOSTS.flatMap(h => queries.slice(0, 4).map(q => () => agg.fetchGetro(h, q, fetchImpl))),
      ...queries.slice(0, 3).map(q => () => agg.fetchA16z(q, fetchImpl)),
      ...queries.slice(0, 4).map(q => () => agg.fetchYc(slugify(q), fetchImpl)),
      ...queries.slice(0, 3).map(q => () => agg.fetchBuiltIn(q, fetchImpl))
    ];
    let done = 0;
    for (let i = 0; i < tasks.length; i += 4) {
      for (const r of await Promise.all(tasks.slice(i, i + 4).map(t => t().catch(() => [])))) rows.push(...r);
      onProgress(done += Math.min(4, tasks.length - i), tasks.length);
    }
  }
  const seen = new Set(), unresolved = [];
  for (const r of rows) {
    const k = (r.company + '|' + r.title).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    let link = r.url;
    if (/^https:\/\/builtin\.com\/job\//.test(link)) link = (await agg.builtInApplyUrl(link, fetchImpl)) || '';
    const p = link ? ats.parse(link) : null;
    if (p) { specs.add(ats.spec(p)); continue; }
    if (link && /^https?:/.test(link) && !/ycombinator\.com|workatastartup\.com|builtin\.com/.test(link)) {
      singles.push({ id: `other:${slugify(r.company)}:${slugify(r.title)}`, ats: 'other', board: slugify(r.company), company: r.company, title: r.title, location: r.location + (r.remote && !/remote/i.test(r.location) ? ' Remote' : ''),
        url: link, applyUrl: link, pay: null, hourly: null, description: '' });
    } else if (r.company) unresolved.push(r);
  }
  if (fetchBoard) for (const r of unresolved.slice(0, 60)) { const s = await resolveByCompany(r, fetchBoard, sameWords); if (s) specs.add(s); }
  return { specs: [...specs], singles };
}

module.exports = { discover, listedSpecs, slugGuesses, resolveByCompany, sameWords, DEFAULT_QUERIES, slugify };
