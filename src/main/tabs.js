// tabs.js — the window: toolbar, job tabs, and the docked side panel.
//
// One BaseWindow holds WebContentsViews:
//   shell   the toolbar and the Apply step log (src/ui/shell.html), full size,
//           underneath everything; draws the chrome around the other views
//   tabs    one per job site tab, in the 'persist:jobbrowser' session:
//           sandboxed, context-isolated, no preload, no bridge of any kind
//   panel   the extension's side panel (jb://ext/popup.html) on the right
//   dock    a tool panel (Autopilot, assistant, setup, accounts; dock.js) in its place
//   ext     extension pages opened as tabs (Settings, tracker), with the bridge
//
// Tab ids are small integers, like Chrome's. Events go out through `emit`:
//   tabs.onUpdated(id, change, tab) · tabs.onActivated({ tabId }) · tabs.onRemoved(id)

const { BaseWindow, WebContentsView, shell, screen, nativeTheme } = require('electron');
const { FrameManager } = require('./frames');

// Windows' caption buttons sit on the tab strip (36 px, colours of #bar in shell.css).
const overlay = () => (nativeTheme.shouldUseDarkColors
  ? { color: '#232322', symbolColor: '#ecece8', height: 36 }
  : { color: '#e7e7e4', symbolColor: '#1d1d1b', height: 36 });

const TOOLBAR_H = 112;   // tab strip 36 + toolbar 46 + bookmarks/find bar 30
const PANEL_W = 400;

class Tabs {
  constructor({ jobSession, extSession, preloadBridge, preloadShell, emit, onExtPage, onJobTab }) {
    this.jobSession = jobSession;
    this.extSession = extSession;
    this.preloadBridge = preloadBridge;
    this.emit = emit;
    this.onExtPage = onExtPage;
    this.onJobTab = onJobTab || (() => {});
    this.tabs = new Map();        // id → { id, view, kind: 'job'|'ext', frames? }
    this.order = [];
    this.active = null;
    this.next = 1;
    this.logHeight = 0;
    this.panelOpen = true;

    // Full size, tabs in the title bar, like a browser: macOS insets its
    // traffic lights on the left; Windows draws minimize / maximize / close
    // over the right end of the tab strip, in the strip's colours.
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const frame = process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 12 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: overlay() };
    this.win = new BaseWindow({ width, height, minWidth: 900, minHeight: 600, title: 'JobBrowser', show: false, ...frame });
    if (process.platform !== 'darwin') nativeTheme.on('updated', () => { try { this.win.setTitleBarOverlay(overlay()); } catch (_) {} });
    this.shell = new WebContentsView({ webPreferences: { session: extSession, preload: preloadShell, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    this.win.contentView.addChildView(this.shell);
    this.shell.webContents.loadURL('jb://app/shell.html');
    this.panel = new WebContentsView({ webPreferences: { session: extSession, preload: preloadBridge, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    this.win.contentView.addChildView(this.panel);
    this.panel.webContents.loadURL('jb://ext/popup.html');
    onExtPage('panel', this.panel.webContents);
    this.win.on('resize', () => this.layout());
    this.layout();
    this.win.maximize();
    this.win.show();
  }

  bounds() {
    const [w, h] = this.win.getContentSize();
    const dw = this.dock ? Math.min(this.dock.width(), Math.max(0, w - 480)) : 0;   // a docked tool panel hides the side panel
    const pw = this.panelOpen && !dw ? PANEL_W : 0;
    if (this.htmlFullscreen) {   // a video or page asked for full screen: the page gets the whole window
      return { shell: { x: 0, y: 0, width: w, height: h }, tab: { x: 0, y: 0, width: w, height: h }, panel: { x: w, y: 0, width: 0, height: 0 }, dock: null };
    }
    return {
      shell: { x: 0, y: 0, width: w, height: h },
      tab: { x: 0, y: TOOLBAR_H, width: w - pw - dw, height: h - TOOLBAR_H },
      panel: { x: w - pw, y: TOOLBAR_H + this.logHeight, width: pw, height: Math.max(0, h - TOOLBAR_H - this.logHeight) },
      dock: dw ? { x: w - dw, y: TOOLBAR_H + this.logHeight, width: dw, height: Math.max(0, h - TOOLBAR_H - this.logHeight) } : null
    };
  }

  layout() {
    if (this.win.isDestroyed()) return;
    const b = this.bounds();
    this.shell.setBounds(b.shell);
    this.panel.setBounds(b.panel);
    if (this.dock) this.dock.layout(b.dock);
    for (const t of this.tabs.values()) t.view.setBounds(t.id === this.active ? b.tab : { x: 0, y: 0, width: 0, height: 0 });
    this.shellState();
  }

  setLogHeight(h) {
    const v = Math.max(0, Math.min(480, Math.round(Number(h) || 0)));
    if (v !== this.logHeight) { this.logHeight = v; this.layout(); }
  }
  togglePanel() { this.panelOpen = !this.panelOpen; this.layout(); }

  // A new blank tab with the cursor in the address bar.
  newTab() {
    const info = this.create('about:blank');
    this.focusAddress();
    return info;
  }
  focusAddress() {
    if (this.shell.webContents.isDestroyed()) return;
    this.shell.webContents.focus();
    this.shell.webContents.send('jb:focus-url');
  }
  cycle(step) {
    if (!this.order.length) return;
    const i = this.order.indexOf(this.active);
    this.activate(this.order[(i + step + this.order.length) % this.order.length]);
  }

  info(t) {
    const wc = t.view.webContents;
    const url = t.failedUrl || wc.getURL();
    return { id: t.id, windowId: 1, index: this.order.indexOf(t.id), active: t.id === this.active, url,
      title: t.failedUrl ? 'Page not loaded' : wc.getTitle(), status: wc.isLoading() ? 'loading' : 'complete', kind: t.kind,
      favIconUrl: t.favicon || undefined };
  }

  create(url, { active = true } = {}) {
    const ext = /^jb:\/\/ext\//.test(url);
    if (!ext && !/^https?:\/\//i.test(url) && url !== 'about:blank') throw new Error('only http(s) pages open in tabs');
    const id = this.next++;
    const view = new WebContentsView({ webPreferences: ext
      ? { session: this.extSession, preload: this.preloadBridge, sandbox: true, contextIsolation: true, nodeIntegration: false }
      : { session: this.jobSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, safeDialogs: true,
          // Keep drawing while the window is covered, so Apply's and Claude's clicks still land.
          backgroundThrottling: false } });
    const t = { id, view, kind: ext ? 'ext' : 'job' };
    if (!ext) t.frames = new FrameManager(view.webContents);
    this.tabs.set(id, t);
    this.order.push(id);
    this.win.contentView.addChildView(view, this.win.contentView.children.indexOf(this.panel));
    const wc = view.webContents;
    if (ext) this.onExtPage('tab:' + id, wc); else { this.guardJobTab(t); if (this.browser) this.browser.attach(t); }
    const changed = (change) => { this.emit('tabs.onUpdated', [id, change, this.info(t)]); this.shellState(); };
    wc.on('did-start-loading', () => changed({ status: 'loading' }));
    wc.on('did-stop-loading', () => changed({ status: 'complete' }));
    wc.on('page-title-updated', () => changed({ title: wc.getTitle() }));
    wc.on('did-navigate', (_e, u) => changed({ url: u }));
    wc.on('did-navigate-in-page', (_e, u) => changed({ url: u }));
    wc.loadURL(url).catch(() => {});
    if (active || !this.active) this.activate(id);
    return this.info(t);
  }

  // Job tabs: new windows become tabs, navigation stays on the web.
  guardJobTab(t) {
    const wc = t.view.webContents;
    wc.setWindowOpenHandler((d) => (this.browser ? this.browser.windowOpen(t, d) : { action: 'deny' }));
    // A sign-in popup: same rules as a tab, and it cannot open more windows.
    wc.on('did-create-window', (child) => {
      const cw = child.webContents;
      cw.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) setImmediate(() => this.create(url)); return { action: 'deny' }; });
      cw.on('will-navigate', (e, url) => { if (!/^https?:\/\//i.test(url)) e.preventDefault(); });
      cw.on('will-attach-webview', (e) => e.preventDefault());
      // Esc or Cmd/Ctrl+W closes it; once it is gone the opener tab is in front again.
      cw.on('before-input-event', (e, i) => {
        if (i.type === 'keyDown' && (i.key === 'Escape' || ((i.meta || i.control) && i.key.toLowerCase() === 'w'))) { e.preventDefault(); if (!child.isDestroyed()) child.close(); }
      });
      child.once('closed', () => {
        if (!this.tabs.has(t.id)) return;
        this.activate(t.id);
        if (this.win && !this.win.isDestroyed()) { this.win.focus(); t.view.webContents.focus(); }
      });
      if (this.onPopup) this.onPopup(child, t);
    });
    wc.on('will-navigate', (e, url) => {
      if (/^https?:\/\//i.test(url) || url === 'about:blank') return;
      e.preventDefault();
      if (/^mailto:/i.test(url)) shell.openExternal(url);   // a mail link: the system mail app
    });
    wc.on('will-attach-webview', (e) => e.preventDefault());
    t.frames.attach().catch((e) => console.error('[tabs] debugger attach failed:', e.message));
    this.onJobTab(t);
  }

  activate(id) {
    if (!this.tabs.has(id)) return;
    this.active = id;
    this.layout();
    this.emit('tabs.onActivated', [{ tabId: id, windowId: 1 }]);
  }

  close(id) {
    const t = this.tabs.get(id);
    if (!t) return;
    if (this.browser) this.browser.remember(t);
    if (t.frames) t.frames.detach();
    this.win.contentView.removeChildView(t.view);
    t.view.webContents.close();
    this.tabs.delete(id);
    this.order = this.order.filter(x => x !== id);
    this.emit('tabs.onRemoved', [id, { windowId: 1, isWindowClosing: false }]);
    if (this.active === id) this.active = null;
    if (!this.active && this.order.length) this.activate(this.order[this.order.length - 1]);
    else this.layout();
  }

  // The tab the side panel works on: the active job tab, else the last one.
  activeJob() {
    const t = this.tabs.get(this.active);
    if (t && t.kind === 'job') return t;
    for (let i = this.order.length - 1; i >= 0; i--) { const x = this.tabs.get(this.order[i]); if (x.kind === 'job') return x; }
    return null;
  }

  get(id) { return this.tabs.get(id) || null; }
  list() { return this.order.map(id => this.info(this.tabs.get(id))); }

  navigate(id, input) {
    const t = this.tabs.get(id);
    if (!t || t.kind !== 'job') return;
    const url = this.browser ? this.browser.resolve(input) : String(input || '');
    if (!/^https?:\/\//i.test(url)) return;
    t.failedUrl = null;
    t.view.webContents.loadURL(url).catch(() => {});
  }

  stop() { const t = this.tabs.get(this.active); if (t) t.view.webContents.stop(); }
  goTo(index) { const id = index === 'last' ? this.order[this.order.length - 1] : this.order[index]; if (id != null) this.activate(id); }

  shellState() {
    if (this.win.isDestroyed() || this.shell.webContents.isDestroyed()) return;
    const active = this.tabs.get(this.active);
    const wc = active && active.view.webContents;
    this.shell.webContents.send('jb:shell-state', {
      tabs: this.list(), active: this.active, panelOpen: this.panelOpen, fullscreen: !!this.htmlFullscreen,
      canBack: !!(wc && wc.navigationHistory.canGoBack()),
      canForward: !!(wc && wc.navigationHistory.canGoForward()),
      loading: !!(wc && wc.isLoading()),
      bookmarked: !!(this.browser && wc && this.browser.isBookmarked(wc.getURL())),
      bookmarks: this.browser ? this.browser.bookmarks().slice(0, 40) : [],
      downloadsActive: this.browser ? this.browser.downloadsCount() : 0
    });
  }
}

module.exports = { Tabs, TOOLBAR_H, PANEL_W };
