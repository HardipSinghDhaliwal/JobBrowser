// Unit tests for setup.js and anthropic.js: CLI detection parsing, install command, secret masking, API-key fallback.

const test = require('node:test');
const assert = require('assert');
const os = require('os');
const { makeSetup, installCommand, parseAuthStatus, parseVersion, findSignInUrl, explainInstall } = require('../src/main/setup');
const { maskSecret, looksLikeKey, askAnthropic, MODEL } = require('../src/main/anthropic');
const { makeClaudeCode } = require('../src/main/claudecode');

const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789wxyz';

test('setup: parses `claude auth status` for signed in, signed out and garbage', () => {
  const on = parseAuthStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro', email: 'a@b.c', orgId: 'x' }));
  assert.deepStrictEqual(on, { signedIn: true, method: 'claude.ai', plan: 'pro' });
  assert.ok(!JSON.stringify(on).includes('a@b.c'));
  assert.strictEqual(parseAuthStatus(JSON.stringify({ loggedIn: false }), 1).signedIn, false);
  assert.strictEqual(parseAuthStatus('', 1).signedIn, false);
  assert.strictEqual(parseAuthStatus('Logged in as someone', 0).signedIn, true);
  assert.strictEqual(parseAuthStatus('Not logged in', 0).signedIn, false);
  assert.strictEqual(parseVersion('2.1.311 (Claude Code)'), '2.1.311');
  assert.strictEqual(parseVersion('boom'), '');
});

test('setup: install commands are the official ones, sign-in links are limited to Anthropic', () => {
  assert.strictEqual(installCommand('darwin').display, 'curl -fsSL https://claude.ai/install.sh | bash');
  assert.deepStrictEqual(installCommand('linux').args, ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']);
  assert.match(installCommand('win32').display, /irm https:\/\/claude\.ai\/install\.ps1 \| iex/);
  assert.strictEqual(findSignInUrl('Open https://claude.ai/oauth/authorize?x=1 to sign in'), 'https://claude.ai/oauth/authorize?x=1');
  assert.strictEqual(findSignInUrl('Open https://evil.example/claude.ai/ now'), '');
  assert.match(explainInstall('curl: (6) Could not resolve host'), /internet/);
});

test('secrets: masking hides the middle and short strings', () => {
  assert.strictEqual(maskSecret(KEY), 'sk-ant-…wxyz');
  assert.ok(!maskSecret(KEY).includes('ABCDEF'));
  assert.strictEqual(maskSecret('short'), '••••••••');
  assert.strictEqual(maskSecret(''), '');
  assert.ok(looksLikeKey(KEY));
  assert.ok(!looksLikeKey('sk-ant-'));
  assert.ok(!looksLikeKey('hello world'));
});

function fakeStore(init = {}) {
  const data = { ...init };
  return { local: { get: (k) => (typeof k === 'string' ? (k in data ? { [k]: data[k] } : {}) : { ...data }), set: (p) => Object.assign(data, p), remove: (k) => { delete data[k]; } }, data };
}
function fakeRun(table) {
  return (bin, args, opts, cb) => {
    const r = table(args) || {};
    setImmediate(() => cb(r.err || null, r.stdout || '', r.stderr || ''));
    return {};
  };
}

test('setup: status detects missing, signed-out and signed-in', async () => {
  const mk = (bin, auth) => makeSetup({ claudeCode: { find: () => bin }, store: fakeStore(), userData: os.tmpdir(),
    run: fakeRun((a) => (a[0] === '--version' ? { stdout: '2.1.0 (Claude Code)' } : { stdout: JSON.stringify(auth) })) });
  const none = await mk(null, {}).status();
  assert.strictEqual(none.cli.installed, false);
  assert.strictEqual(none.ready, false);
  const out = await mk('/bin/claude', { loggedIn: false }).status();
  assert.deepStrictEqual([out.cli.installed, out.cli.signedIn, out.ready], [true, false, false]);
  const on = await mk('/bin/claude', { loggedIn: true, subscriptionType: 'max' }).status();
  assert.deepStrictEqual([on.cli.signedIn, on.cli.plan, on.ready, on.cli.version], [true, 'max', true, '2.1.0']);
  assert.match(on.summary, /ready/i);
});

test('setup: installing needs an explicit confirm; the key is saved encrypted-store side and only shown masked', async () => {
  const store = fakeStore();
  const s = makeSetup({ claudeCode: { find: () => null }, store, userData: os.tmpdir(), run: fakeRun(() => ({})) });
  assert.throws(() => s.startInstall(false), /confirm/i);
  assert.throws(() => s.saveKey('not a key'), /does not look like/);
  const v = s.saveKey(KEY);
  assert.strictEqual(store.data.apiKey, KEY);
  assert.ok(v.apiKey.set);
  assert.ok(!JSON.stringify(v).includes('ABCDEFGHIJ'));
  assert.ok(!s.clearKey().apiKey.set);
});

test('anthropic: calls the Messages API with the default model and a clear error for a bad key', async () => {
  let seen;
  const ok = async (url, opts) => { seen = { url, opts }; return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: 'hi' }] }) }; };
  assert.strictEqual(await askAnthropic({ key: KEY, system: 's', user: 'u', fetchImpl: ok }), 'hi');
  assert.strictEqual(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.strictEqual(JSON.parse(seen.opts.body).model, MODEL);
  assert.strictEqual(MODEL, 'claude-sonnet-5-5');
  const bad = async () => ({ ok: false, status: 401, text: async () => 'nope' });
  await assert.rejects(askAnthropic({ key: KEY, user: 'u', fetchImpl: bad }), (e) => /not accepted/.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(askAnthropic({ key: 'x', user: 'u' }), /API key/);
});

test('claudecode: falls back to the API key when the CLI is missing or signed out', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: 'text', text: 'from api' }] }) });
  const missing = makeClaudeCode({ userData: os.tmpdir(), locate: () => null, apiKey: () => KEY, fetchImpl });
  assert.strictEqual(await missing.ask({ user: 'Q' }), 'from api');
  const run = (bin, args, opts, cb) => { setImmediate(() => cb(null, JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' }), '')); return { stdin: { end() {} } }; };
  const out = makeClaudeCode({ userData: os.tmpdir(), locate: () => '/bin/claude', run, apiKey: () => KEY, fetchImpl });
  assert.strictEqual(await out.ask({ user: 'Q' }), 'from api');
  const noKey = makeClaudeCode({ userData: os.tmpdir(), locate: () => null });
  await assert.rejects(noKey.ask({ user: 'Q' }), /not installed/);
});
