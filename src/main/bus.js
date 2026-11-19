// bus.js — chrome.runtime messaging between the extension's contexts.
//
// Contexts: the worker (background.js, in this process) and every extension
// page (side panel, Settings, tracker, the PDF reader). sendMessage from one
// reaches all the others, like Chrome; the first listener that answers
// (sendResponse, return true then sendResponse, or a returned promise) gives
// the reply. When nobody answers, the reply is undefined.
//
// A page context is reached over IPC: main sends 'jb:deliver' with a request
// id, the page answers 'jb:deliver-reply'. Events (storage.onChanged, tab
// events) go out as 'jb:event'.

const { ipcMain } = require('electron');

// Run chrome.runtime.onMessage listeners the way Chrome does.
function dispatch(listeners, msg, sender) {
  return new Promise((resolve) => {
    let waiting = 0, done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const sendResponse = (response) => finish({ handled: true, response });
    for (const l of [...listeners]) {
      let ret;
      try { ret = l(msg, sender, sendResponse); } catch (e) { console.error('[bus] listener threw:', e && e.message); continue; }
      if (ret === true) waiting++;
      else if (ret && typeof ret.then === 'function') {
        waiting++;
        ret.then((v) => { if (v !== undefined) sendResponse(v); else if (--waiting === 0) finish({ handled: false }); },
          () => { if (--waiting === 0) finish({ handled: false }); });
      }
    }
    if (!waiting) finish({ handled: false });
  });
}

class Bus {
  constructor() {
    this.contexts = new Map();   // id → { deliver(msg, sender), event(name, payload) }
    this.pending = new Map();    // request id → resolve
    this.seq = 0;
    ipcMain.on('jb:deliver-reply', (event, reply) => {
      const r = reply && this.pending.get(reply.id);
      if (!r || event.sender.id !== r.wcId) return;
      this.pending.delete(reply.id);
      r.resolve({ handled: !!reply.handled, response: reply.response });
    });
  }

  addWorker(id, listeners) {
    this.contexts.set(id, { deliver: (msg, sender) => dispatch(listeners, msg, sender), event: () => {} });
  }

  addPage(id, wc) {
    this.contexts.set(id, {
      wc,
      deliver: (msg, sender) => new Promise((resolve) => {
        if (wc.isDestroyed()) return resolve({ handled: false });
        const reqId = ++this.seq;
        this.pending.set(reqId, { resolve, wcId: wc.id });
        wc.send('jb:deliver', { id: reqId, msg, sender });
        wc.once('destroyed', () => { if (this.pending.has(reqId)) { this.pending.delete(reqId); resolve({ handled: false }); } });
      }),
      event: (name, payload) => { if (!wc.isDestroyed()) wc.send('jb:event', { name, payload }); }
    });
    wc.once('destroyed', () => this.contexts.delete(id));
  }

  // Deliver to every context but the sender; the first answer wins.
  sendMessage(fromId, msg, sender = {}) {
    const targets = [...this.contexts.entries()].filter(([id]) => id !== fromId).map(([, c]) => c);
    if (!targets.length) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let left = targets.length, done = false;
      for (const t of targets) {
        t.deliver(msg, sender).then((r) => {
          if (done) return;
          if (r.handled) { done = true; resolve(r.response); }
          else if (--left === 0) { done = true; resolve(undefined); }
        });
      }
    });
  }

  emit(name, payload, exceptId) {
    for (const [id, c] of this.contexts) if (id !== exceptId) c.event(name, payload);
  }

  pageIds() { return [...this.contexts.keys()]; }
}

module.exports = { Bus, dispatch };
