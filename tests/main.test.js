// Unit tests for main-process pieces that run without Electron.

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

// bus.js and api.js import electron at load; give them a stand-in.
const realLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'electron') return { ipcMain: { on() {}, handle() {} }, protocol: {}, shell: {}, BrowserWindow: function () {} };
  return realLoad.call(this, req, ...rest);
};
const { openStore } = require('../src/main/store');
const { dispatch } = require('../src/main/bus');
const { CALLS } = require('../src/main/api');
const { verify } = require('../scripts/sync');

// Reversible stand-in for safeStorage, so the file is checked for plain text.
const fakeCrypto = {
  encrypt: async (s) => Buffer.from(s, 'utf8').map(b => b ^ 0x5a),
  decrypt: async (b) => Buffer.from(b).map(x => x ^ 0x5a).toString('utf8')
};

test('store: chrome.storage semantics, encrypted on disk, onChanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-store-'));
  const s = await openStore(dir, fakeCrypto);
  const seen = [];
  s.onChanged.add((c, a) => seen.push([Object.keys(c), a]));
  s.local.set({ apiKey: 'sk-ant-SECRET', ssn: '999-12-3456', n: 1 });
  s.session.set({ tmp: true });
  assert.deepStrictEqual(s.local.get(['n', 'missing']), { n: 1 });
  assert.deepStrictEqual(s.local.get({ n: 0, d: 'def' }), { n: 1, d: 'def' });
  await s.close();
  const raw = fs.readFileSync(path.join(dir, 'storage.bin'));
  assert.ok(!raw.toString('utf8').includes('SECRET') && !raw.toString('utf8').includes('999-12'), 'no plain text on disk');
  const again = await openStore(dir, fakeCrypto);
  assert.strictEqual(again.local.get('apiKey').apiKey, 'sk-ant-SECRET');
  assert.deepStrictEqual(again.session.get(null), {}, 'session storage is not kept');
  assert.deepStrictEqual(seen, [[['apiKey', 'ssn', 'n'], 'local'], [['tmp'], 'session']]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('bus dispatch: sendResponse, return true, promise, nobody answers', async () => {
  assert.deepStrictEqual(await dispatch([(m, s, r) => { r(m.x * 2); }], { x: 2 }), { handled: true, response: 4 });
  assert.deepStrictEqual(await dispatch([(m, s, r) => { setTimeout(() => r('late'), 5); return true; }], {}), { handled: true, response: 'late' });
  assert.deepStrictEqual(await dispatch([async () => 'p'], {}), { handled: true, response: 'p' });
  assert.deepStrictEqual(await dispatch([() => undefined, async () => undefined], {}), { handled: false });
});

test('IPC argument checks: only listed calls, only well-formed arguments', () => {
  assert.ok(CALLS['storage.get']('local', ['a']));
  assert.ok(!CALLS['storage.get']('disk', ['a']), 'unknown area');
  assert.ok(!CALLS['storage.set']('local', 'x'));
  assert.ok(CALLS['scripting.executeScript']({ target: { tabId: 3, frameIds: [0] }, func: '() => 1', args: [] }));
  assert.ok(!CALLS['scripting.executeScript']({ target: { tabId: 'x' }, func: '() => 1' }));
  assert.ok(!CALLS['scripting.executeScript']({ target: {}, func: 5 }));
  assert.ok(!('shell.openExternal' in CALLS) && !('fs.readFile' in CALLS));
  assert.ok(!CALLS['debugger.sendCommand']('x', 'Runtime.evaluate'));
});

test('vendor copies match their manifests and carry one engine version', () => {
  assert.deepStrictEqual(verify(), []);
});
