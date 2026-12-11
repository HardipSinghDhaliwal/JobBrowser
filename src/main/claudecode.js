// claudecode.js — the filler's "Claude Code (your Pro plan)" AI: no API key.
//
// Instead of calling an AI provider's API with a key, JobBrowser asks the
// person's own Claude Code, installed and signed in on this computer, in its
// non-interactive mode (`claude -p`). Usage counts toward their Claude plan.
// Each request runs with:
//   no tools, no MCP servers, no slash commands, no saved session
//   an empty working folder (<userData>/claude-code), so no project instructions load
//   the filler's own system prompt; the answer comes back as JSON (--output-format json)
// At most two requests run at once; each one times out after two minutes.
// Without Claude Code (or when it is signed out), a saved Anthropic API key answers instead (anthropic.js).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { askAnthropic, looksLikeKey } = require('./anthropic');

const TIMEOUT = 120000;
const NOT_SIGNED_IN = /not logged in|please run \/login|invalid api key|authentication|oauth|not signed in/i;
const MAX_RUNNING = 2;

// Apps opened from the Finder don't get the shell's PATH: look where installers put `claude`.
function findClaude(env = process.env, exists = fs.existsSync) {
  const home = os.homedir();
  const win = process.platform === 'win32';
  const candidates = win
    ? [path.join(env.APPDATA || '', 'npm', 'claude.cmd'), path.join(home, '.local', 'bin', 'claude.exe'), path.join(home, '.claude', 'local', 'claude.exe')]
    : [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude',
      path.join(home, '.npm-global', 'bin', 'claude'), path.join(home, '.bun', 'bin', 'claude')];
  for (const c of candidates) if (c && exists(c)) return c;
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    const c = path.join(dir, win ? 'claude.cmd' : 'claude');
    if (dir && exists(c)) return c;
  }
  if (!win) {
    try { const p = execFileSync('/bin/zsh', ['-lc', 'command -v claude'], { encoding: 'utf8', timeout: 5000 }).trim(); if (p && exists(p)) return p; } catch (_) {}
  }
  return null;
}

// Plain-language reasons for the common failures.
function explain(text) {
  const t = String(text || '');
  if (NOT_SIGNED_IN.test(t)) return 'Claude Code is not signed in. Open Claude > Set Up Claude… in the menu bar and click Sign in with Claude.';
  if (/usage limit|rate limit|limit reached|quota/i.test(t)) return 'Your Claude plan\'s usage limit is reached for now. Try again later, or pick another AI in Settings.';
  return t.slice(0, 300) || 'Claude Code did not answer.';
}

// apiKey: () => saved Anthropic API key or '' (the fallback when the CLI is missing or signed out)
function makeClaudeCode({ userData, run = execFile, locate = findClaude, apiKey = () => '', fetchImpl }) {
  const work = path.join(userData, 'claude-code');
  let running = 0;
  const waiting = [];
  const slot = () => new Promise(r => { if (running < MAX_RUNNING) { running++; r(); } else waiting.push(r); });
  const release = () => { const next = waiting.shift(); if (next) next(); else running--; };

  // { system, user, model? } → the answer text
  async function ask(req = {}) {
    const { system = '', user = '', model } = req;
    if (typeof system !== 'string' || typeof user !== 'string' || !user) throw new Error('Nothing to ask Claude Code.');
    const key = apiKey();
    const viaApi = () => askAnthropic({ key, system, user, model, fetchImpl });
    const bin = locate();
    if (!bin) {
      if (looksLikeKey(key)) return viaApi();
      throw new Error('Claude Code is not installed. Open Claude > Set Up Claude… in the menu bar and click Install, or paste an API key there.');
    }
    try { return await askCli(bin, { system, user, model }); } catch (e) {
      if (looksLikeKey(key) && NOT_SIGNED_IN.test(e.message)) return viaApi();
      throw e;
    }
  }

  async function askCli(bin, { system, user, model }) {
    fs.mkdirSync(work, { recursive: true });
    const args = ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands'];
    if (system) args.push('--system-prompt', system.slice(0, 100000));
    if (model) args.push('--model', String(model));
    await slot();
    try {
      const out = await new Promise((resolve, reject) => {
        const child = run(bin, args, { cwd: work, timeout: TIMEOUT, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'jobbrowser' } },
          (err, stdout, stderr) => {
            if (err && !stdout) return reject(new Error(err.killed ? 'Claude Code took too long to answer.' : explain(stderr || err.message)));
            resolve(String(stdout));
          });
        child.stdin.end(user.slice(0, 400000));
      });
      let j;
      try { j = JSON.parse(out); } catch (e) { throw new Error(explain(out), { cause: e }); }
      if (j.is_error || j.subtype && j.subtype !== 'success') throw new Error(explain(j.result || j.subtype));
      return String(j.result || '');
    } finally {
      release();
    }
  }

  return { ask, find: () => locate() };
}

module.exports = { makeClaudeCode, findClaude, explain };
