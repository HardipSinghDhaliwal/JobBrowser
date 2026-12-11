// Unit tests for Autopilot's pure parts: the job finder's filters and the answer rules.

const test = require('node:test');
const assert = require('assert');
const Module = require('module');

const realLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { powerSaveBlocker: { start: () => 1, stop() {} } };
  return realLoad.call(this, req, ...rest);
};
const finder = require('../src/main/finder');
const answers = require('../src/main/answers');

test('finder: hourly pay from the ways postings write it', () => {
  assert.strictEqual(Math.round(finder.payPerHour('$40 - $50 an hour')), 45);
  assert.strictEqual(Math.round(finder.payPerHour('$85,000 - $110,000 a year')), 47);
  assert.strictEqual(Math.round(finder.payPerHour('$120K – $160K • Offers Equity')), 67);
  assert.strictEqual(Math.round(finder.payPerHour({ min: 30, max: 40, interval: 'per-hour-wage' })), 35);
  assert.strictEqual(finder.payPerHour('competitive pay'), null);
});

const job = (o) => ({ title: 'IT Support Specialist', location: 'San Francisco, CA', description: 'Help our team.', hourly: null, url: 'u', company: 'Acme', ...o });

test('finder: keeps fitting IT jobs, drops the rest with a reason', () => {
  const cfg = { minHourly: 30, areas: ['San Francisco', 'San Jose'], remoteOk: true };
  assert.ok(finder.fits(job(), cfg).ok);
  assert.ok(finder.fits(job({ location: 'Remote - US' }), cfg).ok);
  assert.strictEqual(finder.fits(job({ title: 'Senior IT Support Engineer' }), cfg).why, 'title');
  assert.strictEqual(finder.fits(job({ title: 'Account Executive' }), cfg).why, 'title');
  assert.strictEqual(finder.fits(job({ location: 'Remote - India' }), cfg).why, 'location');
  assert.strictEqual(finder.fits(job({ location: 'Manila' }), cfg).why, 'location');
  assert.strictEqual(finder.fits(job({ location: 'Ontario - Remote' }), cfg).why, 'location');
  assert.strictEqual(finder.fits(job({ title: 'IT Internal Controls' }), cfg).why, 'title');
  assert.strictEqual(finder.fits(job({ title: 'Customer Support Specialist' }), cfg).why, 'title');
  assert.strictEqual(finder.fits(job({ title: 'ITAV Event Technical Producer' }), cfg).why, 'title');
  assert.strictEqual(finder.fits(job({ company: 'Talentoma' }), cfg).why, 'spam');
  assert.strictEqual(finder.fits(job({ title: 'IT Support Analyst FindCore United States (Remote)', location: 'Remote' }), cfg).why, 'spam');
  assert.strictEqual(finder.fits(job({ title: 'Backend Engineer, Developer & End-user Experience' }), cfg).why, 'title');
  assert.strictEqual(finder.fits(job({ description: 'Please confirm that you have applied with your SpaceX email address.' }), cfg).why, 'internal-only');
  assert.strictEqual(finder.fits(job({ location: 'Austin, TX' }), cfg).why, 'location');
  assert.strictEqual(finder.fits(job({ hourly: 22 }), cfg).why, 'pay');
  assert.strictEqual(finder.fits(job({ title: 'IT Support Technician Associate (Winter 2027)' }), cfg).why, 'short-term');
  assert.strictEqual(finder.fits(job({ description: 'Please apply with your SpaceX email address.' }), cfg).why, 'internal-only');
  assert.strictEqual(finder.fits(job({ location: 'Remote' }), { ...cfg, remoteOk: false }).why, 'location');
});

test('finder: the same job twice is recognised by URL or company + title', () => {
  assert.ok(finder.sameJob({ url: 'a', company: 'Stripe', title: 'IT Support Engineer' }, { url: 'b', company: 'stripe', title: 'IT Support Engineer ' }));
  assert.ok(!finder.sameJob({ url: 'a', company: 'Stripe', title: 'IT Support Engineer' }, { url: 'b', company: 'Stripe', title: 'IT Systems Engineer' }));
  assert.ok(finder.sameJob({ url: '', company: 'OpenAI', title: 'AI Support Engineer' }, { url: 'x', company: 'openai', title: 'AI Support Engineer - San Francisco' }));
  assert.ok(finder.sameJob({ url: '', company: 'Applied Intuition', title: 'IT Operations Engineer' }, { url: 'x', company: 'applied', title: 'IT Operations Engineer' }));
  assert.ok(finder.sameJob({ url: '', company: 'Gusto, Inc.', title: 'IT Support' }, { url: 'x', company: 'gusto', title: 'IT Support' }));
  assert.ok(finder.sameJob({ url: '', company: 'Oura', title: 'IT Support Specialist II' }, { url: 'x', company: 'ŌURA', title: 'IT Support Specialist II' }));
  assert.ok(finder.sameJob({ url: '', company: 'Fin (Intercom)', title: 'IT Systems Engineer' }, { url: 'x', company: 'Fin', title: 'IT Systems Engineer' }));
  assert.ok(!finder.sameJob({ url: '', company: 'OpenAI', title: 'AI Support Engineer' }, { url: 'x', company: 'openai', title: 'AI Support Engineer, Government - San Francisco, CA' }) === false);
});

test('finder: scan uses the boards, filters, and skips history', async () => {
  const fake = async (url) => ({ ok: true, json: async () => (url.includes('greenhouse') ? { jobs: [
    { id: 1, title: 'IT Support Engineer', location: { name: 'San Francisco' }, absolute_url: 'https://x/1', content: '&lt;p&gt;Pay $40 - $50 per hour&lt;/p&gt;' },
    { id: 2, title: 'Staff Software Engineer', location: { name: 'San Francisco' }, absolute_url: 'https://x/2', content: '' },
    { id: 3, title: 'Help Desk Technician', location: { name: 'San Jose, CA' }, absolute_url: 'https://x/3', content: '' }
  ] } : { jobs: [] }) });
  const r = await finder.scan({ boards: ['greenhouse:acme'], areas: ['San Francisco', 'San Jose'], minHourly: 30 }, [{ url: 'https://x/3', company: 'acme', title: 'Help Desk Technician' }], fake);
  assert.deepStrictEqual(r.jobs.map(j => j.title), ['IT Support Engineer']);
  assert.strictEqual(r.jobs[0].applyUrl, 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1');
  assert.strictEqual(Math.round(r.jobs[0].hourly), 45);
  assert.strictEqual(r.skipped.title, 1);
  assert.strictEqual(r.skipped.applied, 1);
});

const profile = { fullName: 'Pat Example', legalFirstName: 'Pat', legalLastName: 'Example', email: 'pat@example.com', phone: '555-0100',
  streetAddress: '1 Main St', city: 'Fremont ', state: 'CA', zipCode: '94000', salary: '85000', yearsExp: '3',
  institutionName: 'California State University, Fresno', major: 'Computer Science', graduationYear: '2024', gender: 'Male', race: 'Asian', workAuth: 'Citizen' };
const v = answers.values({ ...profile, ethnicity: 'Not Hispanic or Latino', baseResumeTex: 'Help desk support: Windows 10/11, Active Directory, Microsoft 365, Intune, ServiceNow tickets.' }, { currentCompany: 'Acme Corp', raceDetail: 'South Asian', gpa: '3.5' });

test('answers: values come from the profile, trimmed (no "Fremont , CA")', () => {
  assert.strictEqual(v.city, 'Fremont');
  assert.strictEqual(v.stateName, 'California');
  assert.strictEqual(v.hourly, '41');
  assert.strictEqual(v.company, 'Acme Corp');
  const loc = answers.pickText(answers.textRules(v), 'Where are you currently located?');
  assert.strictEqual(loc, 'Fremont, CA');
});

test('answers: choice rules pick the right option', () => {
  const r = answers.choiceRules(v);
  const pick = (q, opts) => answers.pickChoice(r, q, opts);
  assert.strictEqual(pick('Are you legally authorized to work in the U.S.?', ['Yes', 'No']), 'Yes');
  assert.strictEqual(pick('Are you legally authorized to work in the U.S. without sponsorship?', ['Yes', 'No']), 'Yes');
  assert.strictEqual(pick('Will you now or in the future require sponsorship?', ['Yes', 'No']), 'No');
  assert.strictEqual(pick('Race', ['East Asian', 'South Asian', 'White']), 'South Asian');
  assert.strictEqual(pick('Race/Ethnicity', ['Hispanic or Latino', 'Asian (Not Hispanic or Latino)', 'Two or More Races']), 'Asian (Not Hispanic or Latino)');
  assert.strictEqual(pick('Are you Hispanic/Latino?', ['Yes', 'No', 'Decline']), 'No');
  assert.strictEqual(pick('How many years of experience do you have in IT support?', ['Fewer than 2', '2–5', '5–7']), '2–5');
  assert.strictEqual(pick('Do you live in Virginia?', ['Yes', 'No']), 'No');
  assert.strictEqual(pick('Do you have experience with Windows and Active Directory?', ['True', 'False']), 'True');
  assert.strictEqual(pick('Have you configured SSO/SAML and ScriptRunner?', ['Yes', 'No']), null);
  assert.strictEqual(pick('Do you have experience with Kubernetes?', ['Yes', 'No']), null);
  assert.strictEqual(pick('How would you describe your sexual orientation?', ['A', 'B']), null);
  assert.strictEqual(pick('Please read the arbitration agreement below', ['I will read the arbitration agreement below.']), 'I will read the arbitration agreement below.');
});

test('answers: wrong values left by the filler are recognised', () => {
  const w = answers.wrongRules(v);
  const hit = (label, val) => w.find(([re, bad]) => re.test(label) && bad(val));
  assert.ok(hit('What is your desired salary?', 'Yes'));
  assert.ok(!hit('Does the listed compensation for this role meet your expectations?', 'Yes'));
  assert.ok(hit('Does the listed compensation for this role meet your expectations?', '85000'));
  assert.strictEqual(answers.pickText(answers.textRules(v), 'Does the listed compensation for this role meet your expectations?'), 'Yes');
  assert.ok(hit('If located in the US, in what city and state do you reside?', 'Yes'));
  assert.ok(hit('Current or Most Recent Company', 'Some Other Inc.'));
  assert.ok(!hit('Current or Most Recent Company', 'Acme Corp'));
  assert.strictEqual(hit('Location (City)', 'Fremont , CA')[2]('Fremont , CA'), 'Fremont, CA');
});

test('finder: only the switched-on sources are searched; Workable and SmartRecruiters normalise', async () => {
  const asked = [];
  const fake = async (url) => { asked.push(url); return { ok: true, json: async () => ({ jobs: [], content: [] }) }; };
  await finder.scan({ boards: ['greenhouse:a', 'ashby:b', 'lever:c', 'workable:d'], sources: ['ashby', 'workable'] }, [], fake);
  assert.deepStrictEqual(asked.map(u => new URL(u).hostname).sort(), ['api.ashbyhq.com', 'apply.workable.com']);
  const w = finder.normalize('workable', 'acme', { shortcode: 'AB1', title: 'IT Support Engineer', city: 'San Jose', state: 'California', country: 'United States', url: 'https://apply.workable.com/acme/j/AB1', description: '<p>Hi</p>' });
  assert.strictEqual(w.applyUrl, 'https://apply.workable.com/acme/j/AB1/apply/');
  assert.strictEqual(w.location, 'San Jose, California, United States');
  const r = finder.normalize('smartrecruiters', 'Acme', { id: '7', uuid: 'u-7', name: 'Help Desk Analyst', company: { name: 'Acme Inc' }, location: { city: 'Fremont', region: 'CA', country: 'us', remote: false } });
  assert.strictEqual(r.company, 'Acme Inc');
  assert.strictEqual(r.location, 'Fremont, CA, US');
  assert.ok(finder.SOURCES.includes('indeed') && finder.SOURCES.includes('linkedin'));
});
