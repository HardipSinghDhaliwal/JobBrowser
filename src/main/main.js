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
// its pages (side panel, Settings) as jb://ext/… views. The fill
// engine (vendor/jaf-core) is the same copy the extension ships.

const path = require('path');
const { app, session, safeStorage, Menu, clipboard, ipcMain, shell } = require('electron');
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
const { makeBrowser } = require('./browser');
const { makeAgent } = require('./agent');
const { makeAccounts } = require('./accounts');
const { makeApplications } = require('./applications');
const { interviewPrompt } = require('./applications-jd');
const { makeDetector } = require('./captcha');
const { makeAutopilot } = require('./autopilot');
const { makeGmailCode } = require('./gmailcode');
const { makeClaudeCode } = require('./claudecode');
const { makeSetup } = require('./setup');
const { makeAssistant } = require('./assistant');
const { wireSetupWindows } = require('./setup-windows');
const { makeDock } = require('./dock');
const { makeClearing } = require('./clearing');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'vendor', 'extension');
const UI = path.join(ROOT, 'src', 'ui');
const PRELOAD_BRIDGE = path.join(ROOT, 'src', 'preload', 'bridge.js');
const PRELOAD_SHELL = path.join(ROOT, 'src', 'preload', 'shell.js');
const PRELOAD_APPLICATIONS = path.join(ROOT, 'src', 'preload', 'applications.js');
const PRELOAD_ACCOUNTS = path.join(ROOT, 'src', 'preload', 'accounts.js');
const PRELOAD_AUTOPILOT = path.join(ROOT, 'src', 'preload', 'autopilot.js');
const PRELOAD_SETUP = path.join(ROOT, 'src', 'preload', 'setup.js');
const PRELOAD_ASSISTANT = path.join(ROOT, 'src', 'preload', 'assistant.js');
const PRELOAD_CLEAR = path.join(ROOT, 'src', 'preload', 'clear.js');
const PRELOAD_DOCK = path.join(ROOT, 'src', 'preload', 'dock.js');

// Smoke test (tests/e2e/smoke.test.js, npm run test:e2e): a throwaway profile directory, no network
// for the worker, scripted checks, then quit. Never in a packaged build.
const SMOKE = !app.isPackaged && process.env.JOBBROWSER_SMOKE ? process.env.JOBBROWSER_SMOKE : null;
if (SMOKE) { app.setPath('userData', SMOKE); app.setPath('downloads', path.join(SMOKE, 'downloads')); }

app.enableSandbox();
registerPrivileged();
if (!app.requestSingleInstanceLock()) app.quit();

const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);
function lockDown(ses) {
  // The microphone only for the Talk to Autopilot window (voice input), never for a job site.
  const mic = (wc, permission, mediaTypes) => permission === 'media' && !!wc && wc.getURL().startsWith('jb://app/assistant.html') && (mediaTypes || ['audio']).every(m => m === 'audio');
  ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(ALLOWED_PERMISSIONS.has(permission) || mic(wc, permission, details && details.mediaTypes)));
  ses.setPermissionCheckHandler((wc, permission) => ALLOWED_PERMISSIONS.has(permission) || mic(wc, permission));
  ses.setDevicePermissionHandler(() => false);
  ses.on('select-hid-device', (e, _d, cb) => { e.preventDefault(); cb(); });
  ses.on('select-serial-port', (e, _d, cb) => { e.preventDefault(); cb(''); });
  ses.on('select-usb-device', (e, _d, cb) => { e.preventDefault(); cb(); });
}

const safeCrypto = {
  encrypt: (s) => safeStorage.encryptStringAsync(s),
  decrypt: async (buf) => (await safeStorage.decryptStringAsync(buf)).result
};

let jobSessionRef = null;
let store = null, oauth = null, browserData = null, browser = null, agent = null;

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (e) => e.preventDefault());
});

app.whenReady().then(async () => {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error(process.platform === 'darwin' ? 'Secure storage (Keychain) is not available.' : 'Secure storage is not available.');

  const jobSession = session.fromPartition('persist:jobbrowser');
  jobSessionRef = jobSession;
  const extSession = session.fromPartition('persist:jb-ext');
  lockDown(jobSession);
  lockDown(extSession);
  serveOn(extSession, { extRoot: EXT, uiRoot: UI });

  store = await openStore(app.getPath('userData'), safeCrypto);
  browserData = await openStore(app.getPath('userData'), safeCrypto, 'browser.bin');
  const bus = new Bus();
  oauth = makeOAuth();
  const extPages = new Map();   // webContents id → bus context id
  let saveTimer = null;
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => browser.saveSession(), 1000); };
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
    emit: (name, args) => { bus.emit(name, args); if (worker) worker.tabEvent(name, args); if (browser) saveSoon(); },
    onJobTab: (t) => { if (runner) runner.watch(t); }
  });
  browser = makeBrowser({ tabs, data: browserData, jobSession, extSession,
    toShell: (ch, payload) => { if (!tabs.shell.webContents.isDestroyed()) tabs.shell.webContents.send(ch, payload); } });
  tabs.browser = browser;
  const offscreen = makeOffscreen({ extSession, preloadBridge: PRELOAD_BRIDGE, onExtPage });
  // Claude Code (the person's plan), or the API key saved in Setup when it is missing or signed out.
  const claudeCode = makeClaudeCode({ userData: app.getPath('userData'), apiKey: () => String(store.local.get('apiKey').apiKey || '') });
  const { api } = makeApi({ store, tabs, bus, oauth, offscreen, extRoot: EXT, claudeCode });
  store.onChanged.add((changes, areaName) => bus.emit('storage.onChanged', [changes, areaName]));
  worker = startWorker({ api, bus, store, extRoot: EXT, redirectBase: oauth.REDIRECT, offline: !!SMOKE || process.env.JOBBROWSER_OFFLINE === '1' });
  const gmailCode = makeGmailCode({ store, data: browserData, oauth });
  const accounts = makeAccounts({ data: browserData, store, gmail: gmailCode });
  runner = makeRunner({ tabs, store, worker, accounts, captcha: makeDetector({ tabs }), coreRoot: path.join(ROOT, 'vendor', 'jaf-core'), userData: app.getPath('userData'),
    report: (state) => { if (!tabs.shell.webContents.isDestroyed()) tabs.shell.webContents.send('jb:apply-state', state); } });
  // Claude Code's control of the job tabs (agent.js): off unless turned on.
  const applications = makeApplications({ userData: app.getPath('userData') });
  agent = makeAgent({ tabs, runner, worker, store, data: browserData, userData: app.getPath('userData'), applications,
    report: (state) => { if (!tabs.shell.webContents.isDestroyed()) tabs.shell.webContents.send('jb:agent-state', state); } });

  const activeTab = () => tabs.get(tabs.active);
  const shellActions = {
    newTab: (url) => (typeof url === 'string' && /^https?:/.test(url) ? tabs.create(url) : tabs.newTab()),
    closeTab: (id) => tabs.close(Number(id)),
    activate: (id) => tabs.activate(Number(id)),
    navigate: (p) => { if (p && Number.isInteger(p.id) && typeof p.url === 'string') tabs.navigate(p.id, p.url.slice(0, 4000)); },
    back: () => { const t = activeTab(); if (t && t.view.webContents.navigationHistory.canGoBack()) t.view.webContents.navigationHistory.goBack(); },
    forward: () => { const t = activeTab(); if (t && t.view.webContents.navigationHistory.canGoForward()) t.view.webContents.navigationHistory.goForward(); },
    reload: () => { const t = activeTab(); if (!t) return; if (t.failedUrl) { const u = t.failedUrl; t.failedUrl = null; t.view.webContents.loadURL(u).catch(() => {}); } else t.view.webContents.reload(); },
    stop: () => tabs.stop(),
    suggest: (text) => browser.suggest(String(text || '').slice(0, 200)),
    toggleBookmark: () => browser.toggleBookmark(activeTab()),
    openUrl: (u) => { if (typeof u === 'string' && /^https?:/.test(u)) { const t = activeTab(); if (t && t.kind === 'job') tabs.navigate(t.id, u); else tabs.create(u); } },
    openUrlNewTab: (u) => { if (typeof u === 'string' && /^https?:/.test(u)) tabs.create(u, { active: false }); },
    bookmarkMenu: (u) => { if (typeof u === 'string') browser.bookmarkMenu(u); },
    downloadsMenu: () => browser.downloadsMenu(),
    find: (p) => browser.find(String((p && p.text) || '').slice(0, 500), { forward: !(p && p.back), next: !!(p && p.next) }),
    stopFind: () => browser.stopFind(),
    togglePanel: () => tabs.togglePanel(),
    setLogHeight: (h) => tabs.setLogHeight(h),
    openSettings: () => tabs.create('jb://ext/options.html'),
    openApplications: () => openApplications(),
    applyStart: () => runner.start(tabs.activeJob()),
    applyPause: () => runner.pause(),
    applyResume: () => runner.resume(),
    applyStop: () => runner.stop(),
    applyUndo: () => runner.undoPage(),
    applyNext: () => runner.continueAfterReview(),
    agentStop: () => { agent.disable(); buildMenu(); },
    state: () => { tabs.shellState(); agent.push(); return runner.state(); }
  };
  wireIpc({ api, bus, tabs, extPages, shellActions });

  // Job Site Accounts: one small window, the only page that can reach accounts.js.
  let accountsWin = null;
  const dock = makeDock({ tabs, extSession, preloadDock: PRELOAD_DOCK });
  const openAccounts = () => {
    if (accountsWin && !accountsWin.isDestroyed()) { accountsWin.focus(); return; }
    accountsWin = dock.open('accounts', { url: 'jb://app/accounts.html', preload: PRELOAD_ACCOUNTS, width: 460, title: 'Job Site Accounts' });
  };
  ipcMain.handle('jb:accounts', (event, req) => {
    if (!accountsWin || accountsWin.isDestroyed() || event.sender !== accountsWin.webContents
      || !String(event.senderFrame && event.senderFrame.url).startsWith('jb://app/accounts.html') || event.senderFrame.parent) throw new Error('not allowed');
    if (req && req.action === 'save' && req.payload && typeof req.payload === 'object') return accounts.save(req.payload);
    if (req && req.action === 'forget' && typeof req.payload === 'string') return accounts.forget(req.payload);
    return accounts.view();
  });

  // Clear Browsing Data: history (by range), cache, and, only if ticked, cookies, on the job session.
  // The extension session is not passed to clearing.js at all.
  const clearing = makeClearing({ jobSession, data: browserData.local, userData: app.getPath('userData') });
  let clearWin = null;
  const openClear = () => {
    if (clearWin && !clearWin.isDestroyed()) { clearWin.focus(); return; }
    clearWin = dock.open('clear', { url: 'jb://app/clear.html', preload: PRELOAD_CLEAR, width: 420, title: 'Clear Browsing Data' });
  };
  ipcMain.handle('jb:clear', async (event, req) => {
    if (!clearWin || clearWin.isDestroyed() || event.sender !== clearWin.webContents
      || !String(event.senderFrame && event.senderFrame.url).startsWith('jb://app/clear.html') || event.senderFrame.parent) throw new Error('not allowed');
    if (req && req.action === 'run') {
      try { return await clearing.run(req.payload); } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
    }
    return clearing.view();
  });

  // Applications: search past applications and open the resume sent / the job posting / the saved JD.
  // The page names an entry by id; the paths and URLs are looked up here, never taken from the page.
  let applicationsWin = null;
  const openApplications = () => {
    if (applicationsWin && !applicationsWin.isDestroyed()) { applicationsWin.focus(); return; }
    applicationsWin = dock.open('applications', { url: 'jb://app/applications.html', preload: PRELOAD_APPLICATIONS, width: 560, title: 'Applications' });
  };
  ipcMain.handle('jb:applications', async (event, req) => {
    if (!applicationsWin || applicationsWin.isDestroyed() || event.sender !== applicationsWin.webContents
      || !String(event.senderFrame && event.senderFrame.url).startsWith('jb://app/applications.html') || event.senderFrame.parent) throw new Error('not allowed');
    const action = req && req.action;
    if (action === 'search') return applications.search(String(req.query || '').slice(0, 200), 300);
    const e = Number.isInteger(req && req.id) ? applications.get(req.id) : null;
    if (!e) return { ok: false, error: 'Entry not found: search again.' };
    if (action === 'openResume' && e.resume) { const err = await shell.openPath(e.resume); return { ok: !err, error: err }; }
    if (action === 'getJd' && e.jd) return { ok: true, text: applications.jdText(e) };
    if ((action === 'copyJd' || action === 'copyPrompt') && e.jd) {
      const text = applications.jdText(e);
      clipboard.writeText(action === 'copyJd' ? text : interviewPrompt(e, text, e.resume));
      return { ok: true };
    }
    if (action === 'openJob' && /^https?:/.test(e.jobUrl)) { tabs.create(e.jobUrl); return { ok: true }; }
    return { ok: false, error: 'Nothing to open.' };
  });

  // Autopilot: one window, the only page that can reach autopilot.js. Long runs are
  // started and reported through 'jb:autopilot-state'; the call itself returns at once.
  let autopilotWin = null;
  const autopilot = makeAutopilot({ tabs, store, data: browserData, runner, agent, userData: app.getPath('userData'),
    askClaude: (r) => claudeCode.ask(r),
    gmail: gmailCode,
    report: (v) => { if (autopilotWin && !autopilotWin.isDestroyed()) autopilotWin.webContents.send('jb:autopilot-state', v); } });
  agent.setAutopilot(autopilot);

  // Setup (install, sign in, API key, Agent mode) and Talk to Autopilot: two small windows.
  let setupWin = null;
  const setup = makeSetup({ claudeCode, store, agent, userData: app.getPath('userData'), openExternal: (u) => shell.openExternal(u), report: (v) => setupWin.sendSetup(v) });
  setupWin = wireSetupWindows({ dock, setup, assistant: makeAssistant({ claudeCode, store, data: browserData }),
    preloads: { setup: PRELOAD_SETUP, assistant: PRELOAD_ASSISTANT } });
  const openAutopilot = () => {
    if (autopilotWin && !autopilotWin.isDestroyed()) { autopilotWin.focus(); return; }
    autopilotWin = dock.open('autopilot', { url: 'jb://app/autopilot.html', preload: PRELOAD_AUTOPILOT, width: 520, title: 'Autopilot' });
    autopilot.importOnce();
  };
  const AUTOPILOT_ACTIONS = {
    view: () => autopilot.view(),
    saveSettings: (p) => (p && typeof p === 'object' && !Array.isArray(p) ? autopilot.saveSettings(p) : autopilot.view()),
    findAndApply: () => { autopilot.findAndApply().catch(() => {}); return autopilot.view(); },
    submitReady: () => { autopilot.submitReady().catch(() => {}); return autopilot.view(); },
    submitOne: (id) => { if (typeof id === 'string') autopilot.submitOne(id).catch(() => {}); return autopilot.view(); },
    skip: (id) => (typeof id === 'string' ? autopilot.skip(id) : autopilot.view()),
    markDone: (id) => (typeof id === 'string' ? autopilot.markDone(id) : autopilot.view()),
    open: (id) => (typeof id === 'string' ? autopilot.open(id) : autopilot.view()),
    openAssistant: () => { setupWin.openAssistant(); return autopilot.view(); },
    openSetup: () => { setupWin.openSetup(); return autopilot.view(); },
    stop: () => autopilot.stop(),
    clearDone: () => autopilot.clearDone(),
    stopNow: () => autopilot.stopNow(),
    pause: () => autopilot.pause(),
    resume: () => autopilot.resume(),
    log: (id) => autopilot.log(typeof id === 'string' ? id : null),
    shot: (id) => (typeof id === 'string' ? autopilot.shot(id) : ''),
    askPage: (p) => autopilot.askPage(p && typeof p.id === 'string' ? p.id : null, p && typeof p.question === 'string' ? p.question.slice(0, 600) : ''),
    tryPage: (p) => { if (p && typeof p.id === 'string') autopilot.tryPage(p.id, typeof p.goal === 'string' ? p.goal : '').catch(() => {}); return autopilot.view(); },
    reportPreview: (id) => autopilot.reportPreview(typeof id === 'string' ? id : null),
    reportSave: () => autopilot.reportSave(),
    reportEmail: () => autopilot.reportEmail()
  };
  ipcMain.handle('jb:autopilot', (event, req) => {
    if (!autopilotWin || autopilotWin.isDestroyed() || event.sender !== autopilotWin.webContents
      || !String(event.senderFrame && event.senderFrame.url).startsWith('jb://app/autopilot.html') || event.senderFrame.parent) throw new Error('not allowed');
    const fn = req && Object.prototype.hasOwnProperty.call(AUTOPILOT_ACTIONS, req.action) ? AUTOPILOT_ACTIONS[req.action] : AUTOPILOT_ACTIONS.view;
    return fn(req && req.payload);
  });

  // Browser shortcuts. Menu accelerators work whichever view has focus.
  // The History and Bookmarks menus are rebuilt when either changes.
  const tabWc = () => { const t = activeTab(); return t && t.view.webContents; };
  const toShell = (ch, p) => { if (!tabs.shell.webContents.isDestroyed()) tabs.shell.webContents.send(ch, p); };
  const buildMenu = () => Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => tabs.newTab() },
      { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => browser.reopenClosed() },
      { label: 'Open Location…', accelerator: 'CmdOrCtrl+L', click: () => tabs.focusAddress() },
      { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: (_i, w) => { if (w && w !== tabs.win && !w.isDestroyed()) w.close(); else if (tabs.active != null) tabs.close(tabs.active); } },
      { type: 'separator' },
      { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => { const w = tabWc(); if (w) w.print(); } },
      ...(process.platform === 'darwin' ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Exit' }])
    ] },
    { label: 'Edit', submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }, { type: 'separator' },
      { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => toShell('jb:find-open') },
      { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => toShell('jb:find-next', { back: false }) },
      { label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', click: () => toShell('jb:find-next', { back: true }) }
    ] },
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
    { label: 'History', submenu: [
      { label: 'Back', click: () => shellActions.back() },
      { label: 'Forward', click: () => shellActions.forward() },
      { type: 'separator' }, ...browser.historyItems(), { type: 'separator' },
      { label: 'Clear Browsing Data…', accelerator: 'CmdOrCtrl+Shift+Delete', click: openClear }
    ] },
    { label: 'Bookmarks', submenu: [
      { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: () => browser.toggleBookmark(activeTab()) },
      { type: 'separator' },
      ...browser.bookmarks().slice(0, 30).map(b => ({ label: String(b.title).slice(0, 70), click: () => tabs.create(b.url) }))
    ] },
    { label: 'Tab', submenu: [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ label: `Tab ${n}`, accelerator: `CmdOrCtrl+${n}`, click: () => tabs.goTo(n - 1) })),
      { label: 'Last Tab', accelerator: 'CmdOrCtrl+9', click: () => tabs.goTo('last') }
    ] },
    { label: 'Autopilot', submenu: [
      { label: 'Open Autopilot…', accelerator: 'CmdOrCtrl+Shift+A', click: openAutopilot }
    ] },
    { label: 'Applications', submenu: [
      { label: 'Search Applications…', accelerator: 'CmdOrCtrl+Shift+J', click: openApplications }
    ] },
    { label: 'Accounts', submenu: [
      { label: 'Job Site Accounts…', click: openAccounts }
    ] },
    { label: 'Claude', submenu: [
      { label: 'Let Claude Code Control Job Tabs', type: 'checkbox', checked: agent.state().on,
        click: async (item) => { if (item.checked) await agent.enable(); else agent.disable(); buildMenu(); } },
      { label: 'Set Up Claude…', click: () => setupWin.openSetup() },
      { label: 'Talk to Autopilot…', click: () => setupWin.openAssistant() },
      { label: 'Copy Claude Code Setup Command', click: () => clipboard.writeText(agent.setupCommand()) },
      { type: 'separator' },
      { label: 'New Access Key', click: () => { agent.rotateKey(); clipboard.writeText(agent.setupCommand()); } }
    ] },
    { role: 'windowMenu' }
  ]));
  buildMenu();
  if (!SMOKE && (agent.wanted() || process.argv.includes('--agent'))) agent.start().then(buildMenu);
  // First run: if Claude is not usable yet, offer Setup once.
  if (!SMOKE && !browserData.local.get('setupSeen').setupSeen) {
    setup.status().then((v) => { if (!v.ready) { browserData.local.set({ setupSeen: true }); setupWin.openSetup(); } }).catch(() => {});
  }
  let menuTimer = null;
  browserData.onChanged.add(() => { clearTimeout(menuTimer); menuTimer = setTimeout(buildMenu, 400); });
  if (SMOKE) require('./smoke').run({ tabs, store, api, runner, browser, worker, browserData }).finally(() => app.quit());
  else if (!browser.restoreSession()) tabs.create('about:blank');
});

app.on('second-instance', () => {});
app.on('window-all-closed', () => app.quit());
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !store) return;
  e.preventDefault();
  quitting = true;
  if (oauth) oauth.close();
  if (agent) agent.close();
  try { if (browser) browser.saveSession(); } catch (_) {}
  // Write cookies to disk now: a rebuild that kills the app must not lose the logins.
  Promise.all([jobSessionRef ? jobSessionRef.cookies.flushStore().catch(() => {}) : null, store.close(), browserData ? browserData.close() : null]).finally(() => app.quit());
});
