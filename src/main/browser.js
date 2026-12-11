// browser.js — what makes the job tabs a browser and not just a viewer:
// history and address-bar suggestions, bookmarks, reopen closed tab, tabs
// restored at launch, downloads, the right-click menu, find in page, error
// pages, sign-in popups, HTML full screen, printing, clear browsing data.
//
// Its data (history, bookmarks, last session) is a second encrypted file
// (<userData>/browser.bin, same safeStorage key), apart from the extension's
// profile store.

const path = require('path');
const fs = require('fs');
const { Menu, clipboard, shell, dialog, app } = require('electron');
const { isPopup, popupBounds } = require('./popup');

const HISTORY_MAX = 5000;
const CLOSED_MAX = 25;
const SEARCH = 'https://www.google.com/search?q=';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function makeBrowser({ tabs, data, jobSession, extSession, toShell }) {
  const d = data.local;
  const get = (k, def) => (d.get({ [k]: def }))[k];
  let closed = [];
  const downloads = [];          // { id, name, path, state, received, total }
  const finding = new Map();     // tab id → last search text

  // ── history and suggestions ────────────────────────────────────────────
  function visit(url, title) {
    if (!/^https?:/.test(url)) return;
    const h = get('history', []).filter(x => x.url !== url);
    h.unshift({ url, title: title || url, at: Date.now() });
    d.set({ history: h.slice(0, HISTORY_MAX) });
  }
  function retitle(url, title) {
    const h = get('history', []);
    const e = h.find(x => x.url === url);
    if (e && title && e.title !== title) { e.title = title; d.set({ history: h }); }
  }
  function suggest(text) {
    const q = String(text || '').toLowerCase().trim();
    if (!q) return [];
    const seen = new Set(), out = [];
    for (const x of [...get('bookmarks', []), ...get('history', [])]) {
      if (seen.has(x.url)) continue;
      if (x.url.toLowerCase().includes(q) || String(x.title).toLowerCase().includes(q)) { seen.add(x.url); out.push({ url: x.url, title: x.title }); }
      if (out.length >= 8) break;
    }
    return out;
  }
  // What the address bar's text means: a URL or a search.
  function resolve(input) {
    const s = String(input || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (/^localhost(:\d+)?(\/|$)/.test(s) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s)) return 'https://' + s;
    return SEARCH + encodeURIComponent(s);
  }

  // ── bookmarks ──────────────────────────────────────────────────────────
  const bookmarks = () => get('bookmarks', []);
  const isBookmarked = (url) => bookmarks().some(b => b.url === url);
  function toggleBookmark(t) {
    if (!t || t.kind !== 'job') return;
    const wc = t.view.webContents, url = wc.getURL();
    if (!/^https?:/.test(url)) return;
    const b = bookmarks();
    d.set({ bookmarks: isBookmarked(url) ? b.filter(x => x.url !== url) : [...b, { url, title: wc.getTitle() || url }] });
    tabs.shellState();
  }
  function bookmarkMenu(url) {
    Menu.buildFromTemplate([
      { label: 'Open in New Tab', click: () => tabs.create(url) },
      { label: 'Copy Link', click: () => clipboard.writeText(url) },
      { type: 'separator' },
      { label: 'Remove Bookmark', click: () => { d.set({ bookmarks: bookmarks().filter(x => x.url !== url) }); tabs.shellState(); } }
    ]).popup({ window: tabs.win });
  }

  // ── closed tabs and the last session ───────────────────────────────────
  function remember(t) {
    if (!t || t.kind !== 'job') return;
    const url = t.view.webContents.getURL();
    if (/^https?:/.test(url)) closed = [url, ...closed].slice(0, CLOSED_MAX);
  }
  function reopenClosed() { const url = closed.shift(); if (url) tabs.create(url); }
  function saveSession() {
    const open = tabs.order.map(id => tabs.get(id)).filter(t => t && t.kind === 'job')
      .map(t => t.failedUrl || t.view.webContents.getURL()).filter(u => /^https?:/.test(u));
    d.set({ lastSession: open });
  }
  function restoreSession() {
    const urls = get('lastSession', []);
    urls.forEach((u, i) => tabs.create(u, { active: i === urls.length - 1 }));
    return urls.length;
  }

  // ── downloads ──────────────────────────────────────────────────────────
  const shellDownloads = () => toShell('jb:downloads', downloads.map(({ item, ...x }) => x));
  // Job sites and the side panel (Compile & Download, .tex, .txt, cover
  // letters …) both save to ~/Downloads.
  const onDownload = (_e, item) => {
    const dir = app.getPath('downloads');
    const base = item.getFilename().replace(/[/\\:]/g, '_') || 'download';
    const ext = path.extname(base), stem = base.slice(0, base.length - ext.length);
    let file = path.join(dir, base);
    for (let i = 1; fs.existsSync(file); i++) file = path.join(dir, `${stem} (${i})${ext}`);
    item.setSavePath(file);
    const rec = { id: downloads.length + 1, name: path.basename(file), path: file, state: 'progressing', received: 0, total: item.getTotalBytes(), item };
    downloads.unshift(rec);
    item.on('updated', (_ev, state) => { rec.state = state; rec.received = item.getReceivedBytes(); shellDownloads(); });
    item.once('done', (_ev, state) => { rec.state = state; rec.received = item.getReceivedBytes(); delete rec.item; shellDownloads(); });
    shellDownloads();
  };
  jobSession.on('will-download', onDownload);
  if (extSession) extSession.on('will-download', onDownload);
  function downloadsMenu() {
    const items = downloads.slice(0, 15).map(x => ({
      label: `${x.name} — ${x.state === 'completed' ? 'done' : x.state === 'progressing' ? Math.round((x.received / (x.total || 1)) * 100) + '%' : x.state}`,
      click: () => { if (x.state === 'completed') shell.showItemInFolder(x.path); }
    }));
    Menu.buildFromTemplate([...(items.length ? items : [{ label: 'No downloads yet', enabled: false }]), { type: 'separator' },
      { label: 'Open Downloads Folder', click: () => shell.openPath(app.getPath('downloads')) }]).popup({ window: tabs.win });
  }

  // ── a job tab ──────────────────────────────────────────────────────────
  function attach(t) {
    const wc = t.view.webContents;
    wc.on('did-navigate', (_e, url) => { if (/^https?:/.test(url)) { t.failedUrl = null; visit(url, wc.getTitle()); } });
    wc.on('page-title-updated', (_e, title) => retitle(wc.getURL(), title));
    wc.on('page-favicon-updated', (_e, icons) => { t.favicon = (icons || []).find(u => /^https:/.test(u)) || null; tabs.shellState(); });
    wc.on('did-start-navigation', (d2) => { if (d2.isMainFrame && !d2.isSameDocument) { t.favicon = null; } });
    wc.on('found-in-page', (_e, r) => toShell('jb:find-result', { active: r.activeMatchOrdinal, matches: r.matches }));
    wc.on('enter-html-full-screen', () => { tabs.htmlFullscreen = true; tabs.win.setFullScreen(true); tabs.layout(); });
    wc.on('leave-html-full-screen', () => { tabs.htmlFullscreen = false; tabs.win.setFullScreen(false); tabs.layout(); });
    wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
      if (!isMain || code === -3) return;            // -3: navigation replaced by another (not an error)
      t.failedUrl = url;
      const html = `<!doctype html><meta charset="utf-8"><title>Can't open this page</title><body style="font:15px -apple-system,system-ui,sans-serif;max-width:560px;margin:80px auto;color:#333">
        <h2>This page didn't load</h2><p>${esc(url)}</p><p style="color:#888">${esc(desc)} (${code})</p><p>Check the address or your connection, then reload (${process.platform === 'darwin' ? '⌘R' : 'Ctrl+R'}).</p>`;
      wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html), { baseURLForDataURL: '' }).catch(() => {});
    });
    wc.on('context-menu', (_e, p) => contextMenu(t, p));
  }

  function contextMenu(t, p) {
    const wc = t.view.webContents;
    const items = [];
    if (p.misspelledWord) {
      for (const s of (p.dictionarySuggestions || []).slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
      items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
    }
    if (p.linkURL && /^https?:/.test(p.linkURL)) {
      items.push({ label: 'Open Link in New Tab', click: () => tabs.create(p.linkURL, { active: false }) },
        { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) }, { type: 'separator' });
    }
    if (p.mediaType === 'image' && /^https?:/.test(p.srcURL)) {
      items.push({ label: 'Open Image in New Tab', click: () => tabs.create(p.srcURL, { active: false }) },
        { label: 'Save Image As…', click: () => wc.downloadURL(p.srcURL) },
        { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) }, { type: 'separator' });
    }
    if (p.isEditable) {
      items.push({ role: 'undo', enabled: p.editFlags.canUndo }, { role: 'redo', enabled: p.editFlags.canRedo }, { type: 'separator' },
        { role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy },
        { role: 'paste', enabled: p.editFlags.canPaste }, { role: 'selectAll' }, { type: 'separator' });
    } else if (p.selectionText) {
      const sel = p.selectionText.trim().slice(0, 200);
      items.push({ role: 'copy' }, { label: `Search Google for “${sel.length > 30 ? sel.slice(0, 30) + '…' : sel}”`, click: () => tabs.create(SEARCH + encodeURIComponent(sel)) }, { type: 'separator' });
    }
    if (!p.isEditable && !p.selectionText && !p.linkURL) {
      items.push({ label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
        { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
        { label: 'Reload', click: () => wc.reload() }, { type: 'separator' },
        { label: isBookmarked(wc.getURL()) ? 'Remove Bookmark' : 'Bookmark This Page', click: () => toggleBookmark(t) },
        { label: 'Print…', click: () => wc.print() }, { type: 'separator' });
    }
    items.push({ label: 'Inspect', click: () => { wc.inspectElement(p.x, p.y); } });
    Menu.buildFromTemplate(items).popup({ window: tabs.win });
  }

  // Sign-in and other popups (window.open with a size) stay real child
  // windows of the main one, in the opener's session, so the page that opened
  // them gets its answer back; links and plain window.open become tabs.
  function windowOpen(t, { url, disposition, features }) {
    if (!/^https?:|^about:blank$/.test(url)) return { action: 'deny' };
    if (isPopup({ disposition, features })) {
      const b = popupBounds(features, tabs.win.getBounds());
      return { action: 'allow', overrideBrowserWindowOptions: { ...b, parent: tabs.win, modal: false, minimizable: false, fullscreenable: false,
        autoHideMenuBar: true, show: true,
        webPreferences: { session: jobSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } } };
    }
    setImmediate(() => tabs.create(url, { active: disposition !== 'background-tab' }));
    return { action: 'deny' };
  }

  // ── find in page ───────────────────────────────────────────────────────
  function find(text, { forward = true, next = false } = {}) {
    const t = tabs.get(tabs.active);
    if (!t) return;
    const wc = t.view.webContents;
    if (!text) { wc.stopFindInPage('clearSelection'); finding.delete(t.id); toShell('jb:find-result', { active: 0, matches: 0 }); return; }
    const again = finding.get(t.id) === text && next;
    finding.set(t.id, text);
    wc.findInPage(text, { forward, findNext: !again });
  }
  function stopFind() { const t = tabs.get(tabs.active); if (t) t.view.webContents.stopFindInPage('keepSelection'); }

  // ── history menu, clearing ─────────────────────────────────────────────
  function historyItems() {
    return get('history', []).slice(0, 15).map(h => ({ label: (h.title || h.url).slice(0, 70), click: () => tabs.create(h.url) }));
  }
  async function clearBrowsingData() {
    const r = await dialog.showMessageBox(tabs.win, { type: 'warning', buttons: ['Clear', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Clear browsing data?', detail: 'Removes history and every job site\'s cookies, logins and cached files. Bookmarks and your profile stay.' });
    if (r.response !== 0) return false;
    d.set({ history: [] });
    closed = [];
    await jobSession.clearStorageData();
    await jobSession.clearCache();
    return true;
  }

  return { attach, windowOpen, suggest, resolve, toggleBookmark, isBookmarked, bookmarks, bookmarkMenu, remember, reopenClosed,
    saveSession, restoreSession, downloadsMenu, find, stopFind, historyItems, clearBrowsingData, downloadsCount: () => downloads.filter(x => x.state === 'progressing').length };
}

module.exports = { makeBrowser };
