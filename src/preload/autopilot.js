// preload/autopilot.js — preload for the Autopilot window (src/ui/autopilot.html) only.

const { contextBridge, ipcRenderer } = require('electron');

const call = (action, payload) => ipcRenderer.invoke('jb:autopilot', { action, payload });
contextBridge.exposeInMainWorld('jbAutopilot', {
  view: () => call('view'),
  saveSettings: (p) => call('saveSettings', p),
  findAndApply: () => call('findAndApply'),
  submitReady: () => call('submitReady'),
  submitOne: (id) => call('submitOne', id),
  skip: (id) => call('skip', id),
  markDone: (id) => call('markDone', id),
  open: (id) => call('open', id),
  stop: () => call('stop'),
  clearDone: () => call('clearDone'),
  onState: (fn) => ipcRenderer.on('jb:autopilot-state', (_e, v) => fn(v))
});
