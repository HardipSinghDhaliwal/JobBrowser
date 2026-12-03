// preload/accounts.js — preload for the Job Site Accounts window (src/ui/accounts.html) only.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jbAccounts', {
  view: () => ipcRenderer.invoke('jb:accounts', { action: 'view' }),
  save: (p) => ipcRenderer.invoke('jb:accounts', { action: 'save', payload: p }),
  forget: (host) => ipcRenderer.invoke('jb:accounts', { action: 'forget', payload: host })
});
