// chrome-bridge.js — the `chrome` object for extension pages in JobBrowser.
//
// Served first in every jb://ext page's <head> (protocol.js), before the
// extension's own scripts, so popup.html, options.html and tracker.html run
// unchanged. Calls go through window.jbBridge (preload/bridge.js) to the main
// process (api.js). Functions take a callback or return a promise, set
// chrome.runtime.lastError for callbacks on failure, like Chrome.

(function () {
  'use strict';
  const B = window.jbBridge;
  if (!B) return;
  const M = window.__jbManifest || {};

  const event = () => {
    const ls = new Set();
    return { addListener: (l) => ls.add(l), removeListener: (l) => ls.delete(l), hasListener: (l) => ls.has(l), _fire: (...a) => ls.forEach(l => { try { l(...a); } catch (e) { console.error(e); } }), _ls: ls };
  };

  const runtime = {
    id: 'jobbrowser', lastError: undefined,
    getURL: (p) => 'jb://ext/' + String(p || '').replace(/^\/+/, ''),
    getManifest: () => JSON.parse(JSON.stringify(M)),
    onMessage: event(), onInstalled: event(), onStartup: event(), onConnect: event()
  };

  function settle(promise, cb) {
    if (typeof cb !== 'function') return promise;
    promise.then((r) => cb(r), (e) => {
      runtime.lastError = { message: (e && e.message) || String(e) };
      try { cb(undefined); } finally { runtime.lastError = undefined; }
    });
    return undefined;
  }
  // chrome.x.y(...args, [callback])
  const api = (fn, map) => (...args) => {
    const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const a = map ? map(args) : args;
    const p = B.call(fn, a).catch((e) => { throw new Error(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); });
    return settle(p, cb);
  };

  runtime.sendMessage = (...args) => {
    const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const msg = args.length > 1 && typeof args[0] === 'string' ? args[1] : args[0];
    return settle(B.send(msg), cb);
  };
  runtime.openOptionsPage = api('runtime.openOptionsPage');
  runtime.getContexts = api('runtime.getContexts');

  const area = (name) => ({
    get: api('storage.get', (a) => [name, a[0] === undefined ? null : a[0]]),
    set: api('storage.set', (a) => [name, a[0]]),
    remove: api('storage.remove', (a) => [name, a[0]]),
    clear: api('storage.clear', () => [name]),
    getBytesInUse: api('storage.getBytesInUse', (a) => [name, a[0] === undefined ? null : a[0]]),
    setAccessLevel: (...a) => settle(Promise.resolve(), typeof a[a.length - 1] === 'function' ? a[a.length - 1] : null)
  });
  const onChanged = event();

  const tabs = {
    query: api('tabs.query'), get: api('tabs.get'), create: api('tabs.create'),
    update: api('tabs.update', (a) => (a.length === 1 ? [null, a[0]] : a)),
    remove: api('tabs.remove'), reload: api('tabs.reload', (a) => [a[0] == null ? null : a[0]]),
    sendMessage: api('tabs.sendMessage'),
    onUpdated: event(), onActivated: event(), onRemoved: event()
  };
  const windows = { getCurrent: api('windows.getCurrent'), onFocusChanged: event(), WINDOW_ID_NONE: -1 };

  const chrome = {
    runtime,
    storage: { local: area('local'), session: area('session'), sync: area('local'), onChanged },
    tabs, windows,
    scripting: { executeScript: api('scripting.executeScript', (a) => [{ ...a[0], func: a[0].func ? String(a[0].func) : undefined }]) },
    webNavigation: { getAllFrames: api('webNavigation.getAllFrames'), getFrame: api('webNavigation.getFrame') },
    permissions: { contains: api('permissions.contains'), request: api('permissions.request'), getAll: api('permissions.getAll'), onAdded: event(), onRemoved: event() },
    identity: {
      getRedirectURL: (p) => 'http://127.0.0.1:53682/' + String(p || '').replace(/^\/+/, ''),
      launchWebAuthFlow: api('identity.launchWebAuthFlow'),
      removeCachedAuthToken: (...a) => settle(Promise.resolve(), typeof a[a.length - 1] === 'function' ? a[a.length - 1] : null)
    },
    debugger: {
      attach: (...a) => settle(Promise.resolve(), typeof a[a.length - 1] === 'function' ? a[a.length - 1] : null),
      detach: (...a) => settle(Promise.resolve(), typeof a[a.length - 1] === 'function' ? a[a.length - 1] : null),
      sendCommand: api('debugger.sendCommand', (a) => [a[0], a[1], a[2] || null])
    },
    sidePanel: { open: api('sidePanel.open'), setOptions: () => Promise.resolve(), setPanelBehavior: () => Promise.resolve() },
    action: { setBadgeText: () => Promise.resolve(), setBadgeBackgroundColor: () => Promise.resolve(), onClicked: event() }
  };

  // Messages for this page: run its onMessage listeners like Chrome.
  B.onDeliver(({ id, msg, sender }) => {
    let waiting = 0, done = false;
    const finish = (handled, response) => { if (!done) { done = true; B.reply(id, handled, response); } };
    const sendResponse = (r) => finish(true, r);
    for (const l of [...runtime.onMessage._ls]) {
      let ret;
      try { ret = l(msg, sender, sendResponse); } catch (e) { console.error(e); continue; }
      if (ret === true) waiting++;
      else if (ret && typeof ret.then === 'function') {
        waiting++;
        ret.then((v) => { if (v !== undefined) sendResponse(v); else if (--waiting === 0) finish(false); }, () => { if (--waiting === 0) finish(false); });
      }
    }
    if (!waiting) finish(false);
  });
  B.onEvent(({ name, payload }) => {
    if (name === 'storage.onChanged') onChanged._fire(...payload);
    else if (name === 'tabs.onUpdated') tabs.onUpdated._fire(...payload);
    else if (name === 'tabs.onActivated') tabs.onActivated._fire(...payload);
    else if (name === 'tabs.onRemoved') tabs.onRemoved._fire(...payload);
  });

  window.chrome = chrome;
})();
