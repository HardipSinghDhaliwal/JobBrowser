// api.js — the chrome.* calls the extension makes, answered by JobBrowser.
//
// Used two ways:
//   the worker (worker.js) calls these functions directly;
//   extension pages call them over IPC (ipc.js), which checks the sender and
//   every argument first, and only reaches the methods listed in CALLS.
//
// What maps to what:
//   storage.*            store.js (encrypted on disk / memory)
//   scripting.executeScript, webNavigation.getAllFrames
//                        frames.js: CDP, isolated world, every frame incl.
//                        cross-origin iframes
//   tabs.*               tabs.js (job tabs and extension-page tabs)
//   identity.*           oauth.js (system browser + loopback redirect)
//   offscreen.*          a hidden window for the PDF reader page
//   permissions.*        always granted: the app has no per-site gate; job
//                        tabs never get any bridge to these calls anyway
//   jobbrowser.claudeCode the person's own Claude Code as the AI (claudecode.js),
//                        for the worker only

const fs = require('fs');
const path = require('path');

function makeApi({ store, tabs, bus, oauth, offscreen, extRoot, claudeCode }) {
  const extFile = (rel) => {
    const clean = path.normalize(String(rel).replace(/^\/+/, ''));
    if (clean.startsWith('..') || path.isAbsolute(clean)) throw new Error('bad path: ' + rel);
    return fs.readFileSync(path.join(extRoot, clean), 'utf8');
  };
  const extUrl = (u) => (/^[a-z][a-z0-9+.-]*:/i.test(u) ? String(u).replace(/^chrome-extension:\/\/[^/]+\//, 'jb://ext/') : 'jb://ext/' + String(u).replace(/^\/+/, ''));

  const jobTab = (tabId) => {
    const t = tabId == null ? tabs.activeJob() : tabs.get(tabId);
    if (!t) throw new Error('No tab with id: ' + tabId + '.');
    if (t.kind !== 'job') throw new Error('Cannot access contents of an extension page.');
    return t;
  };

  async function executeScript(details) {
    const target = details.target || {};
    const t = jobTab(target.tabId);
    let ids;
    if (Array.isArray(target.frameIds)) ids = target.frameIds;
    else if (target.allFrames) ids = (await t.frames.frames()).map(f => f.frameId);
    else ids = [0];
    let expr;
    if (details.files && details.files.length) expr = details.files.map(extFile).join('\n;\n') + '\n;undefined';
    else expr = `(${details.func})(...${JSON.stringify(details.args || [])})`;
    const out = [];
    for (const frameId of ids) {
      try { out.push({ frameId, documentId: String(frameId), result: await t.frames.evaluate(frameId, expr, { gesture: false }) }); }
      catch (e) { if (Array.isArray(target.frameIds) && ids.length === 1) throw e; }
    }
    return out;
  }

  const api = {
    'storage.get': (area, keys) => store[area].get(keys),
    'storage.set': (area, patch) => { store[area].set(patch); },
    'storage.remove': (area, keys) => { store[area].remove(keys); },
    'storage.clear': (area) => { store[area].clear(); },
    'storage.getBytesInUse': (area, keys) => store[area].bytes(keys),

    'tabs.query': (q = {}) => {
      if (q.active) { const t = tabs.activeJob(); return t ? [tabs.info(t)] : []; }
      return tabs.list().filter(t => !q.url || String(t.url).includes(String(q.url).replace(/\*/g, '')));
    },
    'tabs.get': (id) => { const t = tabs.get(id); if (!t) throw new Error('No tab with id: ' + id + '.'); return tabs.info(t); },
    'tabs.create': (props = {}) => tabs.create(extUrl(props.url || 'about:blank'), { active: props.active !== false }),
    'tabs.update': (id, props = {}) => {
      const t = id == null ? tabs.activeJob() : tabs.get(id);
      if (!t) throw new Error('No tab with id: ' + id + '.');
      if (props.url) t.view.webContents.loadURL(extUrl(props.url)).catch(() => {});
      if (props.active) tabs.activate(t.id);
      return tabs.info(t);
    },
    'tabs.remove': (ids) => { [].concat(ids).forEach(id => tabs.close(id)); },
    'tabs.reload': (id) => { const t = jobTab(id); t.view.webContents.reload(); },
    'tabs.sendMessage': () => { throw new Error('Pages do not take messages in JobBrowser.'); },

    'scripting.executeScript': executeScript,
    'webNavigation.getAllFrames': async ({ tabId } = {}) => jobTab(tabId).frames.frames(),
    'webNavigation.getFrame': async ({ tabId, frameId } = {}) => (await jobTab(tabId).frames.frames()).find(f => f.frameId === frameId) || null,

    'windows.getCurrent': () => ({ id: 1, focused: true, type: 'normal', state: 'normal' }),
    'runtime.getContexts': (filter = {}) => offscreen.contexts(filter),
    'runtime.openOptionsPage': () => { tabs.create('jb://ext/options.html'); },
    'offscreen.createDocument': (o = {}) => offscreen.create(extUrl(o.url)),
    'offscreen.closeDocument': () => offscreen.close(),
    'identity.launchWebAuthFlow': (o = {}) => oauth.launch(String(o.url || ''), o.interactive !== false),
    'permissions.contains': () => true,
    'permissions.request': () => true,
    'permissions.getAll': () => ({ permissions: [], origins: ['<all_urls>'] }),
    'sidePanel.open': () => { if (!tabs.panelOpen) tabs.togglePanel(); },
    // The filler's "Claude Code (your Pro plan)" AI (claudecode.js). Worker only: not in CALLS.
    'jobbrowser.claudeCode': (req) => { if (!claudeCode) throw new Error('Claude Code is not available.'); return claudeCode.ask(req || {}); },
    'debugger.sendCommand': async (target = {}, method, params) => {
      if (!/^(Accessibility|DOM)\./.test(String(method))) throw new Error('debugger method not available: ' + method);
      const t = jobTab(target.tabId);
      await t.frames.attach();
      return t.frames.send(method, params || {});
    }
  };
  return { api, executeScript, extFile, extUrl, bus };
}

// Which of those an extension page may call over IPC, with argument checks.
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const isKeys = (v) => v == null || typeof v === 'string' || (Array.isArray(v) && v.every(k => typeof k === 'string')) || isObj(v);
const area = (a) => a === 'local' || a === 'session';
const optInt = (v) => v == null || Number.isInteger(v);
const CALLS = {
  'storage.get': (a, k) => area(a) && isKeys(k),
  'storage.set': (a, p) => area(a) && isObj(p),
  'storage.remove': (a, k) => area(a) && isKeys(k),
  'storage.clear': (a) => area(a),
  'storage.getBytesInUse': (a, k) => area(a) && isKeys(k),
  'tabs.query': (q) => q == null || isObj(q),
  'tabs.get': (id) => Number.isInteger(id),
  'tabs.create': (p) => isObj(p) && (p.url == null || typeof p.url === 'string'),
  'tabs.update': (id, p) => optInt(id) && isObj(p),
  'tabs.remove': (ids) => Number.isInteger(ids) || (Array.isArray(ids) && ids.every(Number.isInteger)),
  'tabs.reload': (id) => optInt(id),
  'tabs.sendMessage': () => true,
  'scripting.executeScript': (d) => isObj(d) && isObj(d.target) && optInt(d.target.tabId)
    && (d.target.frameIds == null || (Array.isArray(d.target.frameIds) && d.target.frameIds.every(Number.isInteger)))
    && (typeof d.func === 'string' ? d.func.length < 500000 : Array.isArray(d.files) && d.files.every(f => typeof f === 'string'))
    && (d.args == null || Array.isArray(d.args)),
  'webNavigation.getAllFrames': (o) => isObj(o) && optInt(o.tabId),
  'webNavigation.getFrame': (o) => isObj(o) && optInt(o.tabId) && Number.isInteger(o.frameId),
  'windows.getCurrent': () => true,
  'runtime.getContexts': (f) => f == null || isObj(f),
  'runtime.openOptionsPage': () => true,
  'permissions.contains': () => true,
  'permissions.request': () => true,
  'permissions.getAll': () => true,
  'sidePanel.open': () => true,
  'debugger.sendCommand': (t, m, p) => isObj(t) && typeof m === 'string' && (p == null || isObj(p)),
  'identity.launchWebAuthFlow': (o) => isObj(o) && typeof o.url === 'string'
};

module.exports = { makeApi, CALLS };
