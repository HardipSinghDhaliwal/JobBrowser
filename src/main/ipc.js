// ipc.js — the only doors between pages and the main process.
//
//   jb:call   an extension page calls one chrome.* function (api.js CALLS)
//   jb:send   an extension page's chrome.runtime.sendMessage
//   jb:shell  the toolbar (tabs, navigation, the Apply controls)
//
// Every message is checked: the sender must be a page we created for that
// purpose (extension pages for jb:call/jb:send, the toolbar for jb:shell),
// its top frame must be on the expected jb:// address, and the arguments
// must pass the method's own check. Job sites have no preload, so they
// cannot send any of these.

const { ipcMain } = require('electron');
const { CALLS } = require('./api');

function wireIpc({ api, bus, tabs, extPages, shellActions }) {
  const fromExt = (event) => {
    const id = extPages.get(event.sender.id);
    const url = event.senderFrame && event.senderFrame.url;
    if (!id || !url || !url.startsWith('jb://ext/') || event.senderFrame.parent) return null;
    return { id, url };
  };

  ipcMain.handle('jb:call', async (event, req) => {
    const who = fromExt(event);
    if (!who) throw new Error('not allowed');
    const fn = req && req.fn, args = Array.isArray(req && req.args) ? req.args : [];
    const check = Object.prototype.hasOwnProperty.call(CALLS, fn) ? CALLS[fn] : null;
    if (!check || !check(...args)) throw new Error('bad call: ' + String(fn).slice(0, 60));
    return api[fn](...args);
  });

  ipcMain.handle('jb:send', async (event, msg) => {
    const who = fromExt(event);
    if (!who) throw new Error('not allowed');
    if (msg === undefined || JSON.stringify(msg).length > 50 * 1024 * 1024) throw new Error('bad message');
    return bus.sendMessage(who.id, msg, { id: 'jobbrowser', url: who.url, origin: 'jb://ext' });
  });

  ipcMain.handle('jb:shell', async (event, req) => {
    if (event.sender !== tabs.shell.webContents || !String(event.senderFrame && event.senderFrame.url).startsWith('jb://app/shell.html')) throw new Error('not allowed');
    const action = req && req.action;
    const fn = Object.prototype.hasOwnProperty.call(shellActions, action) ? shellActions[action] : null;
    if (!fn) throw new Error('unknown action');
    return fn(req.payload);
  });
}

module.exports = { wireIpc };
