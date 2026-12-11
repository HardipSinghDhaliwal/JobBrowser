// setup-windows.js — the Setup and Talk to Autopilot windows, and the only doors to setup.js and assistant.js.
//
// Each window has its own preload and its own IPC channel; a call is accepted only from
// that window's top frame on its own jb://app page.

const { BrowserWindow, ipcMain, shell } = require('electron');
const { polish } = require('./small-window');

function wireSetupWindows({ extSession, main, setup, assistant, preloads }) {
  const wins = {};
  const open = (name, page, preload, size) => {
    if (wins[name] && !wins[name].isDestroyed()) { wins[name].focus(); return; }
    const w = new BrowserWindow({ ...size, title: size.title, autoHideMenuBar: true,
      webPreferences: { session: extSession, preload, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    polish(w, main);
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\/(claude\.ai|claude\.com|console\.anthropic\.com|docs\.claude\.com)\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    w.loadURL('jb://app/' + page);
    wins[name] = w;
  };
  const allowed = (name, page, event) => wins[name] && !wins[name].isDestroyed() && event.sender === wins[name].webContents
    && String(event.senderFrame && event.senderFrame.url).startsWith('jb://app/' + page) && !event.senderFrame.parent;

  const SETUP = {
    status: () => setup.status(),
    install: (p) => setup.startInstall(p && p.confirm === true),
    cancelInstall: () => setup.cancelInstall(),
    login: () => setup.startLogin(),
    cancelLogin: () => setup.cancelLogin(),
    openSignIn: () => setup.openSignInPage(),
    saveKey: (p) => setup.saveKey(p && p.key),
    clearKey: () => setup.clearKey(),
    registerAgent: () => setup.registerAgent(),
    health: () => setup.health(),
    openAssistant: () => { openAssistant(); return setup.view(); },
    openDocs: () => { shell.openExternal(setup.view().docs); return setup.view(); }
  };
  const ASSISTANT = {
    voice: () => assistant.voice(),
    turn: (p) => assistant.turn(p && p.text),
    accept: (p) => assistant.accept(p && p.ids),
    dismiss: (p) => assistant.dismiss(p && p.ids),
    reset: () => assistant.reset(),
    transcribe: (p) => assistant.transcribe(p && p.audio, p && p.mime),
    openSetup: () => { openSetup(); return { ok: true }; }
  };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  ipcMain.handle('jb:setup', (event, req) => {
    if (!allowed('setup', 'setup.html', event)) throw new Error('not allowed');
    if (!req || !has(SETUP, req.action)) throw new Error('unknown action');
    return SETUP[req.action](req.payload);
  });
  ipcMain.handle('jb:assistant', (event, req) => {
    if (!allowed('assistant', 'assistant.html', event)) throw new Error('not allowed');
    if (!req || !has(ASSISTANT, req.action)) throw new Error('unknown action');
    return ASSISTANT[req.action](req.payload);
  });

  const openSetup = () => open('setup', 'setup.html', preloads.setup, { width: 560, height: 700, title: 'Set Up Claude' });
  const openAssistant = () => open('assistant', 'assistant.html', preloads.assistant, { width: 460, height: 640, title: 'Talk to Autopilot' });
  const sendSetup = (state) => { if (wins.setup && !wins.setup.isDestroyed()) wins.setup.webContents.send('jb:setup-state', state); };
  return { openSetup, openAssistant, sendSetup };
}

module.exports = { wireSetupWindows };
