// Unit tests for assistant-schema.js and assistant.js: proposal validation, sensitive values, mapping to store keys.

const test = require('node:test');
const assert = require('assert');
const { validateProposal, validateTurn, toStoreKeys, sensitiveKind, extractJson, FIELDS } = require('../src/main/assistant-schema');
const { makeAssistant } = require('../src/main/assistant');

const said = ['My name is Sam Lee, you can reach me at sam@example.com or 415-555-0123. I need at least $32 an hour, remote is fine. I need sponsorship.'];
const prop = (field, v, quote) => ({ field, old: '', new: v, quote });

test('schema: accepts known fields whose quote the person said, and fills the label and target', () => {
  const r = validateProposal(prop('email', 'sam@example.com', 'sam@example.com'), said);
  assert.ok(r.ok);
  assert.deepStrictEqual([r.proposal.target, r.proposal.label], ['profile', 'Email']);
  const h = validateProposal(prop('minHourly', '$32', 'at least $32 an hour'), said);
  assert.deepStrictEqual([h.ok, h.proposal.new, h.proposal.target], [true, 32, 'autopilot']);
  assert.strictEqual(validateProposal(prop('workAuth', 'require sponsorship', 'I need sponsorship'), said).proposal.new, 'Require Sponsorship');
});

test('schema: rejects unknown fields and keys, bad types, and invented facts', () => {
  assert.strictEqual(validateProposal(prop('isAdmin', 'yes', 'Sam'), said).ok, false);
  assert.strictEqual(validateProposal({ ...prop('city', 'Reno', 'Sam'), extra: 1 }, said).ok, false);
  assert.strictEqual(validateProposal(prop('workAuth', 'Citizen of Mars', 'Sam'), said).ok, false);
  assert.strictEqual(validateProposal(prop('minHourly', 'lots', 'Sam'), said).ok, false);
  assert.strictEqual(validateProposal(prop('yearsExp', 200, 'Sam'), said).ok, false);
  assert.strictEqual(validateProposal(prop('city', 'Reno', 'I live in Reno'), said).ok, false);   // not said
  assert.strictEqual(validateProposal(null, said).ok, false);
});

test('schema: refuses SSN, card and bank numbers and passwords, in values and in quotes', () => {
  assert.strictEqual(sensitiveKind('123-45-6789'), 'a Social Security number');
  assert.strictEqual(sensitiveKind('123456789'), 'a Social Security number');
  assert.ok(sensitiveKind('4111 1111 1111 1111'));
  assert.ok(sensitiveKind('my routing number is 021000021'));
  assert.ok(sensitiveKind('my password is hunter2'));
  assert.strictEqual(sensitiveKind('415-555-0123'), '');
  assert.strictEqual(sensitiveKind('Sam Lee'), '');
  const src = ['my ssn is 123-45-6789 and I live in Reno'];
  const r = validateProposal(prop('streetAddress', '123-45-6789', '123-45-6789'), src);
  assert.ok(!r.ok && /refused/.test(r.error));
  assert.ok(!validateProposal(prop('city', 'Reno', 'my ssn is 123-45-6789 and I live in Reno'), src).ok);
});

test('schema: validateTurn keeps the good proposals, counts the rest, and needs a reply', () => {
  const t = validateTurn({ reply: 'Thanks Sam!', proposals: [prop('email', 'sam@example.com', 'sam@example.com'), prop('nope', 'x', 'Sam'), prop('email', 'sam@example.com', 'sam@example.com')] }, said);
  assert.strictEqual(t.proposals.length, 1);
  assert.deepStrictEqual(t.rejected.map(r => r.field), ['nope']);
  assert.throws(() => validateTurn({ reply: '' }, said), /empty/);
  assert.throws(() => validateTurn('x', said), /shape/);
  assert.deepStrictEqual(extractJson('Sure:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => extractJson('no json'), /expected form/);
});

test('mapping: proposals go to the extension profile keys and the Autopilot setting keys', () => {
  const ok = (f, v, q) => validateProposal(prop(f, v, q), said).proposal;
  const accepted = [ok('email', 'sam@example.com', 'sam@example.com'), ok('minHourly', 32, 'at least $32 an hour'), ok('workAuth', 'Require Sponsorship', 'I need sponsorship')];
  const keys = toStoreKeys(accepted, { profile: {}, autopilot: {} });
  assert.deepStrictEqual(keys.profile, { email: 'sam@example.com', workAuth: 'Require Sponsorship' });
  assert.deepStrictEqual(keys.autopilot, { minHourly: 32 });
  const facts = { field: 'resumeFacts', target: 'profile', append: true, new: 'Help desk at Acme, 2020-2023' };
  assert.strictEqual(toStoreKeys([facts], { profile: { resumeFacts: 'A+ certified' } }).profile.resumeFacts, 'A+ certified\nHelp desk at Acme, 2020-2023');
  assert.deepStrictEqual(toStoreKeys([facts], { profile: { resumeFacts: 'Help desk at Acme, 2020-2023' } }).profile, {});
  for (const [k, f] of Object.entries(FIELDS)) assert.ok(['profile', 'autopilot'].includes(f.target), k);
});

function fixture(answer) {
  const profile = { fullName: 'Old Name', apiKey: 'sk-ant-SECRET', ssn: '999-99-9999' };
  const ap = {};
  const store = { local: { get: (k) => (k == null ? { ...profile } : typeof k === 'string' ? { [k]: profile[k] } : Object.fromEntries(k.map(x => [x, profile[x]]))), set: (p) => Object.assign(profile, p) } };
  const data = { local: { get: () => ({ autopilotSettings: ap }), set: (p) => Object.assign(ap, p.autopilotSettings) } };
  const asked = [];
  const claudeCode = { ask: async (r) => { asked.push(r); return JSON.stringify(answer); } };
  return { a: makeAssistant({ claudeCode, store, data }), profile, ap, asked };
}

test('assistant: a turn proposes, nothing is saved until accept, and secrets never reach Claude', async () => {
  const f = fixture({ reply: 'Nice to meet you, Sam. Which city are you in?', proposals: [prop('fullName', 'Sam Lee', 'My name is Sam Lee'), prop('minHourly', 32, '$32 an hour')] });
  const r = await f.a.turn('My name is Sam Lee. I need at least $32 an hour.');
  assert.strictEqual(r.proposals.length, 2);
  assert.strictEqual(r.proposals[0].old, 'Old Name');
  assert.strictEqual(f.profile.fullName, 'Old Name');
  assert.ok(!f.asked[0].user.includes('SECRET') && !f.asked[0].user.includes('999-99'));
  const saved = f.a.accept([r.proposals[0].id, 9999]);
  assert.strictEqual(saved.count, 1);
  assert.strictEqual(f.profile.fullName, 'Sam Lee');
  assert.deepStrictEqual(f.ap, {});
  f.a.accept([r.proposals[1].id]);
  assert.strictEqual(f.ap.minHourly, 32);
  assert.strictEqual(f.a.accept([r.proposals[1].id]).count, 0);   // already used
});

test('assistant: preferences land on the keys finder and screen read, typed like Autopilot settings', async () => {
  const f = fixture({ reply: 'Noted.', proposals: [prop('minContractMonths', '6', '6 months'), prop('maxYearsAsked', 3, '3 years'), prop('allowPartTime', 'yes', 'part-time is fine'),
    prop('spokenLanguages', 'English, Spanish', 'English and Spanish'), prop('minHourly', 35, '$35 an hour')] });
  const r = await f.a.turn('Contracts of 6 months, at most 3 years asked, part-time is fine, English and Spanish, $35 an hour.');
  assert.strictEqual(r.proposals.length, 5);
  f.a.accept(r.proposals.map(p => p.id));
  assert.deepStrictEqual(f.ap, { minContractMonths: 6, maxYearsAsked: 3, allowPartTime: true, languages: 'English, Spanish', minHourly: 35 });
  assert.ok(!('contractLength' in FIELDS) && FIELDS.onsiteDays.target === 'autopilot');
  assert.strictEqual(toStoreKeys([{ field: 'onsiteDays', new: 2 }]).autopilot.onsiteDays, 2);
});

test('assistant: SSN offered in chat is refused with a plain line and not proposed', async () => {
  const f = fixture({ reply: 'Got it.', proposals: [prop('streetAddress', '123-45-6789', 'my ssn is 123-45-6789')] });
  const r = await f.a.turn('my ssn is 123-45-6789');
  assert.strictEqual(r.proposals.length, 0);
  assert.match(r.reply, /can't take Social Security/);
});

test('assistant: voice needs a Groq or OpenAI key, otherwise shows the dictation tip', async () => {
  const f = fixture({ reply: 'ok' });
  assert.strictEqual(f.a.voice().canTranscribe, false);
  await assert.rejects(f.a.transcribe(Buffer.from('abc'), 'audio/webm'), /Fn twice.*Win\+H/);
  f.profile.groqKey = 'gsk_abcdefghijk';
  let url;
  const g = makeAssistant({ claudeCode: {}, store: { local: { get: () => ({ groqKey: f.profile.groqKey }) } }, data: {}, fetchImpl: async (u) => { url = u; return { ok: true, json: async () => ({ text: ' hello there ' }) }; } });
  assert.deepStrictEqual(await g.transcribe(Buffer.from('abc'), 'audio/webm;codecs=opus'), { text: 'hello there' });
  assert.strictEqual(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
});

test('context: LaTeX stripped, empties omitted, resume capped, date included, secrets left out', () => {
  const { buildContext, resumeText, MAX_RESUME } = require('../src/main/assistant-context');
  const tex = '\\begin{document}\\section{Experience}\\resumeSubheading{Cisco}{Nov 2026 -- Present}{IT Engineer}{San Jose, CA}\\end{document}';
  const c = buildContext({ profile: { firstName: 'Sam', city: '', phone: null, ssn: '123', baseResumeTex: tex, groqKey: 'abcdefghijk' }, autopilot: { minHourly: 30, salary: '' }, resume: tex, now: new Date('2026-12-10T12:00:00Z') });
  assert.ok(c.includes('<today>2026-12-10</today>'));
  assert.ok(/Cisco \| Nov 2026 – Present/.test(c) && !c.includes('\\resumeSubheading'));
  assert.ok(c.includes('"firstName":"Sam"') && !c.includes('city') && !c.includes('phone') && !c.includes('123') && !c.includes('abcdefghijk') && !c.includes('begin{document}'));
  assert.ok(c.includes('"minHourly":30') && !c.includes('salary'));
  assert.ok(resumeText('x'.repeat(MAX_RESUME * 2)).length < MAX_RESUME + 20);
  assert.strictEqual(resumeText(''), '');
});

test('context: references, saved answers, work data and site names are included; secrets are not', () => {
  const { buildContext, MAX_TOTAL } = require('../src/main/assistant-context');
  const profile = { fullName: 'Sam', gender: 'Male', willingRelocate: 'No', availableStartDate: 'Immediately', certifications: 'Net+', degree: 'BS', ssn: '999-99-9999', apiKey: 'sk-SECRET', pdfBase64: 'JVBERi0xLjQ', dateOfBirth: '1990-01-01',
    references: [{ name: 'Ann Boss', title: 'Manager', company: 'Acme', phone: '555-0101', email: 'ann@acme.com', relationship: 'Supervisor' }],
    answerBank: 'Q: Why do you want to work here?\nA: I like ' + 'x'.repeat(2000) + '\n\nQ: Notice period?\nA: Two weeks' };
  const c = buildContext({ profile, autopilot: { minHourly: 30, groqKey: 'gk-SECRET' }, sites: { 'acme.wd1.myworkdayjobs.com': { email: 'a@b.c', created: true, password: 'pw-SECRET' } }, now: new Date('2026-12-10T12:00:00Z') });
  for (const need of ['Ann Boss', 'ann@acme.com', 'Why do you want to work here?', 'Two weeks', '"gender":"Male"', '"willingRelocate":"No"', 'Net+', 'acme.wd1.myworkdayjobs.com']) assert.ok(c.includes(need), need);
  for (const bad of ['999-99', 'SECRET', 'JVBERi', '1990-01-01', 'a@b.c']) assert.ok(!c.includes(bad), bad);
  assert.ok(!c.includes('x'.repeat(500)));   // long answer cut, not dropped
  assert.ok(c.length <= MAX_TOTAL + 100);
});
