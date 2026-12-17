// preload/clear.js — preload for the Clear Browsing Data panel (src/ui/clear.html) only.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jbClear', {
  view: () => ipcRenderer.invoke('jb:clear', { action: 'view' }),
  run: (opts) => ipcRenderer.invoke('jb:clear', { action: 'run', payload: opts })
});
