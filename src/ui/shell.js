// shell.js — the toolbar: tabs, navigation, address bar, and the Apply
// controls with their step log. Talks to the main process only through
// window.jbShell (preload/shell.js).
'use strict';
const S = window.jbShell;
const $ = (id) => document.getElementById(id);
let state = { tabs: [], active: null, panelOpen: true };
let applyState = { status: 'idle', steps: [] };
const LOG_H = 260;
let sentLogH = -1;   // the toolbar tells main only when the log height changes

function render() {
  const strip = $('tabstrip');
  strip.textContent = '';
  for (const t of state.tabs) {
    const b = document.createElement('div');
    b.className = 'tab'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t.id === state.active));
    b.title = t.url || '';
    const label = document.createElement('span'); label.className = 't';
    label.textContent = t.title || (t.url && t.url !== 'about:blank' ? t.url : 'New tab');
    const x = document.createElement('button'); x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', 'Close tab');
    x.addEventListener('click', (e) => { e.stopPropagation(); S.act('closeTab', t.id); });
    b.addEventListener('click', () => S.act('activate', t.id));
    b.append(label, x);
    strip.append(b);
  }
  const plus = document.createElement('button'); plus.id = 'newtab'; plus.textContent = '+'; plus.setAttribute('aria-label', 'New tab');
  plus.addEventListener('click', () => S.act('newTab'));
  plus.title = 'New tab (⌘T)';
  strip.append(plus);
  const a = state.tabs.find(t => t.id === state.active);
  if (a && document.activeElement !== $('url')) $('url').value = a.url === 'about:blank' ? '' : (a.kind === 'ext' ? '' : a.url);
  $('back').disabled = !state.canBack; $('forward').disabled = !state.canForward;
  $('panel').setAttribute('aria-pressed', String(state.panelOpen));
  renderApply();
}

function renderApply() {
  const s = applyState.status;
  const running = s === 'running', paused = s === 'paused', review = s === 'review';
  $('applyStart').hidden = running || paused || review;
  $('applyPause').hidden = !running;
  $('applyResume').hidden = !paused;
  $('applyNext').hidden = !review;
  $('applyUndo').hidden = !(paused || review || s === 'stopped');
  $('applyStop').hidden = !(running || paused || review);
  const show = state.panelOpen && s !== 'idle';
  $('log').hidden = !show;
  const h = show ? LOG_H : 0;
  if (h !== sentLogH) { sentLogH = h; S.act('setLogHeight', h); }
  $('logStatus').textContent = applyState.message || '';
  const ol = $('steps');
  ol.textContent = '';
  for (const st of applyState.steps || []) {
    const li = document.createElement('li');
    li.className = st.level || '';
    li.textContent = st.text;
    ol.append(li);
  }
  ol.scrollTop = ol.scrollHeight;
}

$('addr').addEventListener('submit', (e) => { e.preventDefault(); if (state.active != null) S.act('navigate', { id: state.active, url: $('url').value }); $('url').blur(); });
$('back').addEventListener('click', () => S.act('back'));
$('forward').addEventListener('click', () => S.act('forward'));
$('reload').addEventListener('click', () => S.act('reload'));
$('panel').addEventListener('click', () => S.act('togglePanel'));
$('settings').addEventListener('click', () => S.act('openSettings'));
$('tracker').addEventListener('click', () => S.act('openTracker'));
for (const id of ['applyStart', 'applyPause', 'applyResume', 'applyStop', 'applyUndo', 'applyNext']) {
  $(id).addEventListener('click', () => S.act(id).catch((e) => { applyState = { ...applyState, message: e.message }; renderApply(); }));
}
S.onState((s) => { state = s; render(); });
S.onFocusUrl(() => { const u = $('url'); u.focus(); u.select(); });
S.onApply((s) => { applyState = s; renderApply(); });
S.act('state').then((s) => { if (s) { applyState = s; renderApply(); } });
