// preload/shell.js — preload for the toolbar page (src/ui/shell.html) only.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jbShell', {
  act: (action, payload) => ipcRenderer.invoke('jb:shell', { action: String(action), payload }),
  onState: (cb) => { ipcRenderer.on('jb:shell-state', (_e, s) => cb(s)); },
  onApply: (cb) => { ipcRenderer.on('jb:apply-state', (_e, s) => cb(s)); },
  onFocusUrl: (cb) => { ipcRenderer.on('jb:focus-url', () => cb()); }
});
