// clearing.js — "Clear Browsing Data…": what it may clear, and nothing else.
//
// Only three things can be cleared, each on the job-browsing session ('persist:jobbrowser'):
//   history  JobBrowser's own visited-pages list (the 'history' entries in browser.bin), by time range
//   cache    the HTTP cache and the code cache (session.clearCache, session.clearCodeCaches); all time
//   cookies  session.clearStorageData({ storages: ['cookies'] }); all time; off unless asked for
//
// Never touched: storage.bin, browser.bin itself (only its history entries change, through the
// store's own set()), autopilot-settings.json, uploads/, Local Storage, IndexedDB, Service Worker,
// the extension session (profile, saved/applied jobs, tracker), the keychain, Job Site Accounts.
// clearStorageData is never called without an explicit storages list, and this module is not
// given the extension session at all.

const path = require('path');

const RANGES = { hour: 3600e3, day: 24 * 3600e3, week: 7 * 24 * 3600e3, all: Infinity };
const RANGE_LABELS = { hour: 'Last hour', day: 'Last 24 hours', week: 'Last 7 days', all: 'All time' };
const DEFAULTS = Object.freeze({ range: 'hour', history: true, cache: true, cookies: false });
const CACHE_DIRS = ['Cache', 'Code Cache'];   // under <userData>/Partitions/jobbrowser

// Strict: unknown keys, wrong types or an unknown range are an error, never a guess.
function validate(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid options.');
  const out = { range: opts.range === undefined ? DEFAULTS.range : opts.range };
  if (typeof out.range !== 'string' || !Object.prototype.hasOwnProperty.call(RANGES, out.range)) throw new Error('Invalid time range.');
  for (const k of Object.keys(opts)) if (k !== 'range' && !(k in DEFAULTS)) throw new Error('Unknown option: ' + String(k).slice(0, 40));
  for (const k of ['history', 'cache', 'cookies']) {
    const v = opts[k] === undefined ? DEFAULTS[k] : opts[k];
    if (typeof v !== 'boolean') throw new Error('Invalid option: ' + k);
    out[k] = v;
  }
  return out;
}

function dirSize(fs, dir) {
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return 0; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    try { total += e.isDirectory() ? dirSize(fs, p) : fs.statSync(p).size; } catch (_) {}
  }
  return total;
}

function humanSize(n) {
  if (!(n >= 1024)) return Math.max(0, Math.round(n || 0)) + ' B';
  const u = ['KB', 'MB', 'GB']; let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' ' + u[i];
}

// data: browser.bin's store area ({ get, set }). jobSession: the job-browsing session only.
function makeClearing({ jobSession, data, userData, fs = require('fs'), now = Date.now }) {
  const cacheBytes = () => CACHE_DIRS.reduce((n, d) => n + dirSize(fs, path.join(userData, 'Partitions', 'jobbrowser', d)), 0);
  const history = () => { const h = data.get({ history: [] }).history; return Array.isArray(h) ? h : []; };

  function clearHistory(range) {
    const all = history();
    const cutoff = range === 'all' ? -Infinity : now() - RANGES[range];
    const kept = all.filter(x => !(x && typeof x.at === 'number' ? x.at >= cutoff : true));
    if (kept.length !== all.length) data.set({ history: kept });
    return all.length - kept.length;
  }

  return {
    view: () => ({ defaults: { ...DEFAULTS }, ranges: RANGE_LABELS, historyCount: history().length, cacheBytes: cacheBytes(), cacheSize: humanSize(cacheBytes()) }),
    async run(rawOpts) {
      const o = validate(rawOpts);
      const result = { ok: true, range: o.range, cleared: [], historyRemoved: 0, freedBytes: 0 };
      const before = cacheBytes();
      if (o.history) { result.historyRemoved = clearHistory(o.range); result.cleared.push('history'); }
      if (o.cache) {
        await jobSession.clearCache();
        await jobSession.clearCodeCaches({});
        result.cleared.push('cache');
      }
      if (o.cookies) {
        await jobSession.clearStorageData({ storages: ['cookies'] });
        result.cleared.push('cookies');
      }
      result.freedBytes = Math.max(0, before - cacheBytes());
      result.freed = humanSize(result.freedBytes);
      return result;
    }
  };
}

module.exports = { makeClearing, validate, humanSize, dirSize, DEFAULTS, RANGES, RANGE_LABELS, CACHE_DIRS };
