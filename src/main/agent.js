// agent.js — lets Claude Code drive JobBrowser's job tabs, as an MCP server.
//
// Off until the person turns it on (Claude menu, or launch with --agent).
// Then it listens on 127.0.0.1 only, speaks MCP's Streamable HTTP transport
// (JSON-RPC in a POST to /mcp, a plain JSON answer back), and answers only a
// request that carries the access key (Authorization: Bearer …), names this
// machine as its Host and comes from no web page (no Origin header). The key
// is kept in browser.bin, encrypted like the rest; Claude → Copy Claude Code
// Setup Command puts the one `claude mcp add` line that registers it on the
// clipboard.
//
// What it can reach: job tabs only, and the pop-up windows they open (Indeed
// Apply, sign-in), listed as tabs with ids from 1000 (never Settings, the
// tracker or the side panel), the same isolated-world scripts and trusted input the Apply runner
// uses (frames.js), the Apply runner itself, and the profile minus anything
// secret. It refuses to type into password fields, and only uploads
// documents from the person's home folder. One tool call runs at a time; the
// toolbar shows that Claude is in control, with a button to turn it off.
//
// The tools read the page as text: snapshot lists every button, link and
// field of every frame with a ref (e12, or f3e12 inside frame 3), and the
// acting tools take that ref.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { call, elementExpr } = require('./agent-page');
const { FrameManager } = require('./frames');

const PORT = 47615;
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 1024 * 1024;
const UPLOAD_TYPES = /\.(pdf|docx?|txt|rtf|odt|png|jpe?g)$/i;
const SECRET = /key|token|secret|ssn|social|password|passwd|pdf|base64|latex|^jobs$|^resume$/i;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const INSTRUCTIONS = 'JobBrowser is the person\'s own browser for job applications. Read pages as text: snapshot lists every '
  + 'button, link and field with a ref (e12, or f3e12 inside an embedded frame); act with click/type/select_option/set_checked/'
  + 'upload_file using that ref, then snapshot again. Refs change after a page changes. JobBrowser will not type passwords: '
  + 'the person signs in. Before pressing a final Submit/Apply button, confirm with the person in chat. autofill runs the '
  + 'built-in application filler, which fills page by page and stops before submitting.';

const tabArg = { tab: { type: 'integer', description: 'Tab id from list_tabs (default: the active job tab)' } };
const refArg = { ref: { type: 'string', description: 'Element ref from snapshot, e.g. e12 or f3e12' } };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const TOOLS = [
  { name: 'list_tabs', description: 'List the open job tabs (id, title, URL; * marks the active one).', inputSchema: obj({}) },
  { name: 'open_tab', description: 'Open a URL (or search words) in a new job tab and wait for it to load.', inputSchema: obj({ url: { type: 'string' } }, ['url']) },
  { name: 'switch_tab', description: 'Make a job tab the active one.', inputSchema: obj(tabArg, ['tab']) },
  { name: 'close_tab', description: 'Close a job tab.', inputSchema: obj(tabArg, ['tab']) },
  { name: 'navigate', description: 'Go to a URL (or search words) in a tab, or "back", "forward", "reload". Waits for the page to load.', inputSchema: obj({ url: { type: 'string' }, ...tabArg }, ['url']) },
  { name: 'snapshot', description: 'The page as text: every button, link and field in every frame, each with a ref, their values and states, plus the start of the page text.',
    inputSchema: obj({ ...tabArg, text_limit: { type: 'integer', description: 'Characters of page text to include (default 3000, 0 for none)' }, find: { type: 'string', description: 'Only list elements whose label contains this' } }) },
  { name: 'page_text', description: 'The page\'s visible text, in pages (for long job descriptions).', inputSchema: obj({ ...tabArg, offset: { type: 'integer' }, limit: { type: 'integer' } }) },
  { name: 'click', description: 'Click an element with a real mouse click (or a script click when something covers it).', inputSchema: obj({ ...refArg, ...tabArg }, ['ref']) },
  { name: 'type', description: 'Type text into a field. Replaces what is there unless append is true; enter presses Enter after.',
    inputSchema: obj({ ...refArg, text: { type: 'string' }, append: { type: 'boolean' }, enter: { type: 'boolean' }, ...tabArg }, ['ref', 'text']) },
  { name: 'select_option', description: 'Choose an option in a <select> dropdown by its text or value. Custom dropdowns: click them, snapshot, click the option.',
    inputSchema: obj({ ...refArg, option: { type: 'string' }, ...tabArg }, ['ref', 'option']) },
  { name: 'set_checked', description: 'Tick or untick a checkbox, radio button or switch.', inputSchema: obj({ ...refArg, checked: { type: 'boolean' }, ...tabArg }, ['ref', 'checked']) },
  { name: 'press_key', description: 'Press a key in the focused element: Enter, Tab, Escape, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Space.',
    inputSchema: obj({ key: { type: 'string' }, ...tabArg }, ['key']) },
  { name: 'scroll', description: 'Scroll the page up or down by screens, or bring an element into view.',
    inputSchema: obj({ direction: { type: 'string', enum: ['up', 'down'] }, screens: { type: 'number' }, ...refArg, ...tabArg }) },
  { name: 'upload_file', description: 'Attach a file to a file upload field: resume: true for the resume saved in JobBrowser Settings, or path for a document in the home folder.',
    inputSchema: obj({ ...refArg, resume: { type: 'boolean' }, path: { type: 'string' }, ...tabArg }, ['ref']) },
  { name: 'wait_for', description: 'Wait until text appears on the page (up to 30 s), or just wait some seconds.', inputSchema: obj({ text: { type: 'string' }, seconds: { type: 'number' }, ...tabArg }) },
  { name: 'screenshot', description: 'A picture of the tab, only for layout questions text cannot answer.', inputSchema: obj(tabArg) },
  { name: 'read_profile', description: 'The person\'s saved application profile (name, contact, work authorization, answers…), secrets left out.', inputSchema: obj({}) },
  { name: 'autofill', description: 'JobBrowser\'s own Apply filler on a tab: start (fills page by page, never submits), status, continue, pause, resume, stop, undo.',
    inputSchema: obj({ action: { type: 'string', enum: ['start', 'status', 'continue', 'pause', 'resume', 'stop', 'undo'] }, ...tabArg }, ['action']) },
  { name: 'autopilot', description: 'Autopilot (the one-click job applier): status; find_and_apply (find new jobs on the switched-on sites and fill them, submitting the ready ones when auto-submit is on); submit_ready; stop; settings (show); set (save settings from `settings`).',
    inputSchema: obj({ action: { type: 'string', enum: ['status', 'find_and_apply', 'submit_ready', 'stop', 'settings', 'set'] }, settings: { type: 'object' } }, ['action']) }
];

const KEYS = { Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39],
  Home: [36], End: [35], PageUp: [33], PageDown: [34], Space: [32, ' '] };

function parseRef(ref) {
  const m = /^(?:f(\d+))?e(\d+)$/.exec(String(ref || '').trim());
  if (!m) throw new Error(`bad ref "${ref}": use one from snapshot, like e12 or f3e12`);
  return { frame: m[1] ? Number(m[1]) : 0, n: Number(m[2]) };
}
const refOf = (frame, n) => (frame ? `f${frame}e${n}` : `e${n}`);

function line(frame, it) {
  let s = `[${refOf(frame, it.n)}] ${it.kind}${it.type ? '(' + it.type + ')' : ''} "${it.label}"`;
  if (it.group) s += ` in "${it.group}"`;
  if (it.value !== undefined) s += ` value="${it.value}"`;
  if (it.checked !== undefined) s += it.checked ? ' checked' : ' unchecked';
  if (it.selected) s += ' selected';
  if (it.expanded !== undefined) s += it.expanded ? ' expanded' : ' collapsed';
  if (it.required) s += ' required';
  if (it.disabled) s += ' disabled';
  if (it.invalid) s += ' invalid';
  if (it.options) s += ` options: ${it.options.join(' | ')}${it.more ? ` (+${it.more} more)` : ''}`;
  if (it.href) s += ` → ${it.href}`;
  return s;
}

// Where frame `id` sits in the tab's top viewport (scroll: bring it into view
// first). The owner's box comes from the parent's session, in the viewport of
// that session's root frame, so only out-of-process roots add an offset of
// their own.
async function frameOffset(fm, id, scroll) {
  if (id === 0) return { x: 0, y: 0 };
  const ref = fm.byId.get(id);
  const parent = fm.parentOf(id);
  const pref = fm.byId.get(parent);
  if (!ref || !pref) return null;
  const sid = pref.sessionId || undefined;
  const { backendNodeId } = await fm.send('DOM.getFrameOwner', { frameId: ref.cdpFrameId }, sid);
  if (scroll) await fm.send('DOM.scrollIntoViewIfNeeded', { backendNodeId }, sid).catch(() => {});
  let root = parent;
  while (root !== 0) { const up = fm.byId.get(fm.parentOf(root)); if (!up || up.sessionId !== pref.sessionId) break; root = fm.parentOf(root); }
  const po = sid ? await frameOffset(fm, root, scroll) : { x: 0, y: 0 };
  const { model } = await fm.send('DOM.getBoxModel', { backendNodeId }, sid);
  return po && { x: po.x + model.content[0], y: po.y + model.content[1] };
}

function makeAgent({ tabs, runner, worker, store, data, userData, report, port: wantPort = PORT }) {
  let server = null, port = null, error = '', last = '', queue = Promise.resolve();
  let autopilot = null;   // set by main.js once Autopilot exists

  // Pop-up windows a job tab opened, shaped like tabs: { id, kind, view, frames, win, popup }.
  const popups = new Map();
  let nextPopup = 1000;
  tabs.onPopup = (win, opener) => {
    const id = nextPopup++;
    const wc = win.webContents;
    popups.set(id, { id, kind: 'job', popup: true, opener: opener.id, win, frames: new FrameManager(wc),
      view: { webContents: wc, getBounds: () => { const [width, height] = win.getContentSize(); return { x: 0, y: 0, width, height }; } } });
    win.once('closed', () => popups.delete(id));
  };
  const popupInfo = (p) => ({ id: p.id, title: p.win.isDestroyed() ? '' : p.view.webContents.getTitle(), url: p.win.isDestroyed() ? '' : p.view.webContents.getURL(),
    status: !p.win.isDestroyed() && p.view.webContents.isLoading() ? 'loading' : 'complete', active: !p.win.isDestroyed() && p.win.isFocused() });

  const key = () => {
    let k = data.local.get('agentKey').agentKey;
    if (!k) { k = crypto.randomBytes(24).toString('hex'); data.local.set({ agentKey: k }); }
    return k;
  };
  const state = () => ({ on: !!server, port, error, last });
  const push = () => report(state());

  // ── tabs ────────────────────────────────────────────────────────────────
  function jobTab(id) {
    const t = id == null ? tabs.activeJob() : popups.get(Number(id)) || tabs.get(Number(id));
    if (!t) throw new Error(id == null ? 'No job tab is open: use open_tab.' : `No tab ${id}: use list_tabs.`);
    if (t.kind !== 'job') throw new Error(`Tab ${id} is a JobBrowser page, not a job site.`);
    return t;
  }
  // Inactive tabs have no size, so clicks and hit tests only work on the active one.
  async function front(t) {
    if (t.popup) { if (!t.win.isFocused()) { t.win.focus(); await sleep(150); } return t; }
    if (tabs.active !== t.id) { tabs.activate(t.id); await sleep(150); }
    return t;
  }
  async function loaded(wc, ms = 20000) {
    const t0 = Date.now();
    await sleep(250);
    while (wc.isLoading() && Date.now() - t0 < ms) await sleep(150);
    await sleep(300);
  }
  const head = (t) => { const i = t.popup ? popupInfo(t) : tabs.info(t); return `Tab ${i.id} · ${i.title || '(no title)'} · ${i.url}${i.status === 'loading' ? ' (still loading)' : ''}`; };
  const resolveUrl = (input) => {
    const u = tabs.browser ? tabs.browser.resolve(String(input)) : String(input);
    if (!/^https?:\/\//i.test(u)) throw new Error('Only http(s) addresses open in job tabs.');
    return u;
  };

  // ── acting on an element ────────────────────────────────────────────────
  async function clickRef(t, ref) {
    const { frame, n } = parseRef(ref);
    const fm = t.frames;
    if (!fm._parents) await fm.frames();
    // Scroll the frame, then the element, into view, and give the compositor
    // a moment: input to an out-of-process frame is routed by where it was
    // last drawn.
    if (frame) await frameOffset(fm, frame, true).catch(() => null);
    const p = await fm.evaluate(frame, call('point', n));
    const what = `${p.d.kind} "${p.d.label}"`;
    let how = 'script click';
    if (!p.hidden && !p.covered) {
      await sleep(120);
      const off = await frameOffset(fm, frame).catch(() => null);
      const b = t.view.getBounds();
      const x = off && off.x + p.x, y = off && off.y + p.y;
      if (off && x >= 0 && y >= 0 && x < b.width && y < b.height) how = (await fm.clickChecked(frame, call('el', n), x, y)) === 'mouse' ? 'mouse click' : 'script click; the mouse click did not reach it';
    }
    if (how === 'script click') await fm.evaluate(frame, call('click', n));
    return `Clicked ${what} (${how}${p.covered ? `; it was covered by ${p.covered}` : ''}).`;
  }

  async function pressKey(fm, name) {
    const k = KEYS[name] || (name.length === 1 ? [name.toUpperCase().charCodeAt(0), name] : null);
    if (!k) throw new Error(`Unknown key "${name}".`);
    const [vk, text] = k;
    const code = name === 'Space' ? 'Space' : name.length === 1 ? 'Key' + name.toUpperCase() : name;
    const keyName = name === 'Space' ? ' ' : name;
    await fm.attach();
    await fm.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await fm.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk });
  }

  async function resumePdf() {
    const r = await worker.request({ type: 'BASE_RESUME_PDF' }).catch(() => null);
    if (!r || !r.pdfBase64) throw new Error('No resume PDF saved in JobBrowser (Settings → Resume).');
    const name = String(store.local.get('fullName').fullName || 'Resume').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_') + '_Resume.pdf';
    const dir = path.join(userData, 'uploads');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, name);
    fs.writeFileSync(file, Buffer.from(r.pdfBase64, 'base64'), { mode: 0o600 });
    return file;
  }
  function homeDocument(p) {
    const home = os.homedir();
    const file = path.resolve(home, String(p).replace(/^~(?=$|\/)/, home));
    if (!file.startsWith(home + path.sep)) throw new Error('Only files in your home folder can be uploaded.');
    if (file.slice(home.length).split(path.sep).some(seg => seg.startsWith('.'))) throw new Error('Files in hidden folders are not uploaded.');
    if (!UPLOAD_TYPES.test(file)) throw new Error('Only documents and images upload (pdf, doc, docx, txt, rtf, odt, png, jpg).');
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile()) throw new Error('No such file: ' + file);
    if (st.size > 25 * 1024 * 1024) throw new Error('That file is over 25 MB.');
    return fs.realpathSync(file);
  }

  // ── tools ───────────────────────────────────────────────────────────────
  const tools = {
    list_tabs() {
      const list = tabs.list().filter(t => t.kind === 'job');
      const pops = [...popups.values()].filter(p => !p.win.isDestroyed()).map(p => ({ ...popupInfo(p), active: false, opener: p.opener }));
      if (!list.length && !pops.length) return 'No job tabs open.';
      return [...list, ...pops].map(t => `${t.active ? '*' : ' '} [${t.id}] ${t.opener ? `pop-up window from tab ${t.opener}: ` : ''}${t.title || '(no title)'} — ${t.url}${t.status === 'loading' ? ' (loading)' : ''}`).join('\n');
    },
    async open_tab({ url }) {
      const info = tabs.create(resolveUrl(url));
      const t = tabs.get(info.id);
      await loaded(t.view.webContents);
      return head(t);
    },
    async switch_tab({ tab }) { const t = await front(jobTab(tab)); return head(t); },
    close_tab({ tab }) { const t = jobTab(tab); if (t.popup) t.win.close(); else tabs.close(t.id); return `Closed ${t.popup ? 'pop-up' : 'tab'} ${t.id}.`; },
    async navigate({ url, tab }) {
      const t = await front(jobTab(tab));
      const wc = t.view.webContents, h = wc.navigationHistory;
      if (url === 'back') { if (!h.canGoBack()) throw new Error('Nothing to go back to.'); h.goBack(); }
      else if (url === 'forward') { if (!h.canGoForward()) throw new Error('Nothing to go forward to.'); h.goForward(); }
      else if (url === 'reload') wc.reload();
      else if (t.popup) wc.loadURL(resolveUrl(url)).catch(() => {});
      else tabs.navigate(t.id, resolveUrl(url));
      await loaded(wc);
      return head(t);
    },
    async snapshot({ tab, text_limit: textLimit = 3000, find }) {
      const t = await front(jobTab(tab));
      const fm = t.frames;
      const frames = await fm.frames();
      const out = [head(t)];
      let pageText = null, budget = 500;
      for (const f of frames) {
        let s;
        try { s = await fm.evaluate(f.frameId, call('snapshot', { limit: budget, text: f.frameId === 0 ? Math.max(0, textLimit) : 0 })); } catch (_) { continue; }
        if (f.frameId === 0) { pageText = s; out.push(`Scrolled ${s.scroll.y} of ${s.scroll.height} px (screen ${s.scroll.viewport} px)`); }
        let items = s.items;
        if (find) items = items.filter(it => it.label.toLowerCase().includes(String(find).toLowerCase()));
        if (f.frameId !== 0 && !items.length) continue;
        budget = Math.max(50, budget - s.items.length);
        out.push(f.frameId === 0 ? `Elements (${items.length}${s.total > s.items.length ? ` of ${s.total}` : ''}):` : `── frame f${f.frameId} · ${f.url.slice(0, 120)} ──`);
        out.push(...items.map(it => line(f.frameId, it)));
      }
      if (pageText && pageText.text) out.push(`Page text (${pageText.text.length} of ${pageText.textLength} characters${pageText.textLength > pageText.text.length ? '; page_text for more' : ''}):`, pageText.text);
      return out.join('\n');
    },
    async page_text({ tab, offset = 0, limit = 8000 }) {
      const t = jobTab(tab);
      const r = await t.frames.evaluate(0, call('text', Math.max(0, offset), Math.min(Math.max(1, limit), 30000)));
      return `Characters ${offset}–${offset + r.text.length} of ${r.length}:\n${r.text}`;
    },
    async click({ ref, tab }) {
      const t = await front(jobTab(tab));
      const before = t.view.webContents.getURL(), had = new Set(popups.keys());
      const msg = await clickRef(t, ref);
      await loaded(t.view.webContents, 15000);
      const opened = [...popups.values()].filter(p => !had.has(p.id));
      for (const p of opened) await loaded(p.view.webContents, 15000);
      const after = t.view.webContents.isDestroyed() ? '' : t.view.webContents.getURL();
      return msg + (after !== before && after ? `\nThe page changed: ${head(t)}` : '')
        + opened.map(p => `\nIt opened a pop-up window: ${head(p)} (use tab ${p.id})`).join('');
    },
    async type({ ref, text, append, enter, tab }) {
      const t = await front(jobTab(tab));
      const { frame, n } = parseRef(ref);
      const fm = t.frames;
      const f = await fm.evaluate(frame, call('focus', n, !append));
      if (f.password) throw new Error('That is a password field. JobBrowser never types passwords: ask the person to type it.');
      if (!f.editable) throw new Error(`That is a ${f.kind}, not a text field.`);
      if (text) await fm.insertText(String(text));
      let v = await fm.evaluate(frame, call('value', n));
      if (!String(v).includes(String(text)) || (!text && !append && v)) {      // a page that ignores typed input, or clearing a field
        await fm.evaluate(frame, call('setValue', n, append ? String(v) + text : String(text)));
        v = await fm.evaluate(frame, call('value', n));
      }
      if (enter) { await pressKey(fm, 'Enter'); await loaded(t.view.webContents, 15000); }
      return `Typed into ${ref}; it now reads "${String(v).slice(0, 200)}".`;
    },
    async select_option({ ref, option, tab }) {
      const t = await front(jobTab(tab));
      const { frame, n } = parseRef(ref);
      const r = await t.frames.evaluate(frame, call('selectOption', n, option));
      if (r.notSelect) throw new Error('That is not a <select>. For a custom dropdown, click it, snapshot, then click the option.');
      if (r.missing) throw new Error(`No option matches "${option}". Options: ${r.options.join(' | ')}`);
      return `Selected "${r.selected}" in ${ref}.`;
    },
    async set_checked({ ref, checked, tab }) {
      const t = await front(jobTab(tab));
      const { frame, n } = parseRef(ref);
      const d = await t.frames.evaluate(frame, call('describe', n));
      if (d.checked === undefined) throw new Error(`${ref} is a ${d.kind}, not a checkbox or radio button.`);
      if (d.checked === !!checked) return `${ref} was already ${checked ? 'checked' : 'unchecked'}.`;
      await clickRef(t, ref);
      await sleep(200);
      const now = await t.frames.evaluate(frame, call('describe', n));
      return now.checked === !!checked ? `${ref} is now ${checked ? 'checked' : 'unchecked'}.` : `Clicked ${ref}, but it is still ${now.checked ? 'checked' : 'unchecked'}.`;
    },
    async press_key({ key: name, tab }) {
      const t = await front(jobTab(tab));
      await pressKey(t.frames, String(name));
      await loaded(t.view.webContents, 10000);
      return `Pressed ${name}.`;
    },
    async scroll({ direction = 'down', screens = 1, ref, tab }) {
      const t = await front(jobTab(tab));
      const { frame, n } = ref ? parseRef(ref) : { frame: 0, n: 0 };
      const s = await t.frames.evaluate(frame, call('scroll', n, (direction === 'up' ? -1 : 1) * Math.min(Math.max(Number(screens) || 1, 0.1), 20)));
      return `Scrolled to ${s.y} of ${s.height} px.`;
    },
    async upload_file({ ref, resume, path: p, tab }) {
      const t = await front(jobTab(tab));
      const { frame, n } = parseRef(ref);
      if (!resume && !p) throw new Error('Give resume: true or a path.');
      const file = resume ? await resumePdf() : homeDocument(p);
      await t.frames.setFiles(frame, elementExpr(n), [file]);
      return `Attached ${path.basename(file)} to ${ref}.`;
    },
    async wait_for({ text, seconds, tab }) {
      const t = jobTab(tab);
      const limit = Math.min(Math.max(Number(seconds) || (text ? 15 : 2), 0.2), 30) * 1000;
      if (!text) { await sleep(limit); return `Waited ${limit / 1000} s.`; }
      const t0 = Date.now();
      while (Date.now() - t0 < limit) {
        if (await t.frames.evaluate(0, call('has', text)).catch(() => false)) return `"${text}" is on the page.`;
        await sleep(400);
      }
      throw new Error(`"${text}" did not appear within ${limit / 1000} s.`);
    },
    async screenshot({ tab }) {
      const t = await front(jobTab(tab));
      let img = await t.view.webContents.capturePage().catch(() => null);
      if (!img || img.isEmpty()) throw new Error('JobBrowser could not take a picture (its window may be hidden or minimized); use snapshot.');
      if (img.getSize().width > 1280) img = img.resize({ width: 1280 });
      return [{ type: 'image', data: img.toJPEG(70).toString('base64'), mimeType: 'image/jpeg' }];
    },
    read_profile() {
      const all = store.local.get(null) || {};
      const out = {};
      for (const [k, v] of Object.entries(all)) {
        if (SECRET.test(k) || v == null || v === '') continue;
        if (typeof v === 'string') out[k] = v.slice(0, 2000);
        else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      }
      return Object.keys(out).length ? JSON.stringify(out, null, 1) : 'No profile saved yet (Settings in JobBrowser).';
    },
    async autopilot({ action, settings }) {
      if (!autopilot) throw new Error('Autopilot is not available.');
      if (action === 'find_and_apply') autopilot.findAndApply().catch(() => {});
      else if (action === 'submit_ready') autopilot.submitReady().catch(() => {});
      else if (action === 'stop') autopilot.stop();
      else if (action === 'set') autopilot.saveSettings(settings && typeof settings === 'object' ? settings : {});
      await sleep(action === 'status' || action === 'settings' ? 0 : 1500);
      const v = autopilot.view();
      if (action === 'settings') return JSON.stringify(v.settings, null, 1);
      const count = (st) => v.jobs.filter(j => j.status === st).length;
      return [`Autopilot: ${v.status}${v.message ? ' · ' + v.message : ''}${v.progress ? ' · ' + v.progress : ''}`,
        `Applied in total: ${v.applied}. Jobs: ready ${count('ready')}, needs you ${count('needs-you')}, filling ${count('filling')}, queued ${count('queued')}, submitted ${count('submitted')}, skipped ${count('skipped')}.`,
        ...v.jobs.filter(j => !['skipped'].includes(j.status)).slice(-40).map(j => `- [${j.status}] ${j.title} · ${j.company} · ${j.ats}${j.tab ? ' · tab ' + j.tab : ''}${j.note ? ' · ' + j.note : ''}${j.todo && j.todo.length ? ' · answer: ' + j.todo.join('; ') : ''}`)].join('\n');
    },
    async autofill({ action, tab }) {
      const fmt = (s) => [`Autofill: ${s.status}${s.message ? ' · ' + s.message : ''}`, ...(s.steps || []).slice(-25).map(x => (x.level ? `[${x.level}] ` : '') + x.text)].join('\n');
      if (action === 'start') { await front(jobTab(tab)); runner.start(jobTab(tab)); await sleep(1500); }
      else if (action === 'continue') runner.continueAfterReview();
      else if (action === 'pause') runner.pause();
      else if (action === 'resume') runner.resume();
      else if (action === 'stop') runner.stop();
      else if (action === 'undo') await runner.undoPage();
      return fmt(runner.state());
    }
  };

  async function runTool(name, args) {
    const fn = Object.prototype.hasOwnProperty.call(tools, name) ? tools[name] : null;
    if (!fn) return { content: [{ type: 'text', text: 'Unknown tool: ' + name }], isError: true };
    last = name.replace(/_/g, ' ');
    push();
    try {
      const r = await Promise.race([fn(args && typeof args === 'object' ? args : {}), sleep(90000).then(() => { throw new Error('timed out after 90 s'); })]);
      return { content: Array.isArray(r) ? r : [{ type: 'text', text: String(r) }] };
    } catch (e) {
      return { content: [{ type: 'text', text: String((e && e.message) || e).replace(/^Error: /, '') }], isError: true };
    }
  }

  // ── MCP (JSON-RPC) ──────────────────────────────────────────────────────
  async function rpc(msg) {
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: msg && msg.id !== undefined ? msg.id : null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid Request');
    if (msg.id === undefined) return null;    // a notification: nothing to answer
    const p = msg.params || {};
    switch (msg.method) {
      case 'initialize':
        return reply({ protocolVersion: VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : VERSIONS[0],
          capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'jobbrowser', version: require('../../package.json').version }, instructions: INSTRUCTIONS });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: TOOLS });
      case 'tools/call': {
        const run = queue.then(() => runTool(String(p.name), p.arguments));
        queue = run.catch(() => {});
        return reply(await run);
      }
      default: return fail(-32601, 'Method not found: ' + msg.method.slice(0, 60));
    }
  }

  function authorized(req) {
    const m = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''));
    const a = Buffer.from(m ? m[1] : ''), b = Buffer.from(key());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function handle(req, res) {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const host = String(req.headers.host || '');
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(403, { error: 'wrong host' });
    if (req.headers.origin) return send(403, { error: 'web pages may not call JobBrowser' });
    if (req.url.split('?')[0] !== '/mcp') return send(404, { error: 'not found' });
    if (!authorized(req)) return send(401, { error: 'missing or wrong access key' }, { 'www-authenticate': 'Bearer' });
    if (req.method !== 'POST') return send(405, undefined, { allow: 'POST' });
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { send(413, { error: 'too large' }); req.destroy(); } else chunks.push(c); });
    req.on('end', async () => {
      if (size > MAX_BODY) return;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      const out = Array.isArray(msg) ? (await Promise.all(msg.map(rpc))).filter(Boolean) : await rpc(msg);
      if (out == null || (Array.isArray(out) && !out.length)) return send(202);
      send(200, out);
    });
  }

  // ── on / off ────────────────────────────────────────────────────────────
  function start() {
    if (server) return Promise.resolve(state());
    error = '';
    return new Promise((resolve) => {
      const s = http.createServer(handle);
      s.on('error', (e) => {
        error = e.code === 'EADDRINUSE' ? `Port ${wantPort} is in use by another program.` : e.message;
        server = null; port = null; push(); resolve(state());
      });
      s.listen(wantPort, '127.0.0.1', () => { server = s; port = s.address().port; push(); resolve(state()); });
    });
  }
  function stop() {
    if (!server) return;
    server.close();
    if (server.closeAllConnections) server.closeAllConnections();
    server = null; port = null; last = '';
    push();
  }

  return {
    state, push, key,
    setAutopilot(a) { autopilot = a; },
    // In-process use of the same tools (Autopilot): resolves to the tool's text, throws its error.
    async call(name, args) {
      const r = await runTool(name, args);
      const text = (r.content || []).map(c => c.text || '').join('\n');
      if (r.isError) throw new Error(text);
      return text;
    },
    wanted: () => data.local.get('agentOn').agentOn === true,
    enable() { data.local.set({ agentOn: true }); return start(); },
    disable() { data.local.set({ agentOn: false }); stop(); },
    close: stop,
    start,
    rotateKey() { data.local.set({ agentKey: crypto.randomBytes(24).toString('hex') }); },
    setupCommand: () => `claude mcp add --scope user --transport http jobbrowser http://127.0.0.1:${port || wantPort}/mcp --header "Authorization: Bearer ${key()}"`
  };
}

module.exports = { makeAgent, parseRef, TOOLS, PORT };
