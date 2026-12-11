// Tests for the Review gate (review.js), the submit-mode setting and the open-time screen (opentime.js).

const test = require('node:test');
const assert = require('assert');
const { review, runReview, totalYears, lines } = require('../src/main/review');
const { itemsOf } = require('../src/main/review-form');
const answers = require('../src/main/answers');
const settings = require('../src/main/autopilot-settings');
const { openScreen, postingText } = require('../src/main/opentime');

const profile = { fullName: 'Hardip Singh', legalFirstName: 'Hardip', legalLastName: 'Singh', email: 'hs@example.com', phone: '(510) 555-0147',
  streetAddress: '100 Main St', city: 'Fremont', state: 'CA', zipCode: '94538', linkedin: 'https://www.linkedin.com/in/hardip-singh', degree: 'BS',
  workAuth: 'Citizen', yearsExp: '3', baseResumeTex: 'Windows macOS help desk troubleshooting', resumeFacts: 'Acme IT  Jan 2021 - Mar 2023' };
const v = answers.values(profile, {});
const run = (lines_, text = '', extra = {}) => review({ items: itemsOf(lines_, text), text, v, profile, totalYears: totalYears(profile, v), today: new Date(2026, 11, 9), ...extra });
const tb = (ref, label, value, req = true) => `[${ref}] textbox "${label}" value="${value}"${req ? ' required' : ''}`;

test('review: a clean form passes with nothing to fix', () => {
  const r = run([tb('e1', 'City', 'Fremont'), tb('e2', 'ZIP', '94538'), tb('e3', 'Email', 'HS@example.com'), tb('e4', 'Phone', '510-555-0147'),
    tb('e5', 'LinkedIn Profile', 'https://www.linkedin.com/in/hardip-singh')]);
  assert.deepStrictEqual(r, { pass: true, fixes: [], problems: [] });
});

test('review: the old Fresno address is fixed to the profile address', () => {
  const r = run([tb('e1', 'Street address', '42 Old Mill Rd'), tb('e2', 'City', 'Fresno'), tb('e3', 'Zip code', '93727'), tb('e4', 'State', 'CA')]);
  assert.deepStrictEqual(r.fixes.map(f => [f.field, f.from, f.to]), [['address', '42 Old Mill Rd', '100 Main St'], ['address', 'Fresno', 'Fremont'], ['address', '93727', '94538']]);
  assert.ok(r.pass);
  assert.ok(lines(r).includes('Fixed: address Fresno → Fremont'));
});

test('review: a wrong address only in the Review text is a problem', () => {
  const r = run([], 'Review your application\nAddress\n42 Old Mill Rd, Anytown, CA 90000\nEmail\nhs@example.com');
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.problems[0].field, 'address');
  assert.match(r.problems[0].found, /Anytown, CA 90000/);
  assert.match(r.problems[0].expected, /Fremont/);
});

test('review: name, email and phone mismatches are problems', () => {
  const r = run([tb('e1', 'First name', 'Harpreet'), tb('e2', 'Email', 'other@x.com'), tb('e3', 'Phone', '415-555-9999')]);
  assert.deepStrictEqual(r.problems.map(p => p.field), ['first name', 'email', 'phone']);
  assert.deepStrictEqual(run([tb('e1', 'Full name', 'hardip m SINGH')]).problems, []);
});

test('review: LinkedIn URL without https/www is fixed; another handle is a problem', () => {
  const a = run([tb('e1', 'LinkedIn URL', 'linkedin.com/in/hardip-singh')]);
  assert.deepStrictEqual(a.fixes.map(f => [f.from, f.to]), [['linkedin.com/in/hardip-singh', 'https://www.linkedin.com/in/hardip-singh']]);
  const b = run([tb('e1', 'LinkedIn URL', 'https://www.linkedin.com/in/someone-else')]);
  assert.strictEqual(b.fixes.length, 0);
  assert.strictEqual(b.problems[0].field, 'LinkedIn');
});

test('review: years above the total are capped for exact skills and flagged otherwise', () => {
  const r = run([tb('e1', 'How many years of experience do you have with Windows?', '10'), tb('e2', 'How many years of experience with help desk?', '5'),
    tb('e3', 'How many years of experience with Mac OS X Server?', '3'), tb('e4', 'How many years of experience with Kubernetes?', '8')]);
  assert.deepStrictEqual(r.fixes.map(f => [f.field, f.from, f.to]), [['Windows years', '10', '3'], ['help desk years', '5', '3']]);
  assert.deepStrictEqual(r.problems.map(p => [p.field, p.why.slice(0, 12)]), [['Mac OS X Server years', '3 for Mac OS'], ['Kubernetes years', '8 > your 3']]);
  assert.ok(lines(r).includes('Check: Kubernetes years 8 > your 3'));
});

test('review: total years come from the resume facts when the profile has none', () => {
  assert.strictEqual(totalYears({ resumeFacts: 'Worked in 3 years of IT experience at Acme' }, { years: '0' }), 3);
  assert.strictEqual(totalYears({}, { years: '0' }), null);
  assert.strictEqual(totalYears({}, { years: '4' }), 4);
});

test('review: work authorization answered No by a guess is a problem', () => {
  const radio = (q, opt, on) => `[e9] radio "${opt}" in "${q}" ${on ? 'checked' : 'unchecked'}`;
  const r = run([radio('Are you legally permitted to work in the United States?', 'No', true), radio('Are you legally permitted to work in the United States?', 'Yes', false),
    radio('Will you now or in the future require sponsorship?', 'Yes', true)]);
  assert.deepStrictEqual(r.problems.map(p => [p.field, p.expected]), [['work authorization', 'Yes'], ['sponsorship', 'No']]);
  assert.strictEqual(run([radio('Are you legally authorized to work in the US?', 'Yes', true)]).pass, true);
});

test('review: BA vs BS, in a field and on the Review page', () => {
  assert.strictEqual(run([`[e1] select "Degree" value="BA"`]).problems[0].field, 'degree');
  assert.strictEqual(run([`[e1] select "Degree" value="BS"`]).pass, true);
  assert.strictEqual(run([], 'Education\nSan Jose State\nBachelor of Arts, Computer Science').problems[0].field, 'degree');
});

test('review: start date in the past, empty required field, impossible employment dates', () => {
  const r = run([tb('e1', 'Start date', '01/05/2026'), tb('e2', 'Why us?', ''), tb('e3', 'Cover letter', '')], 'Experience\nAcme IT\nJan 2021 - Mar 2022\nBeta Co\nMay 2023 - Feb 2022');
  assert.deepStrictEqual(r.problems.map(p => p.field), ['start date', 'Why us?', 'employment dates', 'employment dates']);
  assert.strictEqual(run([tb('e1', 'Start date', '12/20/2026')]).pass, true);
  assert.match(r.problems[2].why, /≠ profile/);
});

test('runReview: types the fixes, re-reads, and reports what changed', async () => {
  let city = 'Fresno'; const calls = [];
  const fix = { snap: async () => [tb('e2', 'City', city)], text: async () => 'Review' };
  const call = async (name, a) => { calls.push([name, a.ref, a.text]); if (a.ref === 'e2') city = a.text; };
  const r = await runReview({ call, fix, tab: 1, v, profile, today: new Date(2026, 11, 9) });
  assert.deepStrictEqual(calls, [['type', 'e2', 'Fremont']]);
  assert.deepStrictEqual(r.fixes, [{ field: 'address', from: 'Fresno', to: 'Fremont' }]);
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(r.lines, ['Fixed: address Fresno → Fremont']);
  const stuck = await runReview({ call: async () => {}, fix, tab: 1, v, profile: { ...profile }, today: new Date(2026, 11, 9) });
  city = 'Fresno';
  const never = await runReview({ call: async () => {}, fix: { snap: async () => [tb('e2', 'City', 'Fresno')], text: async () => '' }, tab: 1, v, profile, today: new Date(2026, 11, 9) });
  assert.strictEqual(never.pass, false);
  assert.ok(stuck);
});

test('submitMode: default stop, explicit value wins, old autoSubmit maps to auto', () => {
  assert.strictEqual(settings.DEFAULTS.submitMode, 'stop');
  assert.strictEqual(settings.submitModeOf({}), 'stop');
  assert.strictEqual(settings.submitModeOf({ autoSubmit: true }), 'auto');
  assert.strictEqual(settings.submitModeOf({ autoSubmit: true, submitMode: 'review' }), 'review');
  assert.strictEqual(settings.submitModeOf({ autoSubmit: false, submitMode: 'bogus' }), 'stop');
  assert.deepStrictEqual(settings.pick({ submitMode: 'review' }), { submitMode: 'review', autoSubmit: false });
  assert.deepStrictEqual(settings.pick({ submitMode: 'nope' }), { submitMode: 'stop', autoSubmit: false });
  assert.deepStrictEqual(settings.pick({ autoSubmit: true }), { autoSubmit: true, submitMode: 'auto' });
  assert.deepStrictEqual(settings.pick({ submitMode: 'auto' }), { submitMode: 'auto', autoSubmit: true });
});

const prefs = settings.screenPrefs({ ...settings.DEFAULTS });
const liPage = 'Share\nIT Support Specialist\nAbout the job\nThis is a 6 month contract role supporting laptops.\nYou will help staff with Windows and macOS issues every day across our offices.\nShow more\nAbout the company\nWe are great.';

test('open-time screen: reads the LinkedIn "About the job" section and skips a short contract', async () => {
  assert.match(postingText('linkedin', liPage), /^This is a 6 month contract/);
  assert.doesNotMatch(postingText('linkedin', liPage), /We are great/);
  const r = await openScreen({ read: async () => liPage, sleep: async () => {} }, { ats: 'linkedin', title: 'IT Support Specialist', company: 'Acme' }, 7, prefs);
  assert.strictEqual(r.ok, false);
  assert.deepStrictEqual(r.reasons, ['contract 6 months < 12']);
});

test('open-time screen: a fitting Indeed posting passes; an unreadable tab does not block', async () => {
  const page = 'Job description\nFull-time IT help desk role. Pay $38 an hour. Support Windows and macOS for our staff in the Bay Area office, reset passwords and image laptops.\nReport job';
  const ok = await openScreen({ read: async () => page, sleep: async () => {} }, { ats: 'indeed', title: 'Help Desk Technician', company: 'Acme' }, 3, prefs);
  assert.strictEqual(ok.ok, true);
  const none = await openScreen({ read: async () => { throw new Error('gone'); }, sleep: async () => {} }, { ats: 'indeed', title: 'Help Desk', company: 'Acme' }, 3, prefs);
  assert.deepStrictEqual([none.ok, none.text], [true, '']);
});

// Honesty check for AI-written essay answers.
const essayProfile = { ...profile, resumeFacts: 'Acme IT  Jan 2021 - Mar 2023\nMigrated 120 workstations to Windows 11 with zero data loss. Supported 3 sites.' };
const essayV = answers.values(essayProfile, {});
const essay = (value, label = 'Describe a time you solved a technical problem') =>
  review({ items: itemsOf([tb('e1', label, value)], ''), text: '', v: essayV, profile: essayProfile, totalYears: totalYears(essayProfile, essayV), today: new Date(2026, 11, 9) });

test('review: an essay with an invented anecdote is a problem naming the field and the sentence', () => {
  const r = essay('At Acme IT I supported users across three sites. One example: a user reported their workstation would not connect to the VPN, so I walked them through resetting the profile and it worked.');
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.problems.length, 1);
  assert.strictEqual(r.problems[0].field, 'Describe a time you solved a technical problem');
  assert.match(r.problems[0].found, /One example: a user reported/);
  assert.ok(lines(r).some(l => /^Check: .*invented anecdote.*One example/.test(l)));
});

test('review: "I initially missed a data migration step" contradicts "zero data loss" on the resume', () => {
  const r = essay('I migrated workstations to Windows 11 at Acme IT. During the rollout I initially missed one user\'s data migration step, then fixed it and double-checked every machine afterwards.');
  assert.strictEqual(r.problems.length, 1);
  assert.match(r.problems[0].found, /initially missed/);
});

test('review: a contradiction without an anecdote marker is caught against the resume facts', () => {
  const r = essay('My migration work at Acme IT was careful and steady across the sites I supported, although some user data was lost along the way and had to be recreated by hand later on.');
  assert.match(r.problems[0].why, /contradicts your resume \(data loss\)/);
});

test('review: numbers and names the profile and resume never state are flagged', () => {
  const r = essay('I migrated 120 workstations at Acme IT. That effort cut ticket volume by 45% over six months. I worked closely with my manager Priya on the rollout plan for each site.');
  assert.deepStrictEqual(r.problems.map(p => /45%/.test(p.found) ? 'number' : /Priya/.test(p.found) ? 'name' : 'other'), ['number', 'name']);
});

test('review: a grounded essay, a short answer and an answer-bank sentence all pass', () => {
  assert.deepStrictEqual(essay('At Acme IT I migrated 120 workstations to Windows 11 with zero data loss and supported 3 sites. In general I plan each migration, back up user data first, and verify every machine afterwards.').problems, []);
  assert.deepStrictEqual(essay('One example: a user reported a problem.').problems, []);
  const bank = 'One time a user reported a broken laptop and I replaced the drive within an hour so nothing was lost.';
  const p = { ...essayProfile, answers: [{ q: 'Describe a time', a: bank }] };
  const vv = answers.values(p, {});
  const r = review({ items: itemsOf([tb('e1', 'Describe a time', bank)], ''), text: '', v: vv, profile: p, totalYears: 3, today: new Date(2026, 11, 9) });
  assert.deepStrictEqual(r.problems, [], 'the candidate\'s own words are theirs');
});
