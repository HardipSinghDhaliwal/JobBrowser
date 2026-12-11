// Unit tests for screen.js (posting-text fit rules) and dedupe.js (already-applied matching).

const test = require('node:test');
const assert = require('assert');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { screen, parsePay, DEFAULT_SPAM, spamRegex } = require('../src/main/screen');
const dedupe = require('../src/main/dedupe');
const finder = require('../src/main/finder');

const P = { minHourly: 30 };
const has = (r, re) => r.reasons.some(x => re.test(x));

test('screen: pay ranges in the shapes postings use', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} vs ${b}`);
  let p = parsePay('Pay: $35/hr - $42/hr'); near(p.payMin, 35); near(p.payMax, 42);
  p = parsePay('Salary $85,813.78 - $128,195.34 Annually'); near(p.payMin, 85813.78 / 2080); near(p.payMax, 128195.34 / 2080); assert.strictEqual(p.payUnit, 'year');
  p = parsePay('$60,000-$95,000'); near(p.payMin, 60000 / 2080);
  p = parsePay('$29.00/hr - $36.00/hr'); near(p.payMax, 36);
  p = parsePay('$35 to $43/hour W2'); near(p.payMin, 35); near(p.payMax, 43);
  p = parsePay('$35 - $38 Per Hour on W2'); near(p.payMax, 38);
  p = parsePay('$24.28-$32.30'); near(p.payMin, 24.28); assert.strictEqual(p.payUnit, 'hour');
  p = parsePay('$120K - $160K'); near(p.payMin, 120000 / 2080);
  assert.strictEqual(parsePay('Sign-on bonus of $500 for new hires'), null);
  assert.strictEqual(parsePay('competitive pay'), null);
});

test('screen: pay floor fails on a low top or a barely-above-floor top; unlisted passes', () => {
  let r = screen({}, 'Pay $20/hr - $28/hr', P);
  assert.ok(!r.ok && has(r, /^pay .*< \$30\/hr/), r.reasons.join());
  r = screen({}, '$25 - $33 per hour', P);
  assert.ok(!r.ok && r.codes[0] === 'pay');   // top 33 < 34.5
  assert.ok(screen({}, '$25 - $40 per hour', P).ok);
  assert.ok(screen({}, '$28 - $36 per hour', P).ok);
  assert.ok(screen({}, 'No pay listed here.', P).ok);
  assert.ok(!screen({}, '$24.28-$32.30', P).ok);
  assert.ok(screen({}, '$85,813.78 - $128,195.34 Annually', P).ok);   // City of Mountain View
  assert.ok(!screen({}, '$50,000 - $58,000 a year', P).ok);
  assert.ok(screen({}, '$24.28-$32.30', {}).ok, 'no floor, no pay check');
  assert.ok(!screen({ hourly: 20 }, 'no pay in text', P).ok, 'falls back to the board rate');
});

test('screen: years asked', () => {
  const y = (t, prefs) => screen({}, t, prefs);
  assert.strictEqual(y('3-5 years of IT experience required').facts.yearsMin, 3);
  assert.strictEqual(y('5+ years of experience in help desk').facts.yearsMin, 5);
  assert.strictEqual(y('Five+ years of experience supporting users').facts.yearsMin, 5);
  assert.strictEqual(y('at least two (2) years of experience').facts.yearsMin, 2);
  assert.strictEqual(y('0 to 2 years of experience').facts.yearsMin, 0);
  const r = y('Minimum 7 years of experience in systems administration');
  assert.ok(!r.ok && r.reasons[0] === 'asks 7+ years');
  assert.ok(y('5+ years of experience').ok, '5 is not over the default 5');
  assert.ok(!y('5+ years of experience', { maxYearsAsked: 3 }).ok);
  assert.strictEqual(y('We have 25 years in business and 5 years of data retention').facts.yearsMin, null);
  assert.strictEqual(y('Our company was founded 12 years ago').facts.yearsMin, null);
  assert.strictEqual(y('Required: 2 years experience. Preferred: 8 years of experience with Okta.').facts.yearsMin, 2);
});

test('screen: contract length', () => {
  let r = screen({}, 'Duration: 6+ Months Contract', P);
  assert.ok(!r.ok && r.reasons[0] === 'contract 6 months < 12');
  assert.ok(screen({}, 'Duration: 12+ Months (Contract)', P).ok);
  assert.strictEqual(screen({}, 'Duration: 18 months', P).facts.contractMonths, 18);
  assert.ok(!screen({}, 'This is a 6-month contract role', P).ok);
  assert.ok(!screen({}, '3 month temp assignment', P).ok);
  assert.ok(screen({}, '1 year contract position', P).ok);
  assert.ok(screen({}, 'Duration: 6 months. Contract-to-hire opportunity.', P).ok, 'contract-to-hire is not short');
  r = screen({}, 'This is a contract position on W2.', P);
  assert.ok(r.ok && r.warnings.includes('contract length unknown'));
  assert.ok(screen({}, 'Full-time permanent role. 6 months of experience is a plus.', P).ok);
  assert.ok(!screen({}, 'Duration: 6 months', { minContractMonths: 12 }).ok);
  assert.ok(screen({}, 'Duration: 6 months contract', { minContractMonths: 6 }).ok);
});

test('screen: part-time, clearance', () => {
  const dw = screen({ title: 'IT Support' }, 'Job Type: Part-Time / Contract-to-Hire', P);
  assert.ok(!dw.ok && dw.reasons.includes('part-time') && dw.facts.partTime);
  assert.ok(!has(dw, /contract/), 'contract-to-hire is not a contract failure');
  assert.ok(screen({}, 'Job Type: Part-Time', { allowPartTime: true }).ok);
  assert.ok(screen({}, 'Job Type: Full-time. Some part-time help from interns.', P).ok);
  assert.ok(!screen({ title: 'Part-Time Help Desk' }, '', P).ok);
  for (const t of ['Active Secret clearance required', 'Must hold TS/SCI', 'subject to a polygraph', 'Ability to obtain a security clearance'])
    assert.ok(!screen({}, t, P).ok, t);
  assert.ok(screen({}, 'No security clearance is required.', P).ok);
  assert.ok(screen({}, 'Great clearance sale on all stock', P).ok);
});

test('screen: languages', () => {
  let r = screen({}, 'Bilingual in Chinese/Mandarin is strongly preferred', P);
  assert.ok(!r.ok && r.reasons.length === 1 && r.reasons[0] === 'requires Mandarin', r.reasons.join());
  r = screen({}, 'Provide technical support in English and Korean', P);
  assert.deepStrictEqual(r.reasons, ['requires Korean']);
  assert.ok(screen({}, 'Fluent in Spanish required', { languages: ['spanish'] }).ok);
  r = screen({}, 'Japanese language skills are a plus', P);
  assert.ok(r.ok && r.warnings.includes('Japanese is a plus') && r.facts.languagesPlus[0] === 'Japanese');
  assert.ok(screen({}, 'Based near Spanish Fork, Utah and French Camp, CA', P).ok, 'place names are not language asks');
  assert.ok(screen({}, 'Fluent in English', P).ok);
});

test('screen: spam list', () => {
  const co = (company, prefs) => screen({ company }, '', prefs);
  for (const c of ['Jobgether', 'Lensa', 'Jobs via Dice', 'CyberCoders', 'Crossover', 'Talentify', 'Jooble', 'ZipRecruiter', 'Hirenza', 'New Era Technology'])
    assert.ok(!co(c).ok, c);
  for (const c of ['iSoftStone', 'Akraya', 'TEKsystems', 'Insight Global', 'Unisys', 'Cognizant', 'TCS', 'Stefanini', 'Teceze', 'Robert Half'])
    assert.ok(co(c).ok, c);
  assert.ok(!co('Acme Staffing', { spam: ['Acme Staffing'] }).ok);
  assert.ok(co('Lensa', { spam: [] }).ok, 'the list is user-editable');
  assert.ok(DEFAULT_SPAM.includes('Jobgether') && spamRegex(DEFAULT_SPAM).test('Lensa Inc'));
  assert.strictEqual(finder.SPAM.test('Robert Half'), false);
  assert.ok(finder.SPAM.test('Jooble'));
});

test('screen: real-world postings', () => {
  const isoft = screen({ company: 'iSoftStone' }, 'Duration: 12+ Months (Contract). Five+ years of experience. Bilingual in Chinese/Mandarin is strongly preferred.', P);
  assert.deepStrictEqual(isoft.reasons, ['requires Mandarin']);
  assert.strictEqual(isoft.facts.contractMonths, 12);
  const ak = screen({ company: 'Akraya' }, 'Duration: 6+ Months Contract. $35 - $38 Per Hour on W2. 0 to 2 years of experience.', P);
  assert.deepStrictEqual(ak.reasons, ['contract 6 months < 12']);
  assert.strictEqual(ak.facts.payMax, 38);
  assert.strictEqual(ak.facts.yearsMin, 0);
  const mv = screen({ company: 'City of Mountain View' }, 'Salary: $85,813.78 - $128,195.34 Annually. 2 years of experience.', P);
  assert.ok(mv.ok);
  const nva = screen({ company: 'NVA' }, 'Hourly $24.28-$32.30 depending on experience', P);
  assert.ok(!nva.ok && nva.codes[0] === 'pay');
});

test('screen: tolerates empty or odd input', () => {
  assert.ok(screen().ok);
  assert.ok(screen(null, null, null).ok);
  assert.ok(screen({ title: 'x' }, 42, {}).ok);
});

test('finder.fits applies the text screen by default and can turn it off', () => {
  const job = { title: 'IT Support Specialist', company: 'Acme', location: 'San Francisco, CA', description: 'Requires 8+ years of experience in IT.' };
  const f = finder.fits(job, {});
  assert.ok(!f.ok && f.why === 'years' && f.reasons[0] === 'asks 8+ years');
  assert.ok(finder.fits(job, { screenText: false }).ok);
  assert.ok(finder.fits({ ...job, description: 'Help our team.' }, {}).ok);
});

// --- dedupe ---------------------------------------------------------------

test('dedupe: company matching', () => {
  assert.ok(dedupe.sameCompany('Community Youth Center of San Francisco (CYC)', 'Community Youth Center of SF'));
  assert.ok(!dedupe.sameCompany('Cisco', 'Community Youth Center of San Francisco'));
  assert.ok(!dedupe.sameCompany('Cisco Systems', 'San Francisco Ballet'));
  assert.ok(dedupe.sameCompany('Gusto, Inc.', 'gusto'));
  assert.ok(dedupe.sameCompany('The Walt Disney Co.', 'Walt Disney'));
  assert.ok(dedupe.sameCompany('Apple', 'Apple Inc'));
  assert.ok(!dedupe.sameCompany('Stripe', 'Strike Force'));
  assert.ok(!dedupe.sameCompany('', 'Acme'));
});

test('dedupe: same job vs same company', () => {
  const applied = [{ company: 'Cisco Systems', title: 'IT Help Desk Specialist' }, { company: 'Gusto, Inc.', title: 'IT Support Engineer' }];
  assert.strictEqual(dedupe.status(applied, { company: 'Cisco', title: 'IT Help Desk Specialist' }), 'job');
  assert.strictEqual(dedupe.status(applied, { company: 'Cisco', title: 'Network Engineer' }), 'company');
  assert.strictEqual(dedupe.status(applied, { company: 'Community Youth Center of San Francisco', title: 'IT' }), null);
  assert.strictEqual(dedupe.status([{ url: 'https://x.io/1' }], { company: 'Z', title: 'Q', url: 'https://x.io/1' }), 'job');
  assert.ok(dedupe.sameJob({ company: 'Gusto', title: 'IT Support Engineer II' }, applied[1]));
  assert.ok(!dedupe.sameJob({ company: 'Gusto', title: 'Accountant' }, applied[1]));
  assert.ok(dedupe.check(applied, 'cisco', '')[0].sameJob === false);
});

test('dedupe: finder.sameJob uses the same matching and keeps the old rules', () => {
  assert.ok(finder.sameJob({ company: 'Community Youth Center of San Francisco (CYC)', title: 'IT Technician' }, { company: 'Community Youth Center of SF', title: 'IT Technician' }));
  assert.ok(!finder.sameJob({ company: 'Cisco', title: 'IT Technician' }, { company: 'Community Youth Center of San Francisco', title: 'IT Technician' }));
  assert.ok(finder.sameJob({ company: 'Gusto, Inc.', title: 'AI Support Engineer - San Francisco' }, { company: 'gusto', title: 'AI Support Engineer, SF' }));
});

test('dedupe: parses the applications log and company | title lists', () => {
  const md = ['# log', '| date | company | role | src | note |', '|---|---|---|---|---|',
    '| 2026-12-02 | H MART | IT Help Desk Specialist | Indeed | ok |', '| 2026-12-03 | Bad Co | Thing | x | MISTAKE |', '| 2026-12-03 | MISTAKE Co | Thing | x | y |'].join('\n');
  assert.deepStrictEqual(dedupe.parseLog(md).map(a => a.company), ['H MART', 'Bad Co']);
  assert.deepStrictEqual(dedupe.parseLines('Acme Corp | Help Desk\n\n# note\nSolo Co\n').map(a => [a.company, a.title]), [['Acme Corp', 'Help Desk'], ['Solo Co', '']]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dedupe-'));
  fs.writeFileSync(path.join(dir, 'log.md'), md); fs.writeFileSync(path.join(dir, 'applied.txt'), 'Acme | Help Desk\n');
  const all = dedupe.loadApplied([path.join(dir, 'log.md'), path.join(dir, 'applied.txt'), path.join(dir, 'missing.txt')]);
  assert.strictEqual(all.length, 3);
  assert.strictEqual(dedupe.status(all, { company: 'h mart', title: 'IT Help Desk Specialist' }), 'job');
  assert.deepStrictEqual(dedupe.loadApplied(), []);
});
