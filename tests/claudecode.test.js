// Unit tests for claudecode.js: the filler's "Claude Code (your plan)" AI, with a stand-in for the CLI.

const test = require('node:test');
const assert = require('assert');
const os = require('os');
const { makeClaudeCode, explain } = require('../src/main/claudecode');

function fakeRun(reply, seen) {
  return (bin, args, opts, cb) => {
    let input = '';
    seen.push({ bin, args, opts, get input() { return input; } });
    setImmediate(() => cb(reply.err || null, reply.stdout || '', reply.stderr || ''));
    return { stdin: { end: (s) => { input = s; } } };
  };
}

test('claudecode: runs claude -p with no tools, no MCP, no session, in its own folder', async () => {
  const seen = [];
  const cc = makeClaudeCode({ userData: os.tmpdir(), locate: () => '/bin/claude', run: fakeRun({ stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"a":1}' }) }, seen) });
  const out = await cc.ask({ system: 'Fill forms.', user: 'Q?' });
  assert.strictEqual(out, '{"a":1}');
  const { bin, args, opts } = seen[0];
  assert.strictEqual(bin, '/bin/claude');
  assert.deepStrictEqual(args.slice(0, 3), ['-p', '--output-format', 'json']);
  for (const f of ['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(f), f);
  assert.strictEqual(args[args.indexOf('--tools') + 1], '');
  assert.strictEqual(args[args.indexOf('--system-prompt') + 1], 'Fill forms.');
  assert.ok(opts.cwd.endsWith('claude-code'));
  assert.strictEqual(seen[0].input, 'Q?');
});

test('claudecode: clear messages when it is missing, signed out, or over the limit', async () => {
  const missing = makeClaudeCode({ userData: os.tmpdir(), locate: () => null });
  await assert.rejects(missing.ask({ user: 'Q' }), /not installed/);
  const seen = [];
  const signedOut = makeClaudeCode({ userData: os.tmpdir(), locate: () => '/bin/claude',
    run: fakeRun({ stdout: JSON.stringify({ subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login' }) }, seen) });
  await assert.rejects(signedOut.ask({ user: 'Q' }), /not signed in/);
  assert.match(explain('Claude AI usage limit reached'), /usage limit/);
  await assert.rejects(missing.ask({ user: '' }), /Nothing to ask/);
});
