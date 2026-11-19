// preload/bridge.js — preload for extension pages only (side panel, Settings,
// tracker, the PDF reader). Job sites never get a preload.
//
// Exposes `jbBridge` to the page: a handful of IPC calls. chrome-bridge.js,
// served first in the page's <head>, builds the `chrome` object on top of it.
// The main process checks every call (ipc.js).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jbBridge', {
  call: (fn, args) => ipcRenderer.invoke('jb:call', { fn: String(fn), args: Array.isArray(args) ? args : [] }),
  send: (msg) => ipcRenderer.invoke('jb:send', msg),
  onDeliver: (cb) => { ipcRenderer.on('jb:deliver', (_e, d) => cb(d)); },
  reply: (id, handled, response) => ipcRenderer.send('jb:deliver-reply', { id, handled: !!handled, response }),
  onEvent: (cb) => { ipcRenderer.on('jb:event', (_e, d) => cb(d)); }
});
