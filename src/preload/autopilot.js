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
  openAssistant: () => call('openAssistant'),
  openSetup: () => call('openSetup'),
  stop: () => call('stop'),
  clearDone: () => call('clearDone'),
  stopNow: () => call('stopNow'),
  pause: () => call('pause'),
  resume: () => call('resume'),
  log: (id) => call('log', id),
  shot: (id) => call('shot', id),
  askPage: (id, question) => call('askPage', { id, question }),
  tryPage: (id, goal) => call('tryPage', { id, goal }),
  reportPreview: (id) => call('reportPreview', id),
  reportSave: () => call('reportSave'),
  reportEmail: () => call('reportEmail'),
  onState: (fn) => ipcRenderer.on('jb:autopilot-state', (_e, v) => fn(v))
});
