// preload/applications.js — preload for the Applications panel (src/ui/applications.html) only.

const { contextBridge, ipcRenderer } = require('electron');

const call = (req) => ipcRenderer.invoke('jb:applications', req);
contextBridge.exposeInMainWorld('jbApplications', {
  search: (query) => call({ action: 'search', query: String(query || '') }),
  openResume: (id) => call({ action: 'openResume', id }),
  openJob: (id) => call({ action: 'openJob', id }),
  getJd: (id) => call({ action: 'getJd', id }),
  copyJd: (id) => call({ action: 'copyJd', id }),
  copyPrompt: (id) => call({ action: 'copyPrompt', id })
});
