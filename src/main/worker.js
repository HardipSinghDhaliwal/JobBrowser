// worker.js — the extension's service worker (background.js), run unchanged
// in a separate node:vm context of the main process.
//
// It gets a `chrome` object backed by api.js and the same globals a service
// worker has (fetch, crypto, atob, timers, importScripts …). AI calls,
// Gmail, Supabase sync and LaTeX compiles therefore run here: API keys
// never reach a web page, and requests are not subject to CORS, as in the
// extension. Nothing from node (require, process, fs) is visible to it.
// LaTeX compiles never go online: latex-local.js answers them with tectonic.

const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { webcrypto } = require('crypto');
const { dispatch } = require('./bus');
const { localLatexFetch } = require('./latex-local');

const event = () => {
  const ls = new Set();
  return { addListener: (l) => ls.add(l), removeListener: (l) => ls.delete(l), hasListener: (l) => ls.has(l), _ls: ls };
};
// callback-or-promise, like chrome.* functions
const cbify = (fn) => (...args) => {
  const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
  const p = Promise.resolve().then(() => fn(...args));
  if (!cb) return p;
  p.then((r) => cb(r), (e) => { console.error('[worker] chrome call failed:', e.message); cb(undefined); });
  return undefined;
};

// Tests run offline: JOBBROWSER_OFFLINE=1 makes every worker request fail.
const offlineFetch = () => Promise.reject(new Error('offline (JOBBROWSER_OFFLINE)'));

function startWorker({ api, bus, store, extRoot, redirectBase, offline }) {
  const onMessage = event(), onChanged = event(), onAlarm = event(), onStartup = event(), onInstalled = event();
  const alarms = new Map();
  const storageArea = (name) => ({
    get: cbify((k) => api['storage.get'](name, k)),
    set: cbify((p) => api['storage.set'](name, p)),
    remove: cbify((k) => api['storage.remove'](name, k)),
    clear: cbify(() => api['storage.clear'](name)),
    getBytesInUse: cbify((k) => api['storage.getBytesInUse'](name, k)),
    setAccessLevel: cbify(() => undefined)
  });
  const noopNs = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : (/^on[A-Z]/.test(String(k)) ? event() : cbify(() => undefined))) });

  const chrome = {
    runtime: {
      id: 'jobbrowser',
      lastError: undefined,
      getURL: (p) => 'jb://ext/' + String(p || '').replace(/^\/+/, ''),
      getManifest: () => JSON.parse(fs.readFileSync(path.join(extRoot, 'manifest.json'), 'utf8')),
      sendMessage: cbify((msg) => bus.sendMessage('worker', msg, { id: 'jobbrowser', url: 'jb://ext/background.js' })),
      getContexts: cbify((f) => api['runtime.getContexts'](f)),
      openOptionsPage: cbify(() => api['runtime.openOptionsPage']()),
      onMessage, onStartup, onInstalled,
      onConnect: event(), onSuspend: event()
    },
    storage: { local: storageArea('local'), session: storageArea('session'), sync: storageArea('local'), onChanged },
    tabs: {
      query: cbify((q) => api['tabs.query'](q)), get: cbify((id) => api['tabs.get'](id)),
      create: cbify((p) => api['tabs.create'](p)), update: cbify((id, p) => api['tabs.update'](id, p)),
      remove: cbify((ids) => api['tabs.remove'](ids)), sendMessage: cbify(() => api['tabs.sendMessage']()),
      onUpdated: event(), onActivated: event(), onRemoved: event()
    },
    scripting: {
      executeScript: cbify((d) => api['scripting.executeScript']({ ...d, func: d.func ? String(d.func) : undefined }))
    },
    webNavigation: { getAllFrames: cbify((o) => api['webNavigation.getAllFrames'](o)), getFrame: cbify((o) => api['webNavigation.getFrame'](o)) },
    windows: { getCurrent: cbify(() => api['windows.getCurrent']()), onFocusChanged: event(), WINDOW_ID_NONE: -1 },
    identity: {
      getRedirectURL: (p) => redirectBase + String(p || '').replace(/^\/+/, ''),
      launchWebAuthFlow: cbify((o) => api['identity.launchWebAuthFlow'](o)),
      removeCachedAuthToken: cbify(() => undefined)
    },
    offscreen: { createDocument: cbify((o) => api['offscreen.createDocument'](o)), closeDocument: cbify(() => api['offscreen.closeDocument']()), Reason: { WORKERS: 'WORKERS' } },
    alarms: {
      create: (name, info = {}) => {
        if (typeof name === 'object') { info = name; name = ''; }
        clearInterval(alarms.get(name));
        const period = (info.periodInMinutes || 0) * 60000;
        const first = info.when ? Math.max(0, info.when - Date.now()) : (info.delayInMinutes != null ? info.delayInMinutes * 60000 : period);
        const fire = () => onAlarm._ls.forEach(l => { try { l({ name, scheduledTime: Date.now(), periodInMinutes: info.periodInMinutes }); } catch (_) {} });
        const h = setTimeout(() => { fire(); if (period) alarms.set(name, setInterval(fire, period)); }, first);
        alarms.set(name, h);
      },
      clear: cbify((name) => { clearTimeout(alarms.get(name)); clearInterval(alarms.get(name)); return alarms.delete(name); }),
      clearAll: cbify(() => { for (const h of alarms.values()) { clearTimeout(h); clearInterval(h); } alarms.clear(); return true; }),
      get: cbify(() => undefined),
      onAlarm
    },
    permissions: { contains: cbify(() => true), request: cbify(() => true), getAll: cbify(() => api['permissions.getAll']()) },
    sidePanel: { open: cbify(() => api['sidePanel.open']()), setOptions: cbify(() => undefined), setPanelBehavior: cbify(() => undefined) },
    // JobBrowser only: ask the person's own Claude Code (no API key). Returns a promise of the answer text.
    jobbrowser: { claudeCode: (req) => Promise.resolve().then(() => api['jobbrowser.claudeCode'](req)) },
    action: noopNs, contextMenus: noopNs, notifications: noopNs, debugger: noopNs
  };

  const ctx = {
    chrome, console, fetch: offline ? offlineFetch : localLatexFetch(fetch), Headers, Request, Response, FormData, Blob, File, URL, URLSearchParams, AbortController, AbortSignal,
    TextEncoder, TextDecoder, crypto: webcrypto, atob, btoa, structuredClone, queueMicrotask,
    setTimeout, clearTimeout, setInterval, clearInterval, performance,
    navigator: { userAgent: 'JobBrowser', onLine: true, language: 'en-US' }
  };
  ctx.self = ctx; ctx.globalThis = ctx;
  ctx.importScripts = (...files) => {
    for (const f of files) vm.runInContext(fs.readFileSync(path.join(extRoot, String(f).replace(/^\/+/, '')), 'utf8'), ctx, { filename: 'ext/' + f });
  };
  vm.createContext(ctx, { name: 'extension worker', codeGeneration: { strings: false, wasm: false } });

  bus.addWorker('worker', onMessage._ls);
  store.onChanged.add((changes, areaName) => onChanged._ls.forEach(l => { try { l(changes, areaName); } catch (_) {} }));
  vm.runInContext(fs.readFileSync(path.join(extRoot, 'background.js'), 'utf8'), ctx, { filename: 'ext/background.js' });
  setTimeout(() => onStartup._ls.forEach(l => { try { l(); } catch (_) {} }), 0);

  return {
    ctx,
    // profile-builder.js's marker for where the resume goes in a prompt
    resumeSlot: vm.runInContext('typeof RESUME_SLOT === "string" ? RESUME_SLOT : ""', ctx),
    tabEvent(name, args) {
      const [ns, ev] = name.split('.');
      const e = chrome[ns] && chrome[ns][ev];
      if (e && e._ls) e._ls.forEach(l => { try { l(...args); } catch (_) {} });
    },
    // The worker's own message handlers, for main-process callers (the Apply runner).
    request: (msg) => dispatch(onMessage._ls, msg, { id: 'jobbrowser', url: 'jb://app/' }).then(r => r.response)
  };
}

module.exports = { startWorker };
