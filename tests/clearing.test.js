// Tests for Clear Browsing Data (src/main/clearing.js): defaults, what each option calls, history
// range filtering. The session, the store and fs are mocked; nothing real is cleared.

const test = require('node:test');
const assert = require('assert');
const { makeClearing, validate, DEFAULTS } = require('../src/main/clearing');

const NOW = 1_800_000_000_000;
const H = 3600e3;

function setup(history, files = {}) {
  const calls = [];
  const mk = (name, rv) => async (...a) => { calls.push([name, ...a]); return rv; };
  const jobSession = { clearCache: mk('clearCache'), clearCodeCaches: mk('clearCodeCaches'), clearStorageData: mk('clearStorageData') };
  const store = { history, other: 'keep' };
  const sets = [];
  const data = { get: (d) => ({ ...d, ...store }), set: (o) => { sets.push(o); Object.assign(store, o); } };
  const fs = {   // directories implied by the file paths; a clear() empties the cache files
    readdirSync: (d) => {
      const names = new Map();
      for (const n of Object.keys(files)) if (n.startsWith(d + '/')) { const rest = n.slice(d.length + 1).split('/'); names.set(rest[0], rest.length > 1); }
      if (!names.size) throw new Error('ENOENT');
      return [...names].map(([name, dir]) => ({ name, isDirectory: () => dir }));
    },
    statSync: (p) => ({ size: files[p] })
  };
  const original = jobSession.clearCache;
  jobSession.clearCache = async () => { await original(); for (const k of Object.keys(files)) if (k.includes('/Cache/')) delete files[k]; };
  const c = makeClearing({ jobSession, data, userData: '/u', fs, now: () => NOW });
  return { c, calls, store, sets };
}
const hist = () => [
  { url: 'https://a.example/', title: 'a', at: NOW - 10 * 60e3 },
  { url: 'https://b.example/', title: 'b', at: NOW - 5 * H },
  { url: 'https://c.example/', title: 'c', at: NOW - 3 * 24 * H },
  { url: 'https://d.example/', title: 'd', at: NOW - 30 * 24 * H }
];

test('defaults: history and cache on, cookies off', () => {
  assert.deepStrictEqual({ ...DEFAULTS }, { range: 'hour', history: true, cache: true, cookies: false });
  assert.deepStrictEqual(validate({}), { range: 'hour', history: true, cache: true, cookies: false });
});

test('default run: only clearCache and clearCodeCaches({}) are called, never clearStorageData', async () => {
  const { c, calls } = setup(hist());
  await c.run({});
  assert.deepStrictEqual(calls.map(x => x[0]), ['clearCache', 'clearCodeCaches']);
  assert.deepStrictEqual(calls[1][1], {});
});

test('cookies only when opted in, with storages exactly ["cookies"]', async () => {
  const { c, calls } = setup(hist());
  await c.run({ cookies: true });
  const cs = calls.filter(x => x[0] === 'clearStorageData');
  assert.strictEqual(cs.length, 1);
  assert.deepStrictEqual(cs[0][1], { storages: ['cookies'] });
});

test('clearStorageData is never called without a storages list, whatever the options', async () => {
  for (const o of [{}, { cache: false }, { history: false, cache: false }, { cookies: true }, { cookies: true, range: 'all' }, { cookies: false, cache: true }]) {
    const { c, calls } = setup(hist());
    await c.run(o);
    for (const x of calls.filter(y => y[0] === 'clearStorageData')) assert.deepStrictEqual(x[1], { storages: ['cookies'] });
  }
});

test('nothing selected: no session call at all', async () => {
  const { c, calls } = setup(hist());
  const r = await c.run({ history: false, cache: false, cookies: false });
  assert.strictEqual(calls.length, 0);
  assert.deepStrictEqual(r.cleared, []);
});

test('the extension session is not reachable: makeClearing takes only the job session', () => {
  assert.ok(!/extSession|jb-ext/.test(require('fs').readFileSync(require.resolve('../src/main/clearing'), 'utf8').replace(/\/\/.*$/gm, '')));
});

test('history range filtering', async () => {
  for (const [range, left] of [['hour', ['b', 'c', 'd']], ['day', ['c', 'd']], ['week', ['d']], ['all', []]]) {
    const { c, store } = setup(hist());
    const r = await c.run({ range, cache: false });
    assert.deepStrictEqual(store.history.map(x => x.title), left, range);
    assert.strictEqual(r.historyRemoved, 4 - left.length);
  }
});

test('history off leaves it and the store untouched; other store keys are never written', async () => {
  const { c, store, sets } = setup(hist());
  await c.run({ history: false, range: 'all' });
  assert.strictEqual(store.history.length, 4);
  assert.strictEqual(sets.length, 0);
  await c.run({ range: 'all', cache: false });
  assert.deepStrictEqual(sets.map(s => Object.keys(s)), [['history']]);
  assert.strictEqual(store.other, 'keep');
});

test('space freed is measured from the Cache and Code Cache dirs only', async () => {
  const p = '/u/Partitions/jobbrowser';
  const { c } = setup(hist(), { [p + '/Cache/Cache_Data/f1']: 3000, [p + '/Cache/Cache_Data/f2']: 2000, [p + '/Code Cache/js/x']: 1000, [p + '/Cookies']: 99999, [p + '/Local Storage/l']: 5000 });
  const r = await c.run({ history: false });
  assert.strictEqual(r.freedBytes, 5000);   // the mock empties Cache; Code Cache stays; the rest is not counted
  assert.strictEqual(r.freed, '4.9 KB');
});

test('validate rejects bad options', () => {
  for (const bad of [null, [], 'x', { range: 'year' }, { range: 5 }, { cookies: 'yes' }, { history: 1 }, { storages: ['cookies'] }]) assert.throws(() => validate(bad), undefined, JSON.stringify(bad));
  assert.throws(() => validate({ range: '__proto__' }));
});
