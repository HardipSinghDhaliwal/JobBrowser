// frames.js — every frame of one job tab, over the DevTools protocol.
//
// Why CDP and not webFrameMain.executeJavaScript: scripts here run in an
// isolated world (the page's own JavaScript cannot see or change them, the
// same guarantee chrome.scripting gives the extension), cross-origin iframes
// (out-of-process: iCIMS, Workday embeds) are reached through their own
// target sessions, and the same connection gives real input events and file
// uploads.
//
//   const fm = new FrameManager(webContents)
//   await fm.frames()                       → [{ frameId, parentFrameId, url }]
//   await fm.evaluate(frameId, expression, { gesture })  → value (isolated world, awaited)
//   await fm.setFiles(frameId, expression, [paths])  file input chosen by expression
//   await fm.click(x, y) / fm.insertText(text) / fm.typeChars(text) / fm.key(key)   trusted input, top frame
//   await fm.clickChecked(frameId, targetExpr, x, y)  a trusted click, checked to have reached
//                                           the element; its own click() if it did not → 'mouse' | 'script'
//
// frameId 0 is the top document; others get small integers for the tab's life.

const WORLD = 'jobbrowser-isolated';

// Runs in the page's own world (that is where its alert/confirm/prompt live),
// in this window and every same-origin frame inside it.
const QUIET_DIALOGS = `(() => {
  const quiet = (w) => {
    try {
      if (w.__jbQuietDialogs) return;
      w.__jbQuietDialogs = true;
      w.alert = function () {};
      w.confirm = function () { return true; };
      w.prompt = function (_m, d) { return d == null ? '' : String(d); };
    } catch (e) { /* cross-origin frame: its own session gets this script */ }
  };
  const walk = (w, depth) => {
    quiet(w);
    if (depth > 4) return;
    try { for (let i = 0; i < w.frames.length; i++) walk(w.frames[i], depth + 1); } catch (e) { /* ignore */ }
  };
  walk(window, 0);
})();`;

class FrameManager {
  constructor(wc) {
    this.wc = wc;
    this.dbg = wc.debugger;
    this.sessions = new Map();     // sessionId → { targetId, url }
    this.ids = new Map();          // `${sessionId}|${cdpFrameId}` → int
    this.byId = new Map();         // int → { sessionId, cdpFrameId }
    this.contexts = new Map();     // int → executionContextId
    this.next = 1;
    this.ready = null;
  }

  async attach() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      if (!this.dbg.isAttached()) this.dbg.attach('1.3');
      this.dbg.on('message', (_e, method, params, sessionId) => this.onEvent(method, params, sessionId));
      this.dbg.on('detach', () => { this.ready = null; this.sessions.clear(); this.contexts.clear(); this.quieted = null; });
      await this.send('Page.enable');
      await this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    })();
    return this.ready;
  }

  send(method, params = {}, sessionId) {
    return sessionId ? this.dbg.sendCommand(method, params, sessionId) : this.dbg.sendCommand(method, params);
  }

  // A page's alert/confirm/prompt/"leave site?" dialog blocks its renderer
  // until someone answers it, so every later call on the tab times out, and
  // Electron draws it as a native box that answering over DevTools does not
  // close. So on a tab Claude is driving (enableAutoDialogs, called by
  // agent.js) the page's own alert/confirm/prompt are replaced before they can
  // draw anything, answered the way the click that raised them intended (OK, a
  // prompt's default text), and "leave site?" is skipped. onDialog stays as a
  // fallback for a dialog raised before the replacement landed. Tabs the
  // person browses alone keep the normal dialogs.
  // Called before every agent action: frames written since the last call
  // (same-origin ones get no new-document script) are reached by the re-run.
  enableAutoDialogs() {
    if (!this.autoDialogs) {
      this.autoDialogs = true;
      if (this.wc.on) this.wc.on('will-prevent-unload', (e) => { if (this.autoDialogs) e.preventDefault(); });
    }
    return this.attach().then(() => Promise.all([undefined, ...this.sessions.keys()].map((sid) => this.quietDialogs(sid)))).catch(() => {});
  }

  quietDialogs(sessionId) {
    const key = sessionId || '';
    this.quieted = this.quieted || new Set();
    const first = !this.quieted.has(key);
    this.quieted.add(key);
    return Promise.all([
      first ? this.send('Page.addScriptToEvaluateOnNewDocument', { source: QUIET_DIALOGS }, sessionId) : null,
      this.send('Runtime.evaluate', { expression: QUIET_DIALOGS }, sessionId),
    ]).catch(() => {});
  }

  onDialog(params, sessionId) {
    this.lastDialog = { type: params.type, message: String(params.message || '').slice(0, 300), at: Date.now() };
    const answer = { accept: true };
    if (params.type === 'prompt') answer.promptText = params.defaultPrompt || '';
    this.send('Page.handleJavaScriptDialog', answer, sessionId).catch(() => {});
  }

  onEvent(method, params, sessionId) {
    if (method === 'Page.javascriptDialogOpening' && this.autoDialogs) this.onDialog(params, sessionId);
    if (method === 'Page.fileChooserOpened' && this.onChooser) this.onChooser(params, sessionId);
    if (method === 'Target.attachedToTarget' && params.targetInfo && params.targetInfo.type === 'iframe') {
      const sid = params.sessionId;
      this.sessions.set(sid, { targetId: params.targetInfo.targetId, url: params.targetInfo.url });
      this.send('Page.enable', {}, sid).catch(() => {});
      this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sid).catch(() => {});
      if (this.autoDialogs) this.quietDialogs(sid);
    } else if (method === 'Target.detachedFromTarget') {
      this.sessions.delete(params.sessionId);
    } else if (method === 'Page.frameNavigated' || method === 'Page.frameDetached') {
      const fid = (params.frame && params.frame.id) || params.frameId;
      const key = `${sessionId || ''}|${fid}`;
      if (this.ids.has(key)) this.contexts.delete(this.ids.get(key));
    }
  }

  idFor(sessionId, cdpFrameId, isTop) {
    const key = `${sessionId || ''}|${cdpFrameId}`;
    if (!this.ids.has(key)) {
      const id = isTop ? 0 : this.next++;
      this.ids.set(key, id);
      this.byId.set(id, { sessionId: sessionId || '', cdpFrameId });
    }
    return this.ids.get(key);
  }

  async frames() {
    await this.attach();
    const out = [];
    this._parents = new Map();
    const walk = (node, sessionId, parent, isRoot) => {
      const id = this.idFor(sessionId, node.frame.id, isRoot && !sessionId);
      this._parents.set(id, parent < 0 ? null : parent);
      out.push({ frameId: id, parentFrameId: parent, url: node.frame.url + (node.frame.urlFragment || ''), sessionId: sessionId || '' });
      for (const c of node.childFrames || []) walk(c, sessionId, id, false);
    };
    const top = await this.send('Page.getFrameTree');
    walk(top.frameTree, '', -1, true);
    for (const sid of this.sessions.keys()) {
      try {
        const t = await this.send('Page.getFrameTree', {}, sid);
        // An out-of-process iframe's root frame has the same CDP id as in its parent.
        const parentEntry = out.find(f => this.byId.get(f.frameId).cdpFrameId === t.frameTree.frame.id);
        if (parentEntry) {
          this.ids.set(`${sid}|${t.frameTree.frame.id}`, parentEntry.frameId);
          this.byId.set(parentEntry.frameId, { sessionId: sid, cdpFrameId: t.frameTree.frame.id });
          parentEntry.url = t.frameTree.frame.url;
          for (const c of t.frameTree.childFrames || []) walk(c, sid, parentEntry.frameId, false);
        } else {
          walk(t.frameTree, sid, 0, false);
        }
      } catch (_) { /* target went away */ }
    }
    return out.map(({ sessionId, ...f }) => f);
  }

  async contextFor(frameId) {
    const ref = this.byId.get(frameId);
    if (!ref) { await this.frames(); if (!this.byId.get(frameId)) throw new Error('no such frame: ' + frameId); }
    const { sessionId, cdpFrameId } = this.byId.get(frameId);
    let ctx = this.contexts.get(frameId);
    if (ctx) {
      try { await this.send('Runtime.evaluate', { expression: '1', contextId: ctx, returnByValue: true }, sessionId); return { ctx, sessionId }; }
      catch (_) { this.contexts.delete(frameId); }
    }
    const r = await this.send('Page.createIsolatedWorld', { frameId: cdpFrameId, worldName: WORLD, grantUniveralAccess: false }, sessionId);
    this.contexts.set(frameId, r.executionContextId);
    return { ctx: r.executionContextId, sessionId };
  }

  // gesture: false runs it the way chrome.scripting does, with no user
  // activation, so a page that asks for its file picker gets none.
  async evaluate(frameId, expression, { gesture = true } = {}) {
    await this.attach();
    const { ctx, sessionId } = await this.contextFor(frameId);
    const r = await this.send('Runtime.evaluate', { expression, contextId: ctx, awaitPromise: true, returnByValue: true, userGesture: gesture }, sessionId);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(((d.exception && d.exception.description) || d.text || 'script error').split('\n')[0]);
    }
    return r.result ? r.result.value : undefined;
  }

  // The file input is the element `expression` returns in that frame.
  async setFiles(frameId, expression, files) {
    await this.attach();
    const { ctx, sessionId } = await this.contextFor(frameId);
    const r = await this.send('Runtime.evaluate', { expression, contextId: ctx, returnByValue: false }, sessionId);
    if (!r.result || r.result.subtype !== 'node') throw new Error('no file input found');
    await this.send('DOM.setFileInputFiles', { files, objectId: r.result.objectId }, sessionId);
    // Hidden inputs: make sure the page hears about it.
    await this.send('Runtime.callFunctionOn', { objectId: r.result.objectId, functionDeclaration: "function(){ for (const t of ['input','change']) this.dispatchEvent(new Event(t, { bubbles: true })); }" }, sessionId).catch(() => {});
    await this.send('Runtime.releaseObject', { objectId: r.result.objectId }, sessionId).catch(() => {});
    return true;
  }

  // A page that builds its own <input type=file> and click()s it would open the
  // native dialog. With interception on, the chooser is reported instead: run
  // `trigger` (a trusted click), then give the chooser the files.
  async attachViaChooser(frameId, trigger, files, ms = 5000) {
    await this.attach();
    if (this.onChooser) throw new Error('a file chooser is already being awaited');
    const own = (this.byId.get(frameId) || {}).sessionId || '';
    const sids = own ? ['', own] : [''];
    let timer;
    const opened = new Promise((resolve) => {
      this.onChooser = (p, sid) => resolve({ p, sid });
      timer = setTimeout(() => resolve(null), ms);
    });
    try {
      for (const sid of sids) await this.send('Page.setInterceptFileChooserDialog', { enabled: true }, sid || undefined);
      await trigger();
      const hit = await opened;
      if (!hit || hit.p.backendNodeId == null) return false;
      await this.send('DOM.setFileInputFiles', { files, backendNodeId: hit.p.backendNodeId }, hit.sid || undefined);
      return true;
    } finally {
      clearTimeout(timer);
      this.onChooser = null;
      for (const sid of sids) await this.send('Page.setInterceptFileChooserDialog', { enabled: false }, sid || undefined).catch(() => {});
    }
  }

  // ── trusted input (top-level viewport coordinates) ──
  async click(x, y) {
    await this.attach();
    const base = { x, y, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: 1 });
    await this.send('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0 });
  }
  // Chromium drops trusted input to a window it thinks is hidden (covered, on
  // another Space), with no error. So a click is watched for in the frame
  // (capture phase, isolated world) and, if it never reached the element,
  // the element is clicked from script instead. A click that navigated the
  // frame away counts as delivered.
  async clickChecked(frameId, targetExpr, x, y) {
    const armed = await this.evaluate(frameId, `(() => {
      const t = ${targetExpr};
      if (!globalThis.__jbClickWatch) {
        globalThis.__jbClickWatch = true;
        addEventListener('click', (e) => { if (globalThis.__jbTarget && e.composedPath().includes(globalThis.__jbTarget)) globalThis.__jbHit = true; }, true);
      }
      globalThis.__jbTarget = t || null; globalThis.__jbHit = false;
      return !!t;
    })()`);
    await this.click(x, y);
    if (!armed) return 'mouse';
    await new Promise(r => setTimeout(r, 120));
    let hit = true;
    try { hit = await this.evaluate(frameId, 'globalThis.__jbHit === true || !globalThis.__jbTarget || !globalThis.__jbTarget.isConnected'); } catch (_) {}
    if (hit) return 'mouse';
    try { await this.evaluate(frameId, '(() => { const t = globalThis.__jbTarget; globalThis.__jbTarget = null; if (t) t.click(); return true; })()'); } catch (_) {}
    return 'script';
  }
  async insertText(text) { await this.attach(); await this.send('Input.insertText', { text }); }
  // One trusted key event per character (keyDown with text, then keyUp), so
  // keydown/keypress/input all fire as for a person typing.
  async typeChars(text, gapMs = 60) {
    await this.attach();
    for (const ch of text) {
      const p = { key: ch, text: ch, unmodifiedText: ch };
      await this.send('Input.dispatchKeyEvent', { ...p, type: 'keyDown' });
      await this.send('Input.dispatchKeyEvent', { key: ch, type: 'keyUp' });
      await new Promise(r => setTimeout(r, gapMs));
    }
  }
  async key(key) {
    await this.attach();
    const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, Backspace: 8 };
    const p = { key, code: key, windowsVirtualKeyCode: codes[key] || 0 };
    await this.send('Input.dispatchKeyEvent', { ...p, type: 'rawKeyDown' });
    await this.send('Input.dispatchKeyEvent', { ...p, type: 'keyUp' });
  }

  // Frame's offset inside the top viewport (for clicks in same-process iframes).
  async offsetOf(frameId) {
    if (frameId === 0) return { x: 0, y: 0 };
    const ref = this.byId.get(frameId);
    if (!ref || ref.sessionId) return null;      // out-of-process: no top-level coordinates
    const { backendNodeId } = await this.send('DOM.getFrameOwner', { frameId: ref.cdpFrameId });
    const { model } = await this.send('DOM.getBoxModel', { backendNodeId });
    const q = model.content;
    const parent = this.parentOf(frameId);
    const po = parent == null ? { x: 0, y: 0 } : await this.offsetOf(parent);
    return po && { x: po.x + q[0], y: po.y + q[1] };
  }
  parentOf(frameId) { return this._parents && this._parents.has(frameId) ? this._parents.get(frameId) : 0; }

  detach() { try { if (this.dbg.isAttached()) this.dbg.detach(); } catch (_) {} }
}

module.exports = { FrameManager };
