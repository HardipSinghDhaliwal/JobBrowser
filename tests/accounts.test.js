// Tests for Job Site Accounts' pure parts: the activation-link host check, the sign-in wording,
// and reading a verification link from Gmail. The pages themselves run in tests/e2e/smoke.test.js.

const test = require('node:test');
const assert = require('assert');
const { activationUrl, NO_ACCOUNT, VERIFY } = require('../src/main/accounts');
const { makeGmailCode } = require('../src/main/gmailcode');

const PAGE = 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/Engineer_R1/apply';

test('activationUrl: only an https activation link to the tenant host being signed in to', () => {
  const ok = 'https://acme.wd5.myworkdayjobs.com/Careers/activate/abc123/?redirect=%2FCareers%2Fjob';
  assert.strictEqual(activationUrl(ok, PAGE), ok);
  for (const bad of [
    'https://evil.example.com/Careers/activate/abc123/',                       // not Workday
    'https://acme.wd5.myworkdayjobs.com.evil.com/Careers/activate/abc123/',   // lookalike
    'https://other.wd5.myworkdayjobs.com/Careers/activate/abc123/',           // another tenant
    'https://acme.wd1.myworkdayjobs.com/Careers/activate/abc123/',            // another data centre
    'http://acme.wd5.myworkdayjobs.com/Careers/activate/abc123/',             // not https
    'https://user:pw@acme.wd5.myworkdayjobs.com/Careers/activate/abc123/',    // credentials in the URL
    'https://acme.wd5.myworkdayjobs.com/Careers/unsubscribe/abc123/',         // not an activation link
    'javascript:alert(1)', '', null, undefined
  ]) assert.strictEqual(activationUrl(bad, PAGE), null, String(bad));
  assert.strictEqual(activationUrl(ok, 'not a url'), null);
});

test('activationUrl: on myworkdaysite.com the tenant in the path must match as well', () => {
  const page = 'https://wd3.myworkdaysite.com/recruiting/acme/Careers/job/x';
  const ok = 'https://wd3.myworkdaysite.com/recruiting/acme/Careers/activate/tok/?redirect=x';
  assert.strictEqual(activationUrl(ok, page), ok);
  assert.strictEqual(activationUrl('https://wd3.myworkdaysite.com/recruiting/other/Careers/activate/tok/', page), null);
  assert.strictEqual(activationUrl('https://wd3.myworkdaysite.com/Careers/activate/tok/', page), null);
});

test('wording: Workday wrong-password and verify messages are recognised', () => {
  assert.ok(NO_ACCOUNT.test('You may have entered the wrong email address or password or your account might be locked'));
  assert.ok(VERIFY.test('Verify your candidate account'));
  assert.ok(!NO_ACCOUNT.test('Sign In with email'));
});

const b64 = (t) => Buffer.from(t).toString('base64url');
function gmailWith(messages) {
  const fetchImpl = async (url) => {
    const m = /messages\/(\w+)\?/.exec(url);
    const body = m ? messages.find(x => x.id === m[1]) : { messages: messages.map(x => ({ id: x.id })) };
    return { status: 200, ok: true, json: async () => body };
  };
  const data = { local: { get: () => ({ gmailCodeToken: { token: 't', exp: Date.now() + 3600000 } }), set() {}, remove() {} } };
  return makeGmailCode({ store: { local: { get: () => ({}) } }, data, oauth: {}, fetchImpl });
}

test('gmail link: returns the first link the caller accepts from the newest matching mail, ignoring old mail', async () => {
  const html = '<a href="https://acme.wd5.myworkdayjobs.com/Careers/activate/tok/?a=1&amp;b=2">Verify</a> https://other.example.com/x';
  const g = gmailWith([
    { id: 'old', internalDate: String(Date.now() - 3600000), payload: { mimeType: 'text/html', body: { data: b64(html) } } },
    { id: 'new', internalDate: String(Date.now()), payload: { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64('hello') } }, { mimeType: 'text/html', body: { data: b64(html) } }] } }
  ]);
  const got = await g.link({ sinceMs: Date.now() - 60000, waitMs: 0, accept: (u) => activationUrl(u, PAGE) });
  assert.strictEqual(got, 'https://acme.wd5.myworkdayjobs.com/Careers/activate/tok/?a=1&b=2');
  await assert.rejects(g.link({ sinceMs: Date.now() - 60000, waitMs: 0, accept: () => null }), /No verification email/);
});
