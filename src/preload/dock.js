// preload/dock.js — preload for the docked panel's title bar (src/ui/dock.html) only.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jbDock', {
  close: () => ipcRenderer.send('jb:dock-close'),
  onTitle: (fn) => ipcRenderer.on('jb:dock-title', (_e, t) => fn(String(t)))
});
