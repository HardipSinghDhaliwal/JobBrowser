// Unit tests for Autopilot's operator-parity pieces: startup sources, resume tailoring, resume facts,
// the answer truth check, emailed-code reading, current-employer answers. All pure or offline.

const test = require('node:test');
const assert = require('assert');
const Module = require('module');

const realLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { powerSaveBlocker: { start: () => 1, stop() {} } };
  return realLoad.call(this, req, ...rest);
};
const atsUrl = require('../src/main/sources/ats-url');
const agg = require('../src/main/sources/aggregators');
const startups = require('../src/main/sources/startups');
const finder = require('../src/main/finder');
const tailor = require('../src/main/tailor-resume');
const facts = require('../src/main/resume-facts');
const { truthProblems } = require('../src/main/review-truth');
const { extractCode } = require('../src/main/gmailcode');
const answers = require('../src/main/answers');
const settings = require('../src/main/autopilot-settings');
const review = require('../src/main/review');

const NOW = new Date('2026-12-10');
const TEX = String.raw`\documentclass{article}
\begin{document}
\section*{Core Competencies}
Windows Administration \quad \textbullet \quad Jamf Pro \quad \textbullet \quad ServiceNow Ticketing \quad \textbullet \quad Printer Troubleshooting
\section*{Work Experience}
\subsection*{Acme Corp \hfill November 2026 -- Present}
\textit{IT Support Analyst} \hfill Fremont, CA
\begin{itemize}[leftmargin=1em]
\item Wrote reports for finance.
\item Managed Apple devices with Jamf Pro, enrolling Macs.
\end{itemize}
\subsection*{Old Freight Inc. \hfill January 2025 -- October 2026}
\textit{Logistics Coordinator} \hfill Fresno, CA
\begin{itemize}
\item Filed paperwork.
\item Troubleshot printers and ServiceNow tickets.
\item Answered phones.
\end{itemize}
\section*{Education}
\textbf{State University} \hfill May 2024
\section*{Technical Skills}
\textbf{Systems:} Windows, Linux, Jamf Pro (Apple MDM), Bash\\
\textbf{Other:} Excel, ServiceNow, Zendesk\\
\end{document}`;
const JD = 'We need an IT support engineer experienced with Jamf Pro, Apple device management, and ServiceNow ticketing.';

test('ats-url: posting links become the company\'s own apply form', () => {
  assert.deepStrictEqual(atsUrl.parse('https://boards.greenhouse.io/acme/jobs/123?gh_src=x').applyUrl, 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123');
  assert.strictEqual(atsUrl.parse('https://jobs.ashbyhq.com/acme/0b8f0b3e-1111-2222-3333-444455556666').applyUrl.endsWith('/application'), true);
  assert.strictEqual(atsUrl.spec(atsUrl.parse('https://jobs.lever.co/acme/abc-123')), 'lever:acme');
  assert.strictEqual(atsUrl.parse('https://acme.wd1.myworkdayjobs.com/en-US/x/job/y'), null);
  assert.strictEqual(atsUrl.parse('not a url'), null);
});

test('aggregators: Getro, a16z, YC and Built In pages parse', () => {
  const next = { props: { pageProps: { initialState: { jobs: { found: [{ title: 'IT Support', url: 'https://jobs.lever.co/a/b', organization: { name: 'A' }, searchableLocations: ['Austin, TX'], workMode: 'remote', compensationAmountMinCents: 9000000 }] } } } } };
  const g = agg.parseGetro(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script>`);
  assert.strictEqual(g[0].company, 'A'); assert.strictEqual(g[0].pay.min, 90000); assert.ok(g[0].remote);
  const a = agg.parseA16z('x \\"initialData\\":{\\"jobs\\":[{\\"title\\":\\"Help Desk\\",\\"apply_url\\":\\"https://jobs.ashbyhq.com/z/1\\",\\"company_name\\":\\"Z\\"}],\\"total\\":1} y');
  assert.strictEqual(a.jobs[0].title, 'Help Desk'); assert.strictEqual(a.total, 1);
  const yc = { props: { jobPostings: [{ title: 'Support Eng', companyUrl: '/companies/wasmer', url: '/companies/wasmer/jobs/1', location: 'Remote' }] } };
  assert.strictEqual(agg.parseYc(`<div data-page="${JSON.stringify(yc).replace(/"/g, '&quot;')}">`)[0].company, 'wasmer');
  const bi = agg.parseBuiltIn('x data-id="job-card" data-id="company-title"><span>Sierra</span> data-id="job-card-title" data-alias="/job/it-tech/1">IT Tech</a>');
  assert.strictEqual(bi[0].url, 'https://builtin.com/job/it-tech/1'); assert.strictEqual(bi[0].title, 'IT Tech');
});

test('startups: shipped list expands over the three systems; VC rows become board specs, other systems single postings', async () => {
  const specs = startups.listedSpecs(['ashby:linear', 'acme']);
  assert.ok(specs.includes('greenhouse:stripe') && specs.includes('lever:acme') && specs.includes('ashby:linear'));
  const next = { props: { pageProps: { initialState: { jobs: { found: [
    { title: 'IT Support', url: 'https://boards.greenhouse.io/newco/jobs/9', organization: { name: 'NewCo' } },
    { title: 'Desktop Tech', url: 'https://acme.wd1.myworkdayjobs.com/job/x', organization: { name: 'Big Co' }, searchableLocations: ['Austin, TX'] }] } } } } };
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script>`;
  const fakeFetch = async (url) => ({ ok: /jobs\.accel\.com/.test(url), text: async () => html, headers: { get: () => '' } });
  const d = await startups.discover({ queries: ['IT support'], fetchImpl: fakeFetch, fetchBoard: async () => [] });
  assert.ok(d.specs.includes('greenhouse:newco'));
  assert.strictEqual(d.singles.length, 1); assert.strictEqual(d.singles[0].ats, 'other'); assert.strictEqual(d.singles[0].company, 'Big Co');
});

test('finder: the Startups source scans the shipped boards, filters, and dedupes against what was applied', async () => {
  const board = { jobs: [
    { id: 1, title: 'IT Support Specialist', company_name: 'Newco', location: { name: 'Remote - US' }, absolute_url: 'https://x/1', content: 'Help people.' },
    { id: 2, title: 'IT Support Specialist', company_name: 'Doneco', location: { name: 'Remote - US' }, absolute_url: 'https://x/2', content: 'Help people.' },
    { id: 3, title: 'Account Executive', company_name: 'Newco', location: { name: 'Remote - US' }, absolute_url: 'https://x/3', content: '' }] };
  const fetchImpl = async (url) => ({ ok: /greenhouse\.io\/v1\/boards\/stripe\/jobs/.test(url), json: async () => board, text: async () => '', headers: { get: () => '' } });
  const r = await finder.scan({ sources: ['startups'], startupLists: false, remoteOk: true, areas: [], screenText: false }, [{ company: 'Doneco', title: 'IT Support Specialist' }], fetchImpl);
  assert.deepStrictEqual(r.jobs.map(j => j.company), ['Newco']);
  assert.strictEqual(r.skipped.applied, 1);
});

test('settings: target titles steer the finder', () => {
  assert.strictEqual(settings.titleRegex('Data Analyst, BI Engineer'), '\\b(Data\\s+Analyst|BI\\s+Engineer)\\b');
  const p = settings.screenPrefs({ titles: 'Data Analyst', languages: 'English' });
  assert.ok(finder.fits({ title: 'Data Analyst', location: 'Remote', description: 'x', company: 'A' }, { ...p, screenText: false }).ok);
  assert.strictEqual(finder.fits({ title: 'Senior Data Analyst', location: 'Remote', description: 'x', company: 'A' }, { ...p, screenText: false }).why, 'title');
  assert.strictEqual(finder.fits({ title: 'IT Support', location: 'Remote', description: 'x', company: 'A' }, { ...p, screenText: false }).why, 'title');
  assert.strictEqual(settings.DEFAULTS.tailorResume, true);
});

test('tailor-resume: reorders the person\'s own bullets and skills, adds nothing', () => {
  const out = tailor.reorder(TEX, JD);
  assert.ok(out.indexOf('Managed Apple devices') < out.indexOf('Wrote reports'));
  assert.ok(out.indexOf('Troubleshot printers') < out.indexOf('Filed paperwork'));
  assert.ok(out.indexOf('Jamf Pro (Apple MDM)') < out.indexOf('Windows, Linux'));
  assert.ok(out.indexOf('ServiceNow, Excel') > 0);
  assert.ok(out.indexOf('Jamf Pro \\quad') > 0 && out.indexOf('Jamf Pro \\quad') < out.indexOf('Windows Administration'));
  const sorted = (s) => s.replace(/\s+/g, ' ').split('').sort().join('');
  assert.strictEqual(sorted(out), sorted(TEX));   // same characters: only the order changed
});

test('tailor-resume: trimming drops the least relevant bullets, never the current job or a list\'s last bullet', () => {
  const c = tailor.trimCandidates(TEX, JD);
  assert.strictEqual(c.length, 2);   // 3 bullets in the older job, 1 must stay
  const dropped = tailor.dropSpans(TEX, c).replace(/\s+/g, ' ');
  assert.ok(dropped.includes('Wrote reports') && dropped.includes('Managed Apple devices'));
  assert.ok(dropped.includes('Troubleshot printers'));
  assert.ok(!dropped.includes('Answered phones') && !dropped.includes('Filed paperwork'));
});

test('tailor-resume: page count from a PDF', () => {
  const pdf = Buffer.from('%PDF-1.4 << /Type /Pages /Kids [1 0 R 2 0 R] /Count 2 >> << /Type /Page >> << /Type /Page >>').toString('base64');
  assert.strictEqual(tailor.pagesOf(pdf), 2);
  assert.strictEqual(tailor.pagesOf(Buffer.from('%PDF << /Type /Page >>').toString('base64')), 1);
});

test('resume-facts: current job, jobs and years come from the resume itself', () => {
  const cj = facts.currentJob(TEX, NOW);
  assert.strictEqual(cj.company, 'Acme Corp'); assert.strictEqual(cj.title, 'IT Support Analyst'); assert.strictEqual(cj.location, 'Fremont, CA');
  assert.strictEqual(facts.jobs(TEX, NOW).length, 2);
  assert.strictEqual(facts.yearsOfExperience(TEX, NOW), 2);
  const j = facts.jobs('\\begin{document}\\section{Experience}\\resumeSubheading{Beta LLC}{Jan 2022 -- Present}{Help Desk Technician}{Austin, TX}\\section{Education}', NOW)[0];
  assert.deepStrictEqual([j.company, j.title, j.location], ['Beta LLC', 'Help Desk Technician', 'Austin, TX']);
});

test('answers: current employer and location come from the resume and profile, not a stale saved field', () => {
  const profile = { fullName: 'Jo Doe', city: 'Fremont', state: 'CA', baseResumeTex: TEX };
  const v = answers.values(profile, { currentCompany: 'Old Freight', currentTitle: 'Dispatcher' });
  assert.strictEqual(v.company, 'Acme Corp'); assert.strictEqual(v.title, 'IT Support Analyst');
  assert.strictEqual(answers.values({ fullName: 'Jo Doe' }, { currentCompany: 'Saved Co' }).company, 'Saved Co');
  assert.strictEqual(require('../src/main/resume-facts').overlay({ ...profile, location: 'Fresno, CA' }).location, 'Fremont, CA');
});

const PAD = ' I enjoy solving problems for people every day and documenting what I learn for the team to reuse later on.';
const JOB = { company: 'Anthropic', title: 'IT Support Engineer' };

test('review-truth: wrong company, wrong role and too many years are flagged; the right ones pass', () => {
  const t = (value, years = 1) => truthProblems({ label: 'Why us', value: value + PAD, job: JOB, years });
  assert.strictEqual(t('I am excited to join Stripe because of its mission.')[0].kind, 'company');
  assert.strictEqual(t('I bring 5 years of IT experience to this team.')[0].kind, 'years');
  assert.strictEqual(t('I am applying for the Desktop Support Technician role and love it.')[0].kind, 'title');
  assert.deepStrictEqual(t('I am excited to join Anthropic as an IT Support Engineer. With 1 year of experience in help desk work I fit.'), []);
  assert.deepStrictEqual(t('The team plans to grow over the next 5 years and I want to join Anthropic.'), []);
  assert.ok(t('I bring 5 years of IT experience.')[0].truth);
});

test('review gate: truth problems carry the field ref and use the resume\'s years', () => {
  const items = [{ ref: 'e5', kind: 'text', label: 'Why do you want to work here?', value: 'I bring 6 years of IT experience. I want to join Stripe.' + PAD, required: true }];
  const r = review.review({ items, text: '', v: { years: '0' }, profile: { baseResumeTex: TEX }, job: JOB, today: NOW });
  const kinds = r.problems.filter(p => p.truth).map(p => p.kind).sort();
  assert.deepStrictEqual(kinds, ['company', 'years']);
  assert.ok(r.problems.every(p => !p.truth || p.ref === 'e5'));
  assert.strictEqual(r.pass, false);
});

test('gmailcode: codes are read out of the email text', () => {
  assert.strictEqual(extractCode('Copy and paste this code into the security code field on your application: dFn5xK8B'), 'dFn5xK8B');
  assert.strictEqual(extractCode('<p>Your verification code is <b>482913</b>. It expires in 10 minutes.</p>'), '482913');
  assert.strictEqual(extractCode('Hi\n123456\nThanks'), '123456');
  assert.strictEqual(extractCode('Please verification application now'), null);
});
