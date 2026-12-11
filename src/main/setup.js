// setup.js — one-click setup for people who never open a terminal.
//
//   status     is Claude Code installed? signed in? is an API key saved? is Agent mode registered?
//   install    runs Anthropic's official installer in the background (only after an explicit confirm)
//   login      runs `claude auth login` so the browser sign-in page opens, and notices when it is done
//   saveKey    keeps a pasted Anthropic API key in the encrypted store (the extension's `apiKey`)
//   register   runs `claude mcp add …` so Claude Code can drive JobBrowser's tabs (Agent mode)
//   health     CLI found, signed in, a test prompt works, the MCP server answers
//
// Sign-in tokens belong to Claude Code and are never read, stored or logged here:
// we only ask `claude auth status` whether the person is signed in. API keys are
// never put in a log line, an error message or a state sent to a page (only masked).

const os = require('os');
const { execFile, spawn: nodeSpawn } = require('child_process');
const { maskSecret, looksLikeKey } = require('./anthropic');

const SIGNIN_HOSTS = /^https:\/\/(claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)\//;
const DOCS = 'https://docs.claude.com/en/docs/claude-code/setup';
const LOGIN_MS = 5 * 60 * 1000;
const POLL_MS = 2000;

// The official installers (Anthropic's setup guide). Shown to the person word for word before they confirm.
function installCommand(platform = process.platform) {
  if (platform === 'win32') {
    const line = 'irm https://claude.ai/install.ps1 | iex';
    return { display: `powershell -NoProfile -Command "${line}"`, file: 'powershell.exe', args: ['-NoProfile', '-Command', line] };
  }
  const line = 'curl -fsSL https://claude.ai/install.sh | bash';
  return { display: line, file: '/bin/bash', args: ['-c', line] };
}

// `claude auth status --json` → { signedIn, method, plan }. Never returns the email or ids.
function parseAuthStatus(stdout, exitCode = 0) {
  let j = null;
  try { j = JSON.parse(String(stdout || '').trim()); } catch (_) {}
  if (j && typeof j === 'object') {
    const signedIn = j.loggedIn === true;
    return { signedIn, method: signedIn ? String(j.authMethod || '') : '', plan: signedIn ? String(j.subscriptionType || '') : '' };
  }
  const t = String(stdout || '');
  if (exitCode === 0 && /logged in|signed in/i.test(t) && !/not logged in|not signed in/i.test(t)) return { signedIn: true, method: '', plan: '' };
  return { signedIn: false, method: '', plan: '' };
}

// "2.1.311 (Claude Code)" → "2.1.311"
const parseVersion = (s) => (/(\d+\.\d+\.\d+)/.exec(String(s || '')) || [])[1] || '';

// The first sign-in address the CLI prints, if it is one of Anthropic's.
function findSignInUrl(text) {
  const m = /https:\/\/[^\s"'<>]+/.exec(String(text || ''));
  return m && SIGNIN_HOSTS.test(m[0]) ? m[0] : '';
}

// Plain-English version of an install failure.
function explainInstall(text, code) {
  const t = String(text || '');
  if (/could not resolve|network|timed out|unreachable|ENOTFOUND|curl: \(6\)|curl: \(7\)|curl: \(28\)/i.test(t)) return 'The installer could not reach the internet. Check your connection and try again.';
  if (/permission denied|EACCES/i.test(t)) return 'The installer was not allowed to write to your computer. Try the manual steps below.';
  if (/not supported|unsupported/i.test(t)) return 'This computer type is not supported by the installer.';
  return `The installer stopped before finishing${code != null ? ` (code ${code})` : ''}. Try again, or follow the manual steps below.`;
}

const tail = (lines, n = 60) => lines.slice(-n);

function makeSetup({ claudeCode, store, agent, userData = os.tmpdir(), run = execFile, spawn = nodeSpawn, fetchImpl = fetch, openExternal = () => {}, report = () => {}, platform = process.platform }) {
  let install = { status: 'idle', lines: [], error: '' };
  let login = { status: 'idle', url: '', error: '' };
  let installChild = null, loginChild = null, loginTimer = null;
  let cached = null;
  const cwd = userData;

  const push = () => { try { report(view()); } catch (_) {} };
  const apiKey = () => String(store.local.get('apiKey').apiKey || '');

  const exec = (bin, args, opts = {}) => new Promise((resolve) => {
    run(bin, args, { cwd, timeout: opts.timeout || 15000, maxBuffer: 1024 * 1024, env: process.env }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), timedOut: !!(err && err.killed) }));
  });

  // What the computer has now: one cheap, non-interactive check.
  async function detect() {
    const bin = claudeCode.find();
    if (!bin) return (cached = { installed: false, path: '', version: '', signedIn: false, method: '', plan: '', problem: '' });
    const [v, a] = await Promise.all([exec(bin, ['--version'], { timeout: 8000 }), exec(bin, ['auth', 'status', '--json'], { timeout: 12000 })]);
    const auth = parseAuthStatus(a.stdout, a.code);
    const problem = a.timedOut ? 'Claude Code did not answer in time.' : !a.stdout && a.code ? 'Claude Code could not check sign-in.' : '';
    return (cached = { installed: true, path: bin, version: parseVersion(v.stdout), ...auth, problem });
  }

  function view() {
    const c = cached || { installed: null, signedIn: null };
    const key = apiKey();
    const ag = agent ? agent.state() : { on: false };
    const ready = (c.installed && c.signedIn) || looksLikeKey(key);
    let summary = 'Checking…';
    if (c.installed === false) summary = looksLikeKey(key) ? 'Using your Anthropic API key.' : 'Claude is not set up on this computer yet.';
    else if (c.installed && !c.signedIn) summary = looksLikeKey(key) ? 'Using your Anthropic API key. Sign in to use your Claude plan instead.' : 'Claude is installed but you are not signed in.';
    else if (c.installed && c.signedIn) summary = `You are signed in${c.plan ? ` (Claude ${c.plan})` : ''}. Everything is ready.`;
    return {
      platform, ready: !!ready, summary, docs: DOCS, installCommand: installCommand(platform).display,
      cli: { installed: c.installed, signedIn: c.signedIn, plan: c.plan || '', version: c.version || '', problem: c.problem || '', details: c.path || '' },
      apiKey: { set: looksLikeKey(key), masked: looksLikeKey(key) ? maskSecret(key) : '' },
      agent: { on: !!ag.on, error: ag.error || '' },
      install: { ...install, lines: tail(install.lines, 12) }, login: { ...login }
    };
  }

  async function status() { await detect(); return view(); }

  // ── install ──────────────────────────────────────────────────────────────
  function startInstall(confirmed) {
    if (confirmed !== true) throw new Error('Click Install to confirm first.');
    if (install.status === 'running') return view();
    const cmd = installCommand(platform);
    install = { status: 'running', lines: [`Running: ${cmd.display}`], error: '' };
    let output = '';
    const onData = (d) => {
      output += d;
      install.lines.push(...String(d).split(/\r?\n/).filter(Boolean).map(l => l.slice(0, 300)));
      install.lines = tail(install.lines, 200);
      push();
    };
    try {
      installChild = spawn(cmd.file, cmd.args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      install = { status: 'failed', lines: install.lines, error: explainInstall(e.message) };
      push(); return view();
    }
    installChild.stdout.on('data', onData);
    installChild.stderr.on('data', onData);
    installChild.on('error', (e) => { installChild = null; install = { status: 'failed', lines: install.lines, error: explainInstall(e.message) }; push(); });
    installChild.on('close', async (code) => {
      installChild = null;
      if (install.status === 'failed') return;
      const d = await detect();
      if (code === 0 && d.installed) install = { status: 'done', lines: install.lines, error: '' };
      else install = { status: 'failed', lines: install.lines, error: explainInstall(output, code) };
      push();
    });
    push();
    return view();
  }

  function cancelInstall() {
    if (installChild) { installChild.kill(); installChild = null; }
    install = { status: 'idle', lines: [], error: '' };
    push();
    return view();
  }

  // ── sign in ──────────────────────────────────────────────────────────────
  function endLogin(next) {
    clearInterval(loginTimer); loginTimer = null;
    if (loginChild) { try { loginChild.kill(); } catch (_) {} loginChild = null; }
    login = next;
    push();
  }

  async function startLogin() {
    if (login.status === 'waiting') return view();
    const bin = claudeCode.find();
    if (!bin) throw new Error('Install Claude first, then sign in.');
    login = { status: 'waiting', url: '', error: '' };
    const started = Date.now();
    try {
      // Output is read only to find the sign-in web address (never a token) and is not kept.
      loginChild = spawn(bin, ['auth', 'login', '--claudeai'], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      endLogin({ status: 'failed', url: '', error: 'Could not start the sign-in. Try the manual steps below.' });
      return view();
    }
    const sniff = (d) => { const u = findSignInUrl(d); if (u && !login.url) { login = { ...login, url: u }; push(); } };
    loginChild.stdout.on('data', sniff);
    loginChild.stderr.on('data', sniff);
    loginChild.on('error', () => endLogin({ status: 'failed', url: '', error: 'Could not start the sign-in. Try the manual steps below.' }));
    loginChild.on('close', async () => {
      loginChild = null;
      if (login.status !== 'waiting') return;
      const d = await detect();
      endLogin(d.signedIn ? { status: 'done', url: '', error: '' } : { status: 'failed', url: '', error: 'Sign-in was not completed. Click Sign in again when you are ready.' });
    });
    loginTimer = setInterval(async () => {
      if (login.status !== 'waiting') return;
      if (Date.now() - started > LOGIN_MS) return endLogin({ status: 'failed', url: '', error: 'Sign-in took too long. Click Sign in to try again.' });
      const d = await detect();
      if (d.signedIn && login.status === 'waiting') endLogin({ status: 'done', url: '', error: '' });
    }, POLL_MS);
    push();
    return view();
  }

  const cancelLogin = () => { endLogin({ status: 'idle', url: '', error: '' }); return view(); };
  const openSignInPage = () => { if (login.url && SIGNIN_HOSTS.test(login.url)) openExternal(login.url); return view(); };

  // ── API key ──────────────────────────────────────────────────────────────
  function saveKey(key) {
    const k = String(key || '').trim();
    if (!looksLikeKey(k)) throw new Error('That does not look like an Anthropic API key. It starts with sk-ant- and is one long line.');
    store.local.set({ apiKey: k });
    push();
    return view();
  }
  function clearKey() { store.local.remove('apiKey'); push(); return view(); }

  // ── Agent mode ───────────────────────────────────────────────────────────
  async function registerAgent() {
    const bin = claudeCode.find();
    if (!bin) throw new Error('Install Claude first.');
    if (!agent) throw new Error('Agent mode is not available.');
    const st = await agent.enable();
    if (!st.on) throw new Error(st.error || 'JobBrowser could not start its helper service.');
    await exec(bin, ['mcp', 'remove', '--scope', 'user', 'jobbrowser']);   // replace an older registration
    const r = await exec(bin, agent.setupArgs());
    const ok = r.code === 0;
    // The output may echo the access key: it is never returned.
    return { ok, message: ok ? 'Done. Claude Code can now work with your JobBrowser tabs.' : 'Claude Code could not save the setting. Open Details and try the manual command.', state: view() };
  }

  // ── health check ─────────────────────────────────────────────────────────
  async function health() {
    const checks = [];
    const add = (id, label, ok, detail = '') => { checks.push({ id, label, ok, detail }); };
    const d = await detect();
    add('cli', 'Claude Code is installed', d.installed, d.installed ? '' : 'Click Install above.');
    add('auth', 'You are signed in', d.signedIn, d.signedIn ? '' : looksLikeKey(apiKey()) ? 'Not signed in, but your API key will be used.' : 'Click Sign in with Claude above.');
    if (d.installed && d.signedIn || looksLikeKey(apiKey())) {
      try {
        const t = await claudeCode.ask({ system: 'Reply with the single word: ok', user: 'ping' });
        add('prompt', 'Claude answers a test question', /ok/i.test(t), /ok/i.test(t) ? '' : 'The answer was not what we expected.');
      } catch (e) { add('prompt', 'Claude answers a test question', false, String(e.message).slice(0, 200)); }
    } else add('prompt', 'Claude answers a test question', false, 'Needs Claude Code or an API key.');
    const ag = agent ? agent.state() : { on: false };
    if (ag.on) {
      try {
        const res = await fetchImpl(`http://127.0.0.1:${ag.port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${agent.key()}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }), signal: AbortSignal.timeout(4000) });
        add('mcp', 'JobBrowser\'s helper service answers', res.ok, res.ok ? '' : `It replied with ${res.status}.`);
      } catch (e) { add('mcp', 'JobBrowser\'s helper service answers', false, 'It did not answer.'); }
    } else add('mcp', 'JobBrowser\'s helper service answers', false, 'Agent mode is off. Turn it on to let Claude Code drive your tabs.');
    return { ok: checks.slice(0, 3).every(c => c.ok), checks };
  }

  return { status, view, startInstall, cancelInstall, startLogin, cancelLogin, openSignInPage, saveKey, clearKey, registerAgent, health,
    close() { cancelInstall(); endLogin({ status: 'idle', url: '', error: '' }); } };
}

module.exports = { makeSetup, installCommand, parseAuthStatus, parseVersion, findSignInUrl, explainInstall, maskSecret, DOCS };
