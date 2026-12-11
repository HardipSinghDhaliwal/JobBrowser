// preload/assistant.js — preload for the Talk to Autopilot window (src/ui/assistant.html) only.

const { contextBridge, ipcRenderer } = require('electron');

const call = (action, payload) => ipcRenderer.invoke('jb:assistant', { action, payload });
contextBridge.exposeInMainWorld('jbAssistant', {
  voice: () => call('voice'),
  turn: (text) => call('turn', { text }),
  accept: (ids) => call('accept', { ids }),
  dismiss: (ids) => call('dismiss', { ids }),
  reset: () => call('reset'),
  transcribe: (audio, mime) => call('transcribe', { audio, mime }),
  openSetup: () => call('openSetup')
});
