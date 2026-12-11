// finder.js — live job postings from company hiring boards, filtered for the person.
//
// Reads the public job-board APIs of Greenhouse, Lever, Ashby, Workable and
// SmartRecruiters (only open
// postings are listed there, so nothing is stale), turns every posting into
// one shape, and keeps the ones that fit:
//   title   an IT / support role, not senior, manager, intern or unrelated
//   place   the person's area or remote in the US, not another country
//   pay     when the posting lists pay, at least the hourly floor (yearly ÷ 2080)
//   terms   not internal-only, not a short fixed-term contract or program
// Postings already in the history (same company and title, or same URL) are dropped.

const dedupe = require('./dedupe');
const { screen, DEFAULT_SPAM, spamRegex } = require('./screen');
const startups = require('./sources/startups');

const DEFAULT_BOARDS = [
  'greenhouse:stripe', 'greenhouse:verkada', 'greenhouse:intercom', 'greenhouse:newrelic', 'greenhouse:anthropic',
  'greenhouse:spacex', 'greenhouse:figma', 'greenhouse:flexport', 'greenhouse:oura', 'greenhouse:togetherai',
  'greenhouse:zoominfo', 'greenhouse:anaplan', 'greenhouse:bugcrowd', 'greenhouse:zuora', 'greenhouse:samsara',
  'greenhouse:twilio', 'greenhouse:neweratech', 'greenhouse:xai', 'greenhouse:airbnb', 'greenhouse:databricks',
  'greenhouse:discord', 'greenhouse:dropbox', 'greenhouse:lyft', 'greenhouse:pinterest', 'greenhouse:robinhood',
  'greenhouse:instacart', 'greenhouse:doordash', 'greenhouse:brex', 'greenhouse:gusto', 'greenhouse:asana',
  'greenhouse:okta', 'greenhouse:cloudflare', 'greenhouse:affirm', 'greenhouse:reddit', 'greenhouse:roblox',
  'greenhouse:coinbase', 'greenhouse:lattice', 'greenhouse:faire', 'greenhouse:elastic', 'greenhouse:mongodb',
  'greenhouse:pagerduty', 'greenhouse:checkr', 'greenhouse:thumbtack', 'greenhouse:udemy', 'greenhouse:duolingo',
  'greenhouse:yelp', 'greenhouse:box', 'greenhouse:benchling', 'greenhouse:10xgenomics', 'greenhouse:guardanthealth',
  'greenhouse:grail', 'greenhouse:color', 'greenhouse:calm', 'greenhouse:nuro', 'greenhouse:aurora',
  'greenhouse:anduril', 'greenhouse:scaleai', 'greenhouse:sofi', 'greenhouse:chime', 'greenhouse:carta',
  'greenhouse:airtable', 'greenhouse:webflow', 'greenhouse:retool', 'greenhouse:confluent', 'greenhouse:sentry',
  'greenhouse:gong', 'greenhouse:coursera', 'greenhouse:unity', 'greenhouse:eventbrite', 'greenhouse:block',
  'greenhouse:astranis', 'greenhouse:gitlab', 'greenhouse:alloy', 'greenhouse:mercury',
  'ashby:openai', 'ashby:notion', 'ashby:perplexity', 'ashby:replit', 'ashby:temporal', 'ashby:baseten',
  'ashby:watershed', 'ashby:cognition', 'ashby:plaid', 'ashby:applied', 'ashby:etched', 'ashby:exa', 'ashby:meter',
  'ashby:openrouter', 'ashby:outset', 'ashby:roboflow', 'ashby:ramp', 'ashby:linear', 'ashby:runway',
  'ashby:elevenlabs', 'ashby:deel', 'ashby:vanta', 'ashby:harvey', 'ashby:decagon', 'ashby:sierra', 'ashby:modal',
  'ashby:supabase', 'ashby:posthog', 'ashby:sfcompute', 'ashby:factory', 'ashby:onebrief', 'ashby:glean', 'ashby:writer', 'ashby:whatnot', 'ashby:livekit', 'ashby:sequoia',
  'lever:palantir', 'lever:matterport', 'lever:SimbeRobotics', 'lever:firstup',
  'workable:huggingface', 'workable:remote', 'workable:vimeo', 'smartrecruiters:Visa', 'smartrecruiters:ServiceNow', 'smartrecruiters:WesternDigital', 'smartrecruiters:BoschGroup'
];

// Every source Autopilot can use. Indeed and LinkedIn are searched in a tab (indeed.js / linkedin.js), the rest through their public APIs here.
const SOURCES = ['greenhouse', 'ashby', 'lever', 'workable', 'smartrecruiters', 'startups', 'indeed', 'linkedin'];

const FIT = /\b(IT|Information Technology|(Service|Operations|Field|Computer|Network|Deskside) Technician|Help ?desk|Desktop|Service Desk|End[- ]User|Workplace (Tech|Engineer|Support)|Deskside|Technical Support|IT Support|IT Operations|Systems? Administrator|Corporate Engineer|IT Engineer|IT Specialist|IT Technician|Support Engineer|Support Specialist|Support Technician|Data Center Tech)/i;
const NOPE = /\b(Senior|Sr\.?|Staff|Principal|Manager|Director|Lead|Head|Architect|Intern(ship)?|Security|Sales|Software Engineer|Data (Scientist|Engineer)|Product (Manager|Designer)|Designer|Marketing|Finance|Legal|Recruit|Account (Executive|Manager)|German|French|Spanish|Japanese|Mandarin|Korean|Billing|Customer Support|Customer Service|Customer Success|Internal Controls?|Audit(or)?|Compliance|Risk|Producer|Business Systems|Vendor|Sales Engineer|Solutions Engineer|Backend|Frontend|Full[- ]?Stack|Developer|Machine Learning|Research(er)?|Fire|Alarm|HVAC|Plumb(ing|er)?|Electrician|Mechanic|Installer|Elevator|Solar|Appliance|Automotive|Diesel|Maintenance|Pest|Roof(ing|er)?|Refrigeration|Boiler|Welder|Business Analyst)\b/i;
const ABROAD = /India|Ireland|United Kingdom|\bUK\b|London|Dublin|Colombia|Australia|Sydney|Canada|Toronto|Montreal|Germany|Berlin|Singapore|Japan|Tokyo|Brazil|Mexico|Poland|Israel|Netherlands|Amsterdam|France|Paris|Spain|Philippines|Manila|Argentina|EMEA|APAC|LATAM|Ontario|British Columbia|Quebec|Alberta|Vancouver/i;
const INTERNAL = /internal candidates only|appl(y|ied) with your [A-Za-z]+ email|current (SpaceX )?employees only|as an employee of [A-Za-z]+, it is expected/i;
const SHORT_TERM = /\b(winter|summer|spring|fall) 20\d\d\b|\binternship\b|\btemporary\b|\b([1-9]|1[01])[- ]month (contract|assignment|position)/i;

const STATE_NAMES = { CA: 'California', NY: 'New York', WA: 'Washington', TX: 'Texas', OR: 'Oregon', NV: 'Nevada', AZ: 'Arizona', CO: 'Colorado', MA: 'Massachusetts', IL: 'Illinois', FL: 'Florida', GA: 'Georgia', VA: 'Virginia', NC: 'North Carolina' };

const stripHtml = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const decode = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');

// Hourly pay from "$40 - $50 an hour", "$85,000 - $110,000", "$120K – $160K", or { min, max, interval }.
function payPerHour(p) {
  if (!p) return null;
  if (typeof p === 'object') {
    const lo = Number(p.min), hi = Number(p.max || p.min);
    if (!lo) return null;
    const mid = (lo + hi) / 2;
    return /hour/i.test(p.interval || '') ? mid : /year|annual/i.test(p.interval || '') || mid > 1000 ? mid / 2080 : mid;
  }
  const s = String(p).replace(/,/g, '');
  const m = /\$\s?(\d+(?:\.\d+)?)\s*(k)?\s*(?:[-–—to]+\s*\$?\s?(\d+(?:\.\d+)?)\s*(k)?)?/i.exec(s);
  if (!m) return null;
  let lo = Number(m[1]) * (m[2] ? 1000 : 1), hi = m[3] ? Number(m[3]) * (m[4] || m[2] ? 1000 : 1) : lo;
  if (hi < lo) hi = lo;
  const mid = (lo + hi) / 2;
  if (/hour|\/hr|per hr/i.test(s.slice(m.index, m.index + 80)) || mid < 300) return mid;
  return mid / 2080;
}

function normalize(ats, board, j) {
  if (ats === 'greenhouse') {
    const text = stripHtml(decode(j.content));
    const pay = (/\$\s?\d[\d,.]*\s*(?:k\b)?\s*[-–—]\s*\$?\s?\d[\d,.]*\s*(?:k\b)?[^.]{0,30}/i.exec(text) || [])[0] || null;
    return { id: `greenhouse:${board}:${j.id}`, ats, board, company: (j.company_name || board), title: j.title.trim(), location: (j.location && j.location.name) || '',
      url: j.absolute_url, applyUrl: `https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=${j.id}`, pay, hourly: payPerHour(pay), description: text.slice(0, 6000) };
  }
  if (ats === 'lever') {
    const text = String(j.descriptionPlain || '') + ' ' + (j.lists || []).map(l => l.text + ': ' + stripHtml(l.content)).join(' ');
    const sr = j.salaryRange || null;
    return { id: `lever:${board}:${j.id}`, ats, board, company: board, title: String(j.text).trim(), location: (j.categories && j.categories.location) || '',
      url: j.hostedUrl, applyUrl: j.hostedUrl + '/apply', pay: sr ? `$${sr.min}-$${sr.max} ${sr.interval || ''}` : null, hourly: payPerHour(sr), description: text.slice(0, 6000) };
  }
  if (ats === 'workable') {
    const loc = [j.city, j.state, j.country, j.telecommuting ? 'Remote' : ''].filter(Boolean).join(', ');
    return { id: `workable:${board}:${j.shortcode}`, ats, board, company: board, title: String(j.title).trim(), location: loc,
      url: j.url, applyUrl: String(j.url).replace(/\/?$/, '/apply/'), pay: null, hourly: null, description: stripHtml(j.description || '').slice(0, 6000) };
  }
  if (ats === 'smartrecruiters') {
    const l = j.location || {};
    const loc = [l.city, l.region, l.country === 'us' ? 'US' : l.country, l.remote ? 'Remote' : ''].filter(Boolean).join(', ');
    return { id: `smartrecruiters:${board}:${j.id}`, ats, board, company: (j.company && j.company.name) || board, title: String(j.name).trim(), location: loc,
      url: `https://jobs.smartrecruiters.com/${board}/${j.id}`, applyUrl: `https://jobs.smartrecruiters.com/oneclick-ui/company/${board}/publication/${j.uuid || j.id}`, pay: null, hourly: null, description: '' };
  }
  const comp = j.compensation && (j.compensation.compensationTierSummary || j.compensation.scrapeableCompensationSalarySummary);
  return { id: `ashby:${board}:${j.id}`, ats, board, company: board, title: String(j.title).trim(),
    location: [j.location, j.isRemote ? 'Remote' : ''].filter(Boolean).join(' '), url: j.jobUrl, applyUrl: j.jobUrl + '/application',
    pay: comp || null, hourly: payPerHour(comp), description: String(j.descriptionPlain || '').slice(0, 6000) };
}

// Reposting / aggregator / spam posters the person asked to avoid (matched on the company or the card text).
const SPAM = spamRegex(DEFAULT_SPAM);

// Title alone: an IT / support role, not senior, manager or unrelated.
const titleFits = (title, cfg = {}) => (cfg.include ? new RegExp(cfg.include, 'i') : FIT).test(title) && !(cfg.exclude ? new RegExp(cfg.exclude, 'i') : NOPE).test(title);

// cfg: { minHourly, areas: [ 'Austin', … ] (empty = anywhere), remoteOk, include, exclude }
function fits(job, cfg = {}) {
  const include = cfg.include ? new RegExp(cfg.include, 'i') : FIT;
  const exclude = cfg.exclude ? new RegExp(cfg.exclude, 'i') : NOPE;
  if (!include.test(job.title) || exclude.test(job.title)) return { ok: false, why: 'title' };
  const loc = job.location || '';
  if (ABROAD.test(loc) && !/United States|\bUS\b|USA/.test(loc)) return { ok: false, why: 'location' };
  const areas = (cfg.areas || []).map(a => a.trim()).filter(Boolean);
  const local = !areas.length || areas.some(a => loc.toLowerCase().includes(a.toLowerCase()));
  const remote = /remote/i.test(loc) && !ABROAD.test(loc);
  if (!local && !(cfg.remoteOk !== false && remote)) return { ok: false, why: 'location' };
  if (SPAM.test(job.company || '') || SPAM.test(job.title) || SPAM.test(job.location || '')) return { ok: false, why: 'spam' };
  if (INTERNAL.test(job.description)) return { ok: false, why: 'internal-only' };
  if (SHORT_TERM.test(job.title) || SHORT_TERM.test(job.description.slice(0, 1500))) return { ok: false, why: 'short-term' };
  if (job.hourly != null && cfg.minHourly && job.hourly < cfg.minHourly) return { ok: false, why: 'pay' };
  if (cfg.screenText !== false) { const s = screen(job, job.description, cfg); if (!s.ok) return { ok: false, why: s.codes[0], reasons: s.reasons }; }
  return { ok: true };
}

// Same job: same URL, or same company and the same title once locations and levels are trimmed
// ("AI Support Engineer - San Francisco" = "AI Support Engineer, SF"; "Gusto, Inc." = "gusto").
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const normCo = (s) => norm(String(s || '').replace(/\s*\(.*?\)/g, '').replace(/,?\s*(inc|llc|ltd|corp(oration)?|co)\.?$/i, ''));
const normTitle = (s) => norm(String(s || '').split(/\s+[-–—]\s+|\s*[(,|]/)[0]);
const close = (x, y) => x && y && (x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x))) || (Math.min(x.length, y.length) >= 5 && (x.includes(y) || y.includes(x))));
const sameJob = (a, b) => (a.url && a.url === b.url) || dedupe.sameJob(a, b) || (close(normCo(a.company), normCo(b.company)) && normTitle(a.title) === normTitle(b.title));

async function getJson(url, fetchImpl) {
  const res = await fetchImpl(url, { headers: { 'user-agent': 'JobBrowser' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

async function fetchBoard(spec, fetchImpl = fetch) {
  const [ats, board] = String(spec).split(':');
  if (!board) return [];
  try {
    if (ats === 'greenhouse') return ((await getJson(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`, fetchImpl)).jobs || []).map(j => normalize(ats, board, j));
    if (ats === 'lever') return ((await getJson(`https://api.lever.co/v0/postings/${board}?mode=json`, fetchImpl)) || []).map(j => normalize(ats, board, j));
    if (ats === 'ashby') return ((await getJson(`https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`, fetchImpl)).jobs || []).map(j => normalize(ats, board, j));
    if (ats === 'workable') return ((await getJson(`https://apply.workable.com/api/v1/widget/accounts/${board}?details=true`, fetchImpl)).jobs || []).map(j => normalize(ats, board, j));
    if (ats === 'smartrecruiters') return ((await getJson(`https://api.smartrecruiters.com/v1/companies/${board}/postings?limit=100`, fetchImpl)).content || []).map(j => normalize(ats, board, j));
  } catch (_) { /* a missing or moved board is skipped */ }
  return [];
}

// Every posting of one board spec (or one single posting) through the filters: fit, then not already applied.
// → { jobs: [fitting, new], seen, skipped: { why: count }, skipList: [{ title, company, reasons[] }] }
// cfg.sources 'startups' adds the shipped startup boards and the VC / YC / Built In lists (sources/startups.js);
// cfg.queries are the searches those lists use (the person's target titles).
async function scan(cfg = {}, history = [], fetchImpl = fetch, onProgress = () => {}) {
  const on = cfg.sources ? new Set(cfg.sources) : null;   // which hiring systems are switched on
  const boards = (cfg.boards && cfg.boards.length ? cfg.boards : DEFAULT_BOARDS).filter(b => !on || on.has(String(b).split(':')[0]));
  const out = [], skipped = {}, skipList = [];   // skipList: what the text screen turned down, with its reasons
  let seen = 0, done = 0, singles = [];
  if (on && on.has('startups')) {
    onProgress(0, 1, 'startups');
    const d = await startups.discover({ queries: cfg.queries && cfg.queries.length ? cfg.queries : undefined, extra: cfg.boards || [], fetchImpl, fetchBoard: (s) => fetchBoard(s, fetchImpl),
      vc: cfg.startupLists !== false }).catch(() => ({ specs: [], singles: [] }));
    for (const b of d.specs) if (!boards.includes(b)) boards.push(b);
    singles = d.singles;
  }
  const take = (job) => {
    seen++;
    const f = fits(job, cfg);
    if (!f.ok) { skipped[f.why] = (skipped[f.why] || 0) + 1; if (f.reasons && skipList.length < 60) skipList.push({ title: job.title, company: job.company || '', reasons: f.reasons }); return; }
    if (history.some(h => sameJob(h, job)) || out.some(o => sameJob(o, job))) { skipped.applied = (skipped.applied || 0) + 1; return; }
    out.push(job);
  };
  const queue = [...boards];
  async function worker() {
    while (queue.length) {
      const spec = queue.shift();
      for (const job of await fetchBoard(spec, fetchImpl)) take(job);
      onProgress(++done, boards.length);
    }
  }
  await Promise.all(Array.from({ length: 12 }, worker));
  for (const j of singles) take(j);
  return { jobs: out, seen, skipped, skipList };
}

module.exports = { scan, fetchBoard, normalize, fits, titleFits, SPAM, DEFAULT_SPAM, screen, payPerHour, sameJob, DEFAULT_BOARDS, STATE_NAMES, INTERNAL, SOURCES };
