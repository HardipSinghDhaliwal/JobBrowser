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
const { makeAgent, parseRef, TOOLS } = require('../src/main/agent');
const { Area } = require('../src/main/store');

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
  assert.deepStrictEqual(seen, [[['apiKey', 'n'], 'local'], [['tmp'], 'session']]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('store: an SSN is never kept, and one already on disk is dropped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-store-'));
  fs.writeFileSync(path.join(dir, 'storage.bin'), await fakeCrypto.encrypt(JSON.stringify({ ssn: '999-12-3456', n: 1 })));
  const s = await openStore(dir, fakeCrypto);
  assert.deepStrictEqual(s.local.get(null), { n: 1 });
  s.local.set({ ssn: '111-22-3333' });
  assert.deepStrictEqual(s.local.get('ssn'), {});
  await s.close();
  assert.ok(!(await fakeCrypto.decrypt(fs.readFileSync(path.join(dir, 'storage.bin')))).includes('ssn'), 'rewritten without it');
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

test('agent: only this machine, only with the key, never from a web page; MCP basics', async () => {
  const data = { local: new Area('local', {}, () => {}) };
  const tabs = { list: () => [{ id: 2, kind: 'job', title: 'Acme', url: 'https://acme.example/jobs', active: true, status: 'complete' }, { id: 3, kind: 'ext', title: 'Settings', url: 'jb://ext/options.html' }] };
  const seen = [];
  const agent = makeAgent({ tabs, data, report: (s) => seen.push(s), port: 0 });
  assert.strictEqual(agent.state().on, false, 'off until started');
  const { port } = await agent.start();
  const url = `http://127.0.0.1:${port}/mcp`;
  const post = (body, headers = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + agent.key(), ...headers } });
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  try {
    assert.strictEqual((await post(ping)).status, 200);
    assert.strictEqual((await post(ping, { authorization: 'Bearer ' + 'x'.repeat(48) })).status, 401);
    assert.strictEqual((await post(ping, { authorization: '' })).status, 401);
    assert.strictEqual((await post(ping, { origin: 'http://127.0.0.1:' + port })).status, 403, 'any Origin: a browser page');
    // fetch drops a Host header it is given; a raw request sends it.
    const rawStatus = (headers) => new Promise((resolve, reject) => {
      const r = require('http').request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers }, (res) => { res.resume(); resolve(res.statusCode); });
      r.on('error', reject); r.end(JSON.stringify(ping));
    });
    assert.strictEqual(await rawStatus({ host: 'evil.example:' + port, authorization: 'Bearer ' + agent.key() }), 403, 'DNS rebinding: wrong Host');
    assert.strictEqual(await rawStatus({ host: 'localhost:' + port, authorization: 'Bearer ' + agent.key() }), 200);
    assert.strictEqual((await fetch(url, { headers: { authorization: 'Bearer ' + agent.key() } })).status, 405);
    assert.strictEqual((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    const init = await (await post({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).json();
    assert.strictEqual(init.result.protocolVersion, '2025-03-26');
    assert.ok(init.result.capabilities.tools);
    const list = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/list' })).json();
    assert.deepStrictEqual(list.result.tools.map(t => t.name), TOOLS.map(t => t.name));
    const call = await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_tabs', arguments: {} } })).json();
    assert.strictEqual(call.result.content[0].text, '  [0] Side panel (Fill, Tailor, Compile …; works on the active job tab)\n* [2] Acme — https://acme.example/jobs', 'job tabs and the side panel; never Settings or the tracker');
    assert.strictEqual(seen[seen.length - 1].last, 'list tabs', 'the toolbar hears what Claude did');
    const bad = await (await post({ jsonrpc: '2.0', id: 5, method: 'nope' })).json();
    assert.strictEqual(bad.error.code, -32601);
    const key = agent.key();
    agent.rotateKey();
    assert.notStrictEqual(agent.key(), key);
    assert.match(agent.setupCommand(), new RegExp(`^claude mcp add --scope user --transport http jobbrowser http://127\\.0\\.0\\.1:${port}/mcp --header "Authorization: Bearer [0-9a-f]{48}"$`));
  } finally { agent.close(); }
  assert.strictEqual(agent.state().on, false);
  assert.deepStrictEqual(parseRef('e12'), { frame: 0, n: 12 });
  assert.deepStrictEqual(parseRef('f3e7'), { frame: 3, n: 7 });
  assert.throws(() => parseRef('12'), /bad ref/);
});
