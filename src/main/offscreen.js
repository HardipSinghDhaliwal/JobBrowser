// offscreen.js — chrome.offscreen for JobBrowser: the extension's PDF reader
// page (pdf-offscreen.html) in a hidden window, reached through the bus like
// any other extension page.

const { BrowserWindow } = require('electron');

function makeOffscreen({ extSession, preloadBridge, onExtPage }) {
  let win = null, url = null;
  return {
    async create(docUrl) {
      if (win && !win.isDestroyed()) return;
      url = docUrl;
      win = new BrowserWindow({ show: false, webPreferences: { session: extSession, preload: preloadBridge, sandbox: true, contextIsolation: true, nodeIntegration: false } });
      onExtPage('offscreen', win.webContents);
      win.on('closed', () => { win = null; url = null; });
      await win.loadURL(docUrl);
    },
    close() { if (win && !win.isDestroyed()) win.destroy(); win = null; url = null; },
    contexts(filter = {}) {
      if (!win || win.isDestroyed()) return [];
      if (filter.contextTypes && !filter.contextTypes.includes('OFFSCREEN_DOCUMENT')) return [];
      if (filter.documentUrls && !filter.documentUrls.includes(url)) return [];
      return [{ contextType: 'OFFSCREEN_DOCUMENT', documentUrl: url, contextId: 'offscreen' }];
    }
  };
}

module.exports = { makeOffscreen };
