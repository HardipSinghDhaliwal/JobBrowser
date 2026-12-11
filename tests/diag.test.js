// Unit tests for diag.js (redaction, step logs, why-stuck) and report.js (bundle, zip, mailto).

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { redact, knownOf, makeRing, makeLogs, whyStuck, bannersFromText } = require('../src/main/diag');
const report = require('../src/main/report');

const profile = { email: 'harry.singh@gmail.com', phone: '(415) 555-0134', streetAddress: '742 Evergreen Terrace', ssn: '999-12-3456', fullName: 'Harry Singh', resume: 'x'.repeat(500) };
const secrets = { accountPassword: 'Job-Sites-Only-42!', accountEmail: 'apply.me@outlook.com', apiKey: 'sk-ant-api03-ABCDEFGHIJKLMNOP', bankAccount: '123456789012' };
const known = knownOf(profile, secrets);

test('redact: saved password, api keys and ssn never survive, anywhere in the text', () => {
  const out = redact('typed Job-Sites-Only-42! then sk-ant-api03-ABCDEFGHIJKLMNOP and 999-12-3456 and 123456789012', known);
  for (const bad of ['Job-Sites-Only-42!', 'sk-ant-api03', '999-12-3456', '123456789012']) assert.ok(!out.includes(bad), bad);
});

test('redact: knownOf picks secrets by key, skips blobs and non-strings', () => {
  assert.ok(known.secrets.includes('Job-Sites-Only-42!') && known.secrets.includes('999-12-3456'));
  assert.ok(!known.secrets.includes(profile.resume) && !known.secrets.some(s => s.length > 200));
  assert.deepStrictEqual(known.emails.sort(), ['apply.me@outlook.com', 'harry.singh@gmail.com']);
  assert.deepStrictEqual(knownOf({ n: 3, a: null }), { secrets: [], emails: [], phones: [], streets: [] });
});

test('redact: emails are masked to h***@gmail.com style, including unknown ones', () => {
  assert.strictEqual(redact('mail harry.singh@gmail.com or hr@acme.co.uk', known), 'mail h***@gmail.com or h***@acme.co.uk');
  assert.strictEqual(redact('h***@gmail.com', known), 'h***@gmail.com');
  assert.strictEqual(redact('a@b.com', known, { mailbox: false }), 'a@b.com');
});

test('redact: phone numbers in any common shape', () => {
  for (const p of ['(415) 555-0134', '415-555-0134', '415.555.0134', '+1 415 555 0134', '4155550134', '+1 (650) 111-2222']) {
    const out = redact(`call ${p} now`, known);
    assert.ok(!/\d{3}\D{0,3}\d{4}/.test(out), `${p} -> ${out}`);
  }
});

test('redact: street address, known and generic', () => {
  assert.ok(!redact('I live at 742 Evergreen Terrace, Springfield', known).includes('742'));
  const out = redact('Ship to 1600 Amphitheatre Pkwy and 55 Main Street Apt 4', {});
  assert.ok(!out.includes('1600') && !out.includes('55 Main'));
});

test('redact: ssn-like and bank-like numbers', () => {
  assert.strictEqual(redact('SSN 123-45-6789', {}), 'SSN [ssn]');
  assert.ok(!redact('routing 021000021 account 000123456789', {}).match(/\d{6}/));
  assert.ok(!redact('card 4111 1111 1111 1111', {}).includes('4111'));
  assert.ok(!redact('DE89370400440532013000', {}).includes('3704'));
  assert.ok(!redact('ssn: 123456789', {}).includes('123456789'));
});

test('redact: authorization headers, bearer tokens, JWTs, key=value secrets', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456';
  const out = redact(`Authorization: Bearer abc.def-123456789\nBearer zzzzzzzzzzzz1 ${jwt} password=hunter22 token: t0ken-value api_key=AKIAxxxx ghp_abcdefghijklmnopqrstuv`, {});
  for (const bad of ['abc.def-123456789', 'zzzzzzzzzzzz1', jwt, 'hunter22', 't0ken-value', 'AKIAxxxx', 'ghp_abcdef']) assert.ok(!out.includes(bad), bad);
  assert.ok(/Authorization: \[hidden\]/.test(out));
});

test('redact: leaves ordinary job text, dates and pay alone', () => {
  const t = 'Posted 2026-12-09. Pay $85000 - $110000 a year. Req 12345. Zip 94105. Help desk, Windows 11.';
  assert.strictEqual(redact(t, {}), t);
});

test('ring buffer: capped, oldest dropped, load keeps the newest', () => {
  const r = makeRing(3);
  for (let i = 0; i < 5; i++) r.push({ text: 'l' + i });
  assert.deepStrictEqual(r.items().map(x => x.text), ['l2', 'l3', 'l4']);
  r.load([1, 2, 3, 4, 5]);
  assert.deepStrictEqual(r.items(), [3, 4, 5]);
  assert.strictEqual(r.size(), 3);
});

test('logs: per-job cap of 300, newest jobs kept, secrets redacted, persists and reloads', () => {
  let t = 1000;
  const L = makeLogs({ cap: 300, keepJobs: 2, known: () => known, now: () => t++ });
  for (let i = 0; i < 350; i++) L.add('a', 'step ' + i);
  assert.strictEqual(L.count('a'), 300);
  assert.strictEqual(L.lines('a')[0].text, 'step 50');
  L.add('b', 'typed Job-Sites-Only-42! into the box', 'warn');
  assert.ok(!L.lines('b')[0].text.includes('Job-Sites'));
  assert.strictEqual(L.lines('b')[0].level, 'warn');
  L.add('c', 'x');
  assert.deepStrictEqual(L.ids(), ['b', 'c']);
  L.add('b', 'again');               // touching b makes it the newest
  L.add('d', 'x');
  assert.deepStrictEqual(L.ids(), ['b', 'd']);
  L.setExtra('b', { why: 'because', shot: 'AAAA' });
  const M = makeLogs({ cap: 2 });
  M.load(JSON.parse(JSON.stringify(L.dump())));
  assert.strictEqual(M.extra('b').why, 'because');
  assert.strictEqual(M.count('b'), 2);
  assert.strictEqual(M.count('nope'), 0);
});

test('why stuck: hand-over reasons in plain English', () => {
  assert.match(whyStuck({ message: 'CAPTCHA: solve it yourself, then press Continue.' }), /CAPTCHA/);
  assert.match(whyStuck({ message: 'Sign-in or account page: sign in yourself, or turn on Job Site Accounts' }), /sign in or create an account/);
  assert.match(whyStuck({ message: 'This page needs a signature drawn by hand: sign it, then press Continue.' }), /signature/);
  assert.match(whyStuck({ note: 'Its tab was closed: run it again.' }), /tab was closed/);
});

test('why stuck: adds the page banners and Error lines, once each, at most three', () => {
  const pageText = 'Apply for IT Support\nError: Please enter a valid phone number\nName\nError: Please enter a valid phone number\nError: Resume is required\nErrors found\nError three\nError four';
  const out = whyStuck({ message: '2 fields on this page need you (marked * above). Fill them, then press Continue.', banners: ['Email is invalid: Enter a real address', 'Email is invalid: enter a real address'], pageText });
  assert.match(out, /need you/);
  assert.match(out, /The page says: Email is invalid: Enter a real address · Error: Please enter a valid phone number · Error: Resume is required\./);
  assert.strictEqual((out.match(/·/g) || []).length, 2);
});

test('why stuck: falls back to open questions, then the note, then a plain admission', () => {
  assert.match(whyStuck({ todo: ['Why us?', 'Salary'] }), /2 questions are left.*Why us/);
  assert.match(whyStuck({ note: 'Still missing: Last name' }), /Still missing: Last name/);
  assert.match(whyStuck({}), /did not say why/);
  assert.deepStrictEqual(bannersFromText('ok\nError: bad zip\nerrors everywhere is fine\n  Error in field'), ['Error: bad zip', 'Error in field']);
});

test('report: every section is redacted, the screenshot is carried, errors listed', () => {
  const sections = report.build({
    env: { version: '0.3.0', os: 'darwin 25' }, job: { title: 'IT Support', company: 'Acme', ats: 'greenhouse', url: 'https://x.test/j?email=harry.singh@gmail.com', status: 'needs-you' },
    logs: [{ t: 0, text: 'typed Job-Sites-Only-42! for (415) 555-0134', level: 'warn' }], page: { text: 'Name: Harry\nSSN 123-45-6789\n742 Evergreen Terrace\n' + 'z'.repeat(30000), shot: 'QUJD' },
    errors: [{ t: 0, text: 'Authorization: Bearer abcdefghijkl1234' }], status: { status: 'review', message: 'CAPTCHA' }, why: 'A CAPTCHA is showing.', known });
  assert.deepStrictEqual(sections.map(s => s.id), ['summary', 'steps', 'page', 'errors', 'shot']);
  const all = sections.map(s => s.text || '').join('\n');
  for (const bad of ['Job-Sites', '555-0134', '123-45-6789', 'Evergreen', 'abcdefghijkl1234', 'harry.singh@']) assert.ok(!all.includes(bad), bad);
  assert.ok(sections.find(s => s.id === 'page').text.length <= report.TEXT_CAP);
  assert.match(sections[0].text, /0\.3\.0 on darwin 25/);
});

test('report: mailto carries only the summary; zip is a valid archive of the sections', () => {
  const sections = report.build({ env: { version: '1', os: 'mac' }, job: null, logs: [], page: { shot: Buffer.from('JPEGDATA').toString('base64') }, errors: [], status: {}, known });
  const url = report.mailto(sections, '/Users/x/Downloads/r.zip');
  assert.ok(url.startsWith('mailto:') && url.includes('subject=') && !url.includes('Step%20log'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-zip-'));
  const file = path.join(dir, 'r.zip');
  fs.writeFileSync(file, report.zip(report.filesOf(sections)));
  try {
    const listing = execFileSync('unzip', ['-l', file]).toString();
    assert.ok(/summary\.txt/.test(listing) && /steps\.txt/.test(listing) && /screenshot\.jpg/.test(listing));
    execFileSync('unzip', ['-tq', file]);   // every CRC checks out
    assert.strictEqual(execFileSync('unzip', ['-p', file, 'screenshot.jpg']).toString(), 'JPEGDATA');
  } catch (e) { if (e.code !== 'ENOENT') throw e; }   // no unzip on this machine: skip the archive check
  assert.strictEqual(report.crc32(Buffer.from('123456789')), 0xcbf43926);
});
