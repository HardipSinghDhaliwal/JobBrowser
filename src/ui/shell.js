// shell.js — the toolbar: tabs, navigation, address bar with suggestions,
// bookmarks bar, find bar, downloads, and the Apply controls with their step
// log. Talks to the main process only through window.jbShell
// (preload/shell.js).
'use strict';
const S = window.jbShell;
// Shortcut names and window chrome per platform: ⌘ on macOS, Ctrl elsewhere.
const MAC = /Mac/i.test(navigator.platform);
const K = (s) => (MAC ? s : s.replace(/⌘⇧/g, 'Ctrl+Shift+').replace(/⌘/g, 'Ctrl+'));
document.documentElement.dataset.platform = MAC ? 'mac' : 'win';
document.querySelectorAll('[title]').forEach(el => { el.title = K(el.title); });
const $ = (id) => document.getElementById(id);
let state = { tabs: [], active: null, panelOpen: true, bookmarks: [] };
let applyState = { status: 'idle', steps: [] };
const LOG_H = 260;
let sentLogH = -1;   // the toolbar tells main only when the log height changes
let tabSig = '', bmSig = '', shownActive = null, shownUrl = null;

// ── tabs ─────────────────────────────────────────────────────────────────
function renderTabs() {
  const sig = JSON.stringify([state.active, state.tabs.map(t => [t.id, t.title, t.url, t.favIconUrl, t.status])]);
  if (sig === tabSig) return;           // rebuild only on change, so clicks always land
  tabSig = sig;
  const strip = $('tabstrip');
  strip.textContent = '';
  for (const t of state.tabs) {
    const b = document.createElement('div');
    b.className = 'tab'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t.id === state.active));
    b.title = (t.title || '') + (t.url && t.kind !== 'ext' ? '\n' + t.url : '');
    let ic;
    if (t.status === 'loading') { ic = document.createElement('span'); ic.className = 'ic spin'; }
    else if (t.favIconUrl) { ic = document.createElement('img'); ic.className = 'ic'; ic.src = t.favIconUrl; ic.alt = ''; ic.onerror = () => { ic.replaceWith(Object.assign(document.createElement('span'), { className: 'ic blank' })); }; }
    else { ic = document.createElement('span'); ic.className = 'ic blank'; }
    const label = document.createElement('span'); label.className = 't';
    label.textContent = t.title || (t.url && t.url !== 'about:blank' ? t.url : 'New Tab');
    const x = document.createElement('button'); x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', 'Close tab');
    x.addEventListener('click', (e) => { e.stopPropagation(); S.act('closeTab', t.id); });
    b.addEventListener('mousedown', (e) => { if (e.button === 0 && e.target !== x) S.act('activate', t.id); });
    b.addEventListener('auxclick', (e) => { if (e.button === 1) S.act('closeTab', t.id); });   // middle click closes
    b.append(ic, label, x);
    strip.append(b);
  }
  const plus = document.createElement('button'); plus.id = 'newtab'; plus.textContent = '+';
  plus.title = K('New tab (⌘T)'); plus.setAttribute('aria-label', 'New tab');
  plus.addEventListener('click', () => S.act('newTab'));
  strip.append(plus);
}

// ── toolbar ──────────────────────────────────────────────────────────────
function renderToolbar() {
  const a = state.tabs.find(t => t.id === state.active);
  const url = a && a.kind !== 'ext' && a.url !== 'about:blank' ? a.url : '';
  // Keep what the person is typing; otherwise show the page's address
  // (always after a tab switch or a navigation).
  const typing = document.hasFocus() && document.activeElement === $('url');
  if (!typing || state.active !== shownActive || (url && url !== shownUrl)) {
    if (state.active !== shownActive || url !== shownUrl) $('url').value = url;
    if (url && typing && state.active !== shownActive) $('url').blur();
  }
  shownActive = state.active; shownUrl = url;
  $('lock').textContent = /^https:/.test(url) ? '🔒' : /^http:/.test(url) ? '⚠︎' : '';
  $('lock').title = /^https:/.test(url) ? 'Secure connection' : /^http:/.test(url) ? 'Not secure' : '';
  $('back').disabled = !state.canBack; $('forward').disabled = !state.canForward;
  $('reload').textContent = state.loading ? '✕' : '↻';
  $('reload').title = state.loading ? 'Stop loading' : K('Reload (⌘R)');
  $('star').textContent = state.bookmarked ? '★' : '☆';
  $('star').setAttribute('aria-pressed', String(!!state.bookmarked));
  $('star').disabled = !/^https?:/.test(url);
  $('dlBadge').hidden = !state.downloadsActive; $('dlBadge').textContent = state.downloadsActive || '';
  $('panel').setAttribute('aria-pressed', String(state.panelOpen));
}

function renderBookmarks() {
  const sig = JSON.stringify(state.bookmarks || []);
  if (sig === bmSig) return;
  bmSig = sig;
  const nav = $('bookmarks');
  nav.textContent = '';
  if (!(state.bookmarks || []).length) {
    nav.append(Object.assign(document.createElement('span'), { className: 'hint', textContent: K('Bookmarks show here. Press ⌘D on a page to add one.') }));
    return;
  }
  for (const b of state.bookmarks) {
    const btn = document.createElement('button');
    btn.textContent = b.title || b.url; btn.title = b.url;
    btn.addEventListener('click', () => S.act('openUrl', b.url));
    btn.addEventListener('auxclick', (e) => { if (e.button === 1) S.act('openUrlNewTab', b.url); });
    btn.addEventListener('contextmenu', (e) => { e.preventDefault(); S.act('bookmarkMenu', b.url); });
    nav.append(btn);
  }
}

function render() { renderTabs(); renderToolbar(); renderBookmarks(); renderApply(); }

// ── Apply ────────────────────────────────────────────────────────────────
function renderApply() {
  const s = applyState.status;
  const running = s === 'running', paused = s === 'paused', review = s === 'review';
  $('applyStart').hidden = running || paused || review;
  $('applyPause').hidden = !running;
  $('applyResume').hidden = !paused;
  $('applyNext').hidden = !review;
  $('applyUndo').hidden = !(paused || review || s === 'stopped');
  $('applyStop').hidden = !(running || paused || review);
  const show = state.panelOpen && !state.fullscreen && s !== 'idle';
  $('log').hidden = !show;
  const h = show ? LOG_H : 0;
  if (h !== sentLogH) { sentLogH = h; S.act('setLogHeight', h); }
  $('logStatus').textContent = applyState.message || '';
  const ol = $('steps');
  const steps = applyState.steps || [];
  if (ol.childElementCount === steps.length && ol.dataset.last === (steps.length ? steps[steps.length - 1].text : '')) return;
  ol.textContent = '';
  for (const st of steps) {
    const li = document.createElement('li');
    li.className = st.level || '';
    li.textContent = st.text;
    ol.append(li);
  }
  ol.dataset.last = steps.length ? steps[steps.length - 1].text : '';
  ol.scrollTop = ol.scrollHeight;
}

// ── Claude Code control (agent.js) ───────────────────────────────────────
// Shown while Claude Code can drive the job tabs, with what it did last;
// a click turns it off. A port problem shows here too.
function renderAgent(a) {
  const b = $('agent');
  b.hidden = !a.on && !a.error;
  b.classList.toggle('off', !a.on);
  b.textContent = a.on ? (a.last ? `Claude: ${a.last}` : 'Claude in control') : 'Claude: off';
  b.title = a.on ? 'Claude Code can control the job tabs. Click to turn it off.' : a.error;
}
$('agent').addEventListener('click', () => S.act('agentStop'));

// ── address bar ──────────────────────────────────────────────────────────
let suggestTimer = null;
$('url').addEventListener('input', () => {
  clearTimeout(suggestTimer);
  const text = $('url').value;
  suggestTimer = setTimeout(async () => {
    const list = await S.act('suggest', text).catch(() => []);
    const dl = $('suggest');
    dl.textContent = '';
    for (const s of list || []) dl.append(Object.assign(document.createElement('option'), { value: s.url, label: s.title }));
  }, 120);
});
$('url').addEventListener('focus', () => setTimeout(() => $('url').select(), 0));
$('url').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('url').blur(); renderToolbar(); } });
$('addr').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('url').value.trim();
  if (!v) return;
  if (state.active != null) S.act('navigate', { id: state.active, url: v }); else S.act('newTab');
  $('url').blur();
});

$('back').addEventListener('click', () => S.act('back'));
$('forward').addEventListener('click', () => S.act('forward'));
$('reload').addEventListener('click', () => S.act(state.loading ? 'stop' : 'reload'));
$('star').addEventListener('click', () => S.act('toggleBookmark'));
$('downloads').addEventListener('click', () => S.act('downloadsMenu'));
$('panel').addEventListener('click', () => S.act('togglePanel'));
$('settings').addEventListener('click', () => S.act('openSettings'));
$('applications').addEventListener('click', () => S.act('openApplications'));
$('tracker').addEventListener('click', () => S.act('openTracker'));
for (const id of ['applyStart', 'applyPause', 'applyResume', 'applyStop', 'applyUndo', 'applyNext']) {
  $(id).addEventListener('click', () => S.act(id).catch((e) => { applyState = { ...applyState, message: String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }; renderApply(); }));
}

// ── find in page ─────────────────────────────────────────────────────────
function openFind() { $('find').hidden = false; $('findText').focus(); $('findText').select(); if ($('findText').value) S.act('find', { text: $('findText').value }); }
function closeFind() { $('find').hidden = true; $('findCount').textContent = ''; S.act('find', { text: '' }); }
$('findText').addEventListener('input', () => S.act('find', { text: $('findText').value }));
$('findText').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); S.act('find', { text: $('findText').value, next: true, back: e.shiftKey }); }
  if (e.key === 'Escape') closeFind();
});
$('find').addEventListener('submit', (e) => e.preventDefault());
$('findNext').addEventListener('click', () => S.act('find', { text: $('findText').value, next: true }));
$('findPrev').addEventListener('click', () => S.act('find', { text: $('findText').value, next: true, back: true }));
$('findClose').addEventListener('click', closeFind);

S.onState((s) => { state = s; render(); });
S.onApply((s) => { applyState = s; renderApply(); });
S.onAgent(renderAgent);
S.onFocusUrl(() => { const u = $('url'); u.focus(); u.select(); });
S.onDownloads((list) => { state.downloadsActive = (list || []).filter(x => x.state === 'progressing').length; renderToolbar(); });
S.onFindOpen(openFind);
S.onFindNext((p) => { if ($('find').hidden) openFind(); else S.act('find', { text: $('findText').value, next: true, back: !!(p && p.back) }); });
S.onFindResult((r) => { $('findCount').textContent = !$('findText').value ? '' : r.matches ? `${r.active}/${r.matches}` : 'No results'; });
S.act('state').then((s) => { if (s) { applyState = s; renderApply(); } });
