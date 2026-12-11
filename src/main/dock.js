// dock.js — the tool panels (Autopilot, Talk to Autopilot, Set Up Claude, Job Site Accounts)
// shown INSIDE the main window, docked on the right, instead of as separate windows.
//
// Each panel is two WebContentsViews on tabs.win: a thin title bar (dock.html, with a close
// button) and the page itself with its own preload. One panel shows at a time; the job page
// and the extension side panel make room (tabs.bounds). Closing destroys the page, like
// closing a window did. Esc or Cmd/Ctrl+W in the panel closes it (or, first, lets the page
// handle Esc through window.__dockEsc(), e.g. to cancel a recording).

const { WebContentsView, ipcMain } = require('electron');

const BAR_H = 28;

function makeDock({ tabs, extSession, preloadDock }) {
  const panels = new Map();   // name → { name, bar, view, width, destroyed }
  let current = null;
  const web = (preload) => ({ session: extSession, preload, sandbox: true, contextIsolation: true, nodeIntegration: false });

  const dock = {
    width: () => (current && !current.destroyed ? current.width : 0),
    layout(r) {   // r: the strip the dock may use, or null
      for (const p of panels.values()) {
        const on = r && p === current;
        p.bar.setBounds(on ? { x: r.x, y: r.y, width: r.width, height: BAR_H } : { x: 0, y: 0, width: 0, height: 0 });
        p.view.setBounds(on ? { x: r.x, y: r.y + BAR_H, width: r.width, height: Math.max(0, r.height - BAR_H) } : { x: 0, y: 0, width: 0, height: 0 });
      }
    },
    close(name) {
      const p = panels.get(name);
      if (!p || p.destroyed) return;
      p.destroyed = true;
      panels.delete(name);
      const had = current === p;
      if (had) current = null;
      try { tabs.win.contentView.removeChildView(p.bar); tabs.win.contentView.removeChildView(p.view); } catch (_) {}
      for (const v of [p.bar, p.view]) { try { v.webContents.close(); } catch (_) {} }
      if (had) { tabs.layout(); const t = tabs.get(tabs.active); if (t && !t.view.webContents.isDestroyed()) t.view.webContents.focus(); }
    },
    // Show a panel (creating it once); returns a handle with the window-like bits the callers use.
    open(name, { url, preload, width = 440, title, external }) {
      let p = panels.get(name);
      if (p && !p.destroyed) { current = p; tabs.layout(); p.view.webContents.focus(); return p.handle; }
      const bar = new WebContentsView({ webPreferences: web(preloadDock) });
      const view = new WebContentsView({ webPreferences: web(preload) });
      p = { name, bar, view, width, destroyed: false };
      p.handle = { webContents: view.webContents, isDestroyed: () => p.destroyed || view.webContents.isDestroyed(), focus: () => { if (!p.destroyed) { current = p; tabs.layout(); view.webContents.focus(); } }, close: () => dock.close(name) };
      panels.set(name, p);
      tabs.win.contentView.addChildView(bar);
      tabs.win.contentView.addChildView(view);
      current = p;
      const wc = view.webContents;
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.on('before-input-event', (e, i) => {
        if (i.type !== 'keyDown') return;
        const w = (i.meta || i.control) && !i.alt && !i.shift && String(i.key).toLowerCase() === 'w';
        if (i.key !== 'Escape' && !w) return;
        e.preventDefault();
        if (w) { dock.close(name); return; }
        wc.executeJavaScript('window.__dockEsc ? !!window.__dockEsc() : false').then((handled) => { if (!handled) dock.close(name); }, () => dock.close(name));
      });
      bar.webContents.loadURL('jb://app/dock.html');
      bar.webContents.once('did-finish-load', () => { if (!p.destroyed) bar.webContents.send('jb:dock-title', title || name); });
      wc.once('did-finish-load', () => { if (!p.destroyed && current === p) wc.focus(); });
      wc.setWindowOpenHandler(({ url: u }) => { if (external) external(u); return { action: 'deny' }; });
      wc.loadURL(url);
      tabs.layout();
      return p.handle;
    }
  };
  ipcMain.on('jb:dock-close', (event) => {
    for (const p of panels.values()) if (!p.destroyed && event.sender === p.bar.webContents && !event.senderFrame.parent) { dock.close(p.name); return; }
  });
  tabs.dock = dock;
  return dock;
}

module.exports = { makeDock, BAR_H };
