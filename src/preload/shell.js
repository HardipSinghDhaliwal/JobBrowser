// preload/shell.js — preload for the toolbar page (src/ui/shell.html) only.

const { contextBridge, ipcRenderer } = require('electron');

const on = (ch) => (cb) => { ipcRenderer.on(ch, (_e, p) => cb(p)); };
contextBridge.exposeInMainWorld('jbShell', {
  act: (action, payload) => ipcRenderer.invoke('jb:shell', { action: String(action), payload }),
  onState: on('jb:shell-state'),
  onApply: on('jb:apply-state'),
  onAgent: on('jb:agent-state'),
  onFocusUrl: on('jb:focus-url'),
  onDownloads: on('jb:downloads'),
  onFindOpen: on('jb:find-open'),
  onFindNext: on('jb:find-next'),
  onFindResult: on('jb:find-result')
});
