// aggregators.js — job lists that point at other companies' own application forms:
// Getro VC boards, a16z, Y Combinator, Built In. Each parser is pure (page text in, rows out);
// each fetcher takes the fetch function, so tests run offline. Every row is
// { company, title, location, url, remote?, pay?, posted? } where url is the posting (or a redirect to it).

const HEADERS = { 'user-agent': 'Mozilla/5.0 (Macintosh)' };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const unescapeHtml = (s) => String(s || '').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function getText(url, fetchImpl, init = {}) {
  const res = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(20000), ...init });
  if (!res.ok) throw new Error(String(res.status));
  return res.text();
}

// Getro (jobs.<vc>.com): __NEXT_DATA__ → props.pageProps.initialState.jobs.found
function parseGetro(html) {
  const m = /__NEXT_DATA__[^>]*>(.*?)<\/script>/s.exec(String(html));
  if (!m) return [];
  let found;
  try { found = JSON.parse(m[1]).props.pageProps.initialState.jobs.found; } catch (_) { return []; }
  return (found || []).filter(j => j && j.url && j.title).map(j => ({
    company: (j.organization && j.organization.name) || '', title: j.title, location: (j.searchableLocations || []).slice(0, 3).join('; '),
    remote: /remote/i.test(j.workMode || ''), url: j.url, posted: j.createdAt,
    pay: j.compensationAmountMinCents ? { min: j.compensationAmountMinCents / 100, max: (j.compensationAmountMaxCents || j.compensationAmountMinCents) / 100, interval: 'year' } : null }));
}

// a16z (jobs.a16z.com): the page embeds "initialData":{"jobs":[…]}
function parseA16z(html) {
  const t = String(html).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  const i = t.indexOf('"initialData":');
  if (i < 0) return { jobs: [], total: 0 };
  let d;
  try { d = JSON.parse(sliceJson(t, t.indexOf('{', i))); } catch (_) { return { jobs: [], total: 0 }; }
  const jobs = (d.jobs || []).filter(j => j && j.apply_url && j.title).map(j => ({
    company: j.company_name || (j.company && j.company.name) || '', title: j.title, location: j.location || '', remote: !!j.remote, url: j.apply_url, posted: j.published_at }));
  return { jobs, total: d.total || jobs.length };
}
// The balanced {...} starting at `at` (string-aware).
function sliceJson(t, at) {
  let depth = 0, inStr = false;
  for (let i = at; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) return t.slice(at, i + 1);
  }
  throw new Error('unbalanced');
}

// Y Combinator (ycombinator.com/jobs/role/<role>): the Inertia data-page JSON. Apply goes through workatastartup.com (a sign-in),
// so these rows carry the company name and are resolved to a company board by name (startups.js).
function parseYc(html) {
  const m = /data-page="([^"]*)"/.exec(String(html));
  if (!m) return [];
  let props;
  try { props = JSON.parse(unescapeHtml(m[1])).props; } catch (_) { return []; }
  return (props.jobPostings || []).filter(j => j && j.title).map(j => ({
    company: j.companyName || (/companies\/([^/]+)/.exec(j.companyUrl || j.url || '') || [])[1] || '', title: j.title, location: j.location || '', remote: /remote/i.test(j.location || ''),
    url: /^\//.test(j.url || '') ? 'https://www.ycombinator.com' + j.url : j.url || '', pay: null, ycApply: j.applyUrl }));
}

// Built In (builtin.com/jobs?search=…): job cards; the apply link is <job url>?handler=ApplyRedirect.
function parseBuiltIn(html) {
  const out = [];
  for (const c of String(html).split('data-id="job-card"').slice(1)) {
    const co = /data-id="company-title"[^>]*><span>([^<]*)/.exec(c), t = /data-id="job-card-title" data-alias="([^"]*)"[^>]*>([^<]*)/.exec(c);
    if (!t) continue;
    const locs = [...c.matchAll(/text-truncate&#x27;&gt;([^&]*)&lt;/g)].map(x => unescapeHtml(x[1]));
    const loc = locs.length ? locs.join(' ; ') : unescapeHtml((/fa-location-dot.*?<span[^>]*>([^<]*)/s.exec(c) || [])[1] || '').trim();
    out.push({ company: unescapeHtml(co ? co[1] : ''), title: unescapeHtml(t[2]), location: loc, remote: /remote/i.test(loc), url: 'https://builtin.com' + t[1] });
  }
  return out;
}

// Built In's apply redirect → the company's own form (or '').
async function builtInApplyUrl(postingUrl, fetchImpl) {
  try {
    const res = await fetchImpl(postingUrl + '?handler=ApplyRedirect', { redirect: 'manual', headers: HEADERS, signal: AbortSignal.timeout(15000) });
    return res.headers.get('location') || '';
  } catch (_) { return ''; }
}

const GETRO_HOSTS = ['jobs.accel.com', 'jobs.generalcatalyst.com', 'jobs.khoslaventures.com', 'jobs.insightpartners.com', 'jobs.8vc.com', 'jobs.dcvc.com'];

async function fetchGetro(host, query, fetchImpl, pages = 2) {
  const out = [];
  for (let p = 1; p <= pages; p++) {
    let rows;
    try { rows = parseGetro(await getText(`https://${host}/jobs?q=${encodeURIComponent(query)}&page=${p}`, fetchImpl)); } catch (_) { break; }
    out.push(...rows);
    if (rows.length < 20) break;
    await sleep(250);
  }
  return out;
}
async function fetchA16z(query, fetchImpl, pages = 2) {
  const out = [];
  for (let p = 1; p <= pages; p++) {
    try {
      const r = parseA16z(await getText(`https://jobs.a16z.com/jobs?q=${encodeURIComponent(query)}&page=${p}`, fetchImpl));
      out.push(...r.jobs);
      if (r.jobs.length < 20) break;
    } catch (_) { break; }
    await sleep(250);
  }
  return out;
}
const fetchYc = async (role, fetchImpl) => { try { return parseYc(await getText('https://www.ycombinator.com/jobs/role/' + encodeURIComponent(role), fetchImpl)); } catch (_) { return []; } };
async function fetchBuiltIn(query, fetchImpl, pages = 2) {
  const out = [];
  for (let p = 1; p <= pages; p++) {
    try { out.push(...parseBuiltIn(await getText('https://builtin.com/jobs?search=' + encodeURIComponent(query) + (p > 1 ? '&page=' + p : ''), fetchImpl))); } catch (_) { break; }
    await sleep(300);
  }
  return out;
}

module.exports = { parseGetro, parseA16z, parseYc, parseBuiltIn, builtInApplyUrl, fetchGetro, fetchA16z, fetchYc, fetchBuiltIn, GETRO_HOSTS, sliceJson, unescapeHtml };
