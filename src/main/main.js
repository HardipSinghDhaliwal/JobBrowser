// main.js — JobBrowser's main process.
//
// Two sessions:
//   persist:jobbrowser  job sites. Sandboxed tabs, no preload, logins kept
//                       between runs. Camera, microphone, location,
//                       notifications and device access are always refused.
//   persist:jb-ext      the extension's pages and the toolbar, served over
//                       jb:// (protocol.js); the only session with a bridge.
//
// The extension runs unchanged from vendor/extension: its worker in worker.js,
// its pages (side panel, Settings, tracker) as jb://ext/… views. The fill
// engine (vendor/jaf-core) is the same copy the extension ships.

const path = require('path');
const { app, session, safeStorage, Menu } = require('electron');
const { registerPrivileged, serveOn } = require('./protocol');
const { openStore } = require('./store');
const { Bus } = require('./bus');
const { Tabs } = require('./tabs');
const { makeApi } = require('./api');
const { startWorker } = require('./worker');
const { makeOAuth } = require('./oauth');
const { makeOffscreen } = require('./offscreen');
const { wireIpc } = require('./ipc');
const { makeRunner } = require('./runner');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'vendor', 'extension');
const UI = path.join(ROOT, 'src', 'ui');
const PRELOAD_BRIDGE = path.join(ROOT, 'src', 'preload', 'bridge.js');
const PRELOAD_SHELL = path.join(ROOT, 'src', 'preload', 'shell.js');

// Smoke test (tests/smoke.test.js): a throwaway profile directory, no network
// for the worker, scripted checks, then quit. Never in a packaged build.
const SMOKE = !app.isPackaged && process.env.JOBBROWSER_SMOKE ? process.env.JOBBROWSER_SMOKE : null;
if (SMOKE) app.setPath('userData', SMOKE);

app.enableSandbox();
registerPrivileged();
if (!app.requestSingleInstanceLock()) app.quit();

const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);
function lockDown(ses) {
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  ses.setDevicePermissionHandler(() => false);
  ses.on('select-hid-device', (e, _d, cb) => { e.preventDefault(); cb(); });
  ses.on('select-serial-port', (e, _d, cb) => { e.preventDefault(); cb(''); });
  ses.on('select-usb-device', (e, _d, cb) => { e.preventDefault(); cb(); });
}

const safeCrypto = {
  encrypt: (s) => safeStorage.encryptStringAsync(s),
  decrypt: async (buf) => (await safeStorage.decryptStringAsync(buf)).result
};

let store = null, oauth = null;

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (e) => e.preventDefault());
});

app.whenReady().then(async () => {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage (Keychain) is not available.');

  const jobSession = session.fromPartition('persist:jobbrowser');
  const extSession = session.fromPartition('persist:jb-ext');
  lockDown(jobSession);
  lockDown(extSession);
  serveOn(extSession, { extRoot: EXT, uiRoot: UI });
  // Extension pages stay on jb://; links out of them open as job tabs.
  extSession.on('will-download', (e) => e.preventDefault());

  store = await openStore(app.getPath('userData'), safeCrypto);
  const bus = new Bus();
  oauth = makeOAuth();
  const extPages = new Map();   // webContents id → bus context id
  let worker = null, runner = null;

  const onExtPage = (id, wc) => {
    extPages.set(wc.id, id);
    bus.addPage(id, wc);
    wc.once('destroyed', () => extPages.delete(wc.id));
    wc.on('will-navigate', (e, url) => { if (!url.startsWith('jb://ext/')) { e.preventDefault(); if (/^https?:/.test(url)) tabs.create(url); } });
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:|^jb:\/\/ext\//.test(url)) setImmediate(() => tabs.create(url)); return { action: 'deny' }; });
  };
  const tabs = new Tabs({
    jobSession, extSession, preloadBridge: PRELOAD_BRIDGE, preloadShell: PRELOAD_SHELL, onExtPage,
    emit: (name, args) => { bus.emit(name, args); if (worker) worker.tabEvent(name, args); },
    onJobTab: (t) => { if (runner) runner.watch(t); }
  });
  const offscreen = makeOffscreen({ extSession, preloadBridge: PRELOAD_BRIDGE, onExtPage });
  const { api } = makeApi({ store, tabs, bus, oauth, offscreen, extRoot: EXT });
  store.onChanged.add((changes, areaName) => bus.emit('storage.onChanged', [changes, areaName]));
  worker = startWorker({ api, bus, store, extRoot: EXT, redirectBase: oauth.REDIRECT, offline: !!SMOKE || process.env.JOBBROWSER_OFFLINE === '1' });
  runner = makeRunner({ tabs, store, worker, coreRoot: path.join(ROOT, 'vendor', 'jaf-core'), userData: app.getPath('userData'),
    report: (state) => { if (!tabs.shell.webContents.isDestroyed()) tabs.shell.webContents.send('jb:apply-state', state); } });

  const activeTab = () => tabs.get(tabs.active);
  const shellActions = {
    newTab: (url) => (typeof url === 'string' && /^https?:/.test(url) ? tabs.create(url) : tabs.newTab()),
    closeTab: (id) => tabs.close(Number(id)),
    activate: (id) => tabs.activate(Number(id)),
    navigate: (p) => { if (p && Number.isInteger(p.id) && typeof p.url === 'string') tabs.navigate(p.id, p.url.slice(0, 4000)); },
    back: () => { const t = activeTab(); if (t && t.view.webContents.navigationHistory.canGoBack()) t.view.webContents.navigationHistory.goBack(); },
    forward: () => { const t = activeTab(); if (t && t.view.webContents.navigationHistory.canGoForward()) t.view.webContents.navigationHistory.goForward(); },
    reload: () => { const t = activeTab(); if (t) t.view.webContents.reload(); },
    togglePanel: () => tabs.togglePanel(),
    setLogHeight: (h) => tabs.setLogHeight(h),
    openSettings: () => tabs.create('jb://ext/options.html'),
    openTracker: () => tabs.create('jb://ext/tracker.html'),
    applyStart: () => runner.start(tabs.activeJob()),
    applyPause: () => runner.pause(),
    applyResume: () => runner.resume(),
    applyStop: () => runner.stop(),
    applyUndo: () => runner.undoPage(),
    applyNext: () => runner.continueAfterReview(),
    state: () => { tabs.shellState(); return runner.state(); }
  };
  wireIpc({ api, bus, tabs, extPages, shellActions });

  // Browser shortcuts. Menu accelerators work whichever view has focus.
  const tabWc = () => { const t = activeTab(); return t && t.view.webContents; };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'File', submenu: [
      { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => tabs.newTab() },
      { label: 'Open Location…', accelerator: 'CmdOrCtrl+L', click: () => tabs.focusAddress() },
      { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => { if (tabs.active != null) tabs.close(tabs.active); } }
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => shellActions.reload() },
      { label: 'Back', accelerator: 'CmdOrCtrl+[', click: () => shellActions.back() },
      { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: () => shellActions.forward() },
      { type: 'separator' },
      { label: 'Show/Hide Side Panel', accelerator: 'CmdOrCtrl+Shift+P', click: () => tabs.togglePanel() },
      { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => tabs.cycle(1) },
      { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => tabs.cycle(-1) },
      { type: 'separator' },
      { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => { const w = tabWc(); if (w) w.setZoomLevel(0); } },
      { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => { const w = tabWc(); if (w) w.setZoomLevel(w.getZoomLevel() + 0.5); } },
      { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => { const w = tabWc(); if (w) w.setZoomLevel(w.getZoomLevel() - 0.5); } },
      { type: 'separator' },
      { label: 'Developer Tools for This Page', accelerator: 'Alt+CmdOrCtrl+I', click: () => { const w = tabWc(); if (w) w.toggleDevTools(); } }
    ] },
    { role: 'windowMenu' }
  ]));
  if (SMOKE) require('./smoke').run({ tabs, store, api, runner }).finally(() => app.quit());
  else tabs.create('about:blank');
});

app.on('second-instance', () => {});
app.on('window-all-closed', () => app.quit());
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !store) return;
  e.preventDefault();
  quitting = true;
  if (oauth) oauth.close();
  store.close().finally(() => app.quit());
});
