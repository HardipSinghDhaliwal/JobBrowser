// End-to-end: the real app (Electron) in smoke mode — a throwaway profile
// directory, the worker offline. See src/main/smoke.js for the page checks.

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const electron = require('electron');   // path to the binary when required from node

test('app: side panel fills through the shared engine; job tabs have no bridge', { timeout: 240000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbrowser-smoke-'));
  const out = await new Promise((resolve) => {
    let buf = '';
    const p = spawn(electron, ['.'], { cwd: ROOT, env: { ...process.env, JOBBROWSER_SMOKE: dir, ELECTRON_ENABLE_LOGGING: '0' } });
    p.stdout.on('data', (d) => { buf += d; });
    p.stderr.on('data', () => {});
    p.on('exit', () => resolve(buf));
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const line = out.split('\n').find(l => l.startsWith('SMOKE_RESULT '));
  assert.ok(line, 'the app printed a result');
  const r = JSON.parse(line.slice('SMOKE_RESULT '.length));
  assert.ok(r.ok, r.error);
  const c = r.checks;
  assert.strictEqual(c.panelBridge, true, 'the extension panel has its chrome object');
  assert.strictEqual(c.jobTabHasNoBridge, true, 'job sites get no bridge, no chrome.*, no node');
  assert.deepStrictEqual(c.conditional, { a18: 'Yes', city: 'Fresno', ex: 'Taylor', fn: 'Taylor', mgr: null, ph: '555-010-0199' });
  assert.match(c.conditionalStatus, /Still needs you: Have you ever worked here under a different manage/);
  assert.deepStrictEqual(c.adversarial, { cm: '', fn: 'Taylor Rivera', hp: '', hp2: '', ssn: '999-12-3456' });
  assert.deepStrictEqual(c.combobox, { c: 'United States', l: 'Fresno, California, United States', s: '' });
});
