const test = require('node:test');
const assert = require('node:assert');
const a = require('../src/main/answers');

test('contact step: line 2 empty, phone digits, country and phone type', () => {
  const v = a.values({ phone: '555-010-0199', streetAddress: '1 Main St', city: 'Fresno', zipCode: '93720' });
  const t = a.textRules(v), c = a.choiceRules(v);
  assert.strictEqual(a.pickText(t, 'Street Address*'), '1 Main St');
  assert.strictEqual(a.pickText(t, 'Address Line 2'), null);
  assert.strictEqual(a.pickText(t, 'Primary Phone Number*'), '5550100199');
  assert.strictEqual(a.pickChoice(c, 'Country*', ['Select', 'UNITED KINGDOM', 'UNITED STATES']), 'UNITED STATES');
  assert.strictEqual(a.pickChoice(c, 'Type*', ['Home', 'Mobile', 'Work']), 'Mobile');
});

test('work authorization vs sponsorship need, non-compete left alone', () => {
  const c = a.choiceRules(a.values({}));
  const pick = (q) => a.pickChoice(c, q, ['Yes', 'No']);
  assert.strictEqual(pick('Are you authorized to legally work in the United States both now and in the future without sponsorship of any kind? [Work authorization is a prerequisite to consideration for this role.]'), 'Yes');
  assert.strictEqual(pick('Will you now or in the future require sponsorship for employment visa status?'), 'No');
  assert.strictEqual(pick('Are you legally authorized to work in the United States?'), 'Yes');
  assert.strictEqual(pick('Do you require visa sponsorship?'), 'No');
  assert.strictEqual(pick('Are you authorized to work in the US without the need for employer sponsorship?'), 'Yes');
  assert.strictEqual(pick('Have you signed a non-compete with your current employer?'), null);
});

test('years of experience: generic uses yearsExp, a named tool answers from the resume', () => {
  const v = a.values({ yearsExp: '3', resumeFacts: 'Desktop support: Active Directory, Windows 10/11, Intune, ServiceNow.' });
  const t = a.textRules(v), y = (q) => a.pickText(t, q);
  assert.strictEqual(y('How many years of work experience do you have with Salesforce.com?'), '0');
  assert.strictEqual(y('How many years of experience do you have with Active Directory?'), '1');
  assert.strictEqual(y('How many years of experience do you have with Windows Server?'), '0');
  assert.strictEqual(y('How many years of professional experience do you have?'), '3');
  assert.strictEqual(y('How many years of experience do you have in IT support / help desk?'), '3');
  assert.strictEqual(y('Years of relevant experience'), '3');
  const vs = a.values({ yearsExp: '3', skillYears: { Salesforce: 2 } });
  assert.strictEqual(a.pickText(a.textRules(vs), 'Years of experience with Salesforce?'), '2');
  const w = a.wrongRules(v).find(([re, bad]) => re.test('Years of experience with VMware?') && bad('3', 'Years of experience with VMware?'));
  assert.strictEqual(w[2]('3', 'Years of experience with VMware?'), '0');
});

test('years of experience dropdown follows the named tool', () => {
  const v = a.values({ yearsExp: '3' }), c = a.choiceRules(v), o = ['0-1 years', '2-4 years', '5+ years'];
  assert.strictEqual(a.pickChoice(c, 'How many years of experience do you have with Salesforce?', o), '0-1 years');
  assert.strictEqual(a.pickChoice(c, 'How many years of professional experience do you have?', o), '2-4 years');
});

test('certification questions: Yes only for a held cert, driver license untouched', () => {
  const v = a.values({ certNames: 'CompTIA Security+', baseResumeTex: 'CompTIA Security+ (SY0-701), help desk, data+ analytics' });
  const c = a.choiceRules(v), pick = (q) => a.pickChoice(c, q, ['Yes', 'No']);
  assert.strictEqual(pick('Do you have the following license or certification: CompTIA A+?'), 'No');
  assert.strictEqual(pick('Do you have the following license or certification: CompTIA Security+?'), 'Yes');
  assert.strictEqual(pick('Do you have the following license or certification: Comptia Network+?'), 'No');
  assert.strictEqual(pick('Do you have the following license or certification: CompTIA A+ or Network+?'), 'No');
  assert.strictEqual(pick('Do you have the following license or certification: CompTIA A+ or Security+?'), 'Yes');
  assert.strictEqual(pick('Are you CCNA certified?'), 'No');
  assert.strictEqual(pick('Do you hold a Security+ certification?'), 'Yes');
  assert.strictEqual(pick("Do you have a valid driver's license?"), 'Yes');
  assert.ok(a.recheck('Do you have the following license or certification: CompTIA A+?'));
  assert.ok(!a.recheck("Do you have a valid driver's license?"));
});

test('EEO answers come from the profile only', () => {
  const pick = (profile, q, opts, ap) => a.pickChoice(a.choiceRules(a.values(profile, ap)), q, opts);
  const G = ['Male', 'Female', 'Decline to self identify'], H = ['Yes', 'No', "I don't wish to answer"];
  const R = ['Asian', 'White', 'Black or African American', 'I do not wish to answer'];
  const V = ['I am not a protected veteran', 'I identify as one or more protected veteran', "I don't wish to answer"];
  const D = ['Yes, I have a disability', "No, I don't have a disability", "I don't wish to answer"];
  const she = { gender: 'Female', race: 'White', ethnicity: 'Hispanic or Latino', veteranStatus: 'I am a protected veteran', disabilityStatus: 'Yes' };
  assert.strictEqual(pick(she, 'Gender', G), 'Female');
  assert.strictEqual(pick(she, 'Race', R), 'White');
  assert.strictEqual(pick(she, 'Are you Hispanic/Latino?', H), 'Yes');
  assert.strictEqual(pick(she, 'Veteran status', V), 'I identify as one or more protected veteran');
  assert.strictEqual(pick(she, 'Disability status', D), 'Yes, I have a disability');
  assert.strictEqual(pick({}, 'Gender', G), 'Decline to self identify');
  assert.strictEqual(pick({}, 'Race', R), 'I do not wish to answer');
  assert.strictEqual(pick({}, 'Are you Hispanic/Latino?', H), "I don't wish to answer");
  assert.strictEqual(pick({}, 'Veteran status', V), "I don't wish to answer");
  assert.strictEqual(pick({}, 'Disability status', D), "I don't wish to answer");
  assert.strictEqual(pick({}, 'Gender', ['Male', 'Female']), null);
  const me = { gender: 'Male', race: 'Asian', ethnicity: 'Not Hispanic or Latino', veteranStatus: 'I am not a veteran', disabilityStatus: 'No' };
  assert.strictEqual(pick(me, 'Gender', G), 'Male');
  assert.strictEqual(pick(me, 'Race', R), 'Asian');
  assert.strictEqual(pick(me, 'Are you Hispanic/Latino?', H), 'No');
  assert.strictEqual(pick(me, 'Veteran status', V), 'I am not a protected veteran');
  assert.strictEqual(pick(me, 'Disability status', D), "No, I don't have a disability");
});
