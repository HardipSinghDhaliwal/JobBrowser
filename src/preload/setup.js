// preload/setup.js — preload for the Set Up Claude window (src/ui/setup.html) only.

const { contextBridge, ipcRenderer } = require('electron');

const call = (action, payload) => ipcRenderer.invoke('jb:setup', { action, payload });
contextBridge.exposeInMainWorld('jbSetup', {
  status: () => call('status'),
  install: (confirm) => call('install', { confirm: confirm === true }),
  cancelInstall: () => call('cancelInstall'),
  login: () => call('login'),
  cancelLogin: () => call('cancelLogin'),
  openSignIn: () => call('openSignIn'),
  saveKey: (key) => call('saveKey', { key }),
  clearKey: () => call('clearKey'),
  registerAgent: () => call('registerAgent'),
  health: () => call('health'),
  openAssistant: () => call('openAssistant'),
  openDocs: () => call('openDocs'),
  onState: (fn) => ipcRenderer.on('jb:setup-state', (_e, v) => fn(v))
});
