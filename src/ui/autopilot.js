// autopilot.js (UI) — the Autopilot window. Talks to the main process only
// through window.jbAutopilot (preload/autopilot.js).
'use strict';
const A = window.jbAutopilot;
const $ = (id) => document.getElementById(id);
const LABEL = { queued: 'Queued', filling: 'Filling…', ready: 'Ready', 'needs-you': 'Needs you', submitting: 'Submitting…', submitted: 'Submitted', skipped: 'Skipped' };
let filter = 'active', last = null, formFilled = false, captchaIds = new Set();
const openLogs = new Set(), logCache = {}, shotCache = {};   // job id → expanded log / fetched lines / screenshot

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); for (const k of kids) if (k != null) e.append(k); return e; };
const btn = (text, fn, cls = '') => { const b = el('button', { type: 'button', textContent: text, className: cls }); b.addEventListener('click', fn); return b; };

function render(v) {
  last = v;
  captchaIds = new Set((v.captcha || []).map(c => c.id));
  if (window.askBusy()) return;   // the person is typing a question: repaint when they stop (ask-idle)
  const busy = !['idle', 'done', 'stopped', 'error'].includes(v.status);
  $('message').textContent = v.message || (v.status === 'idle' ? 'Ready.' : v.status);
  $('message').className = v.status === 'error' ? 'bad' : '';
  $('progress').textContent = v.progress || '';
  $('go').disabled = busy; $('submitReady').disabled = busy; $('stop').hidden = !busy; $('stopNow').hidden = !busy;
  $('pause').hidden = !busy; $('pause').textContent = v.paused ? 'Resume' : 'Pause';
  $('applied').textContent = v.applied;
  const ready = v.jobs.filter(j => j.status === 'ready').length;
  $('readyCount').textContent = ready;

  const p = v.profile || {};
  $('profileLine').textContent = [p.fullName, p.email, [p.city, p.state].filter(Boolean).join(', '), p.school].filter(Boolean).join(' · ') || 'not set';
  const missing = [!v.settings.currentCompany && 'current employer', !p.fullName && 'name', !p.city && 'city'].filter(Boolean);
  $('setupHint').textContent = missing.length ? 'Missing: ' + missing.join(', ') : '';
  if (missing.length && !formFilled) $('setup').open = true;
  if (!formFilled) fillForm(v.settings);

  const sk = v.skips || [];
  $('skips').hidden = !sk.length; $('skipCount').textContent = sk.length;
  $('skipList').textContent = '';
  for (const x of sk) $('skipList').append(el('li', { textContent: `Skipped: ${x.reasons.join('; ')} (${x.title}${x.company ? ' at ' + x.company : ''})` }));

  const list = v.jobs.filter(j => filter === 'active' ? !['submitted', 'skipped'].includes(j.status) : j.status === filter).reverse();
  const ul = $('jobs');
  ul.textContent = '';
  $('empty').hidden = list.length > 0;
  for (const j of list) ul.append(row(j, busy));
}

function row(j, busy) {
  const li = el('li', { className: 'job ' + j.status });
  const head = el('div', { className: 'head' },
    el('div', { className: 'what' }, el('b', { textContent: j.title }), el('span', { textContent: ` · ${j.company} · ${j.location}${j.pay ? ' · ' + j.pay : ''}` })),
    el('span', { className: 'badge ' + j.status, textContent: LABEL[j.status] || j.status }));
  const actions = el('div', { className: 'actions' });
  if (['ready', 'needs-you'].includes(j.status)) actions.append(btn('Open', () => A.open(j.id).then(render)), btn('Submit', () => A.submitOne(j.id), 'primary'));
  if (j.status === 'needs-you' && captchaIds.has(j.id)) actions.prepend(btn('Go to tab: solve CAPTCHA', () => A.open(j.id).then(render), 'primary always'));
  if (j.status === 'needs-you') actions.append(btn('I submitted it', () => A.markDone(j.id).then(render)));
  if (!['submitted', 'skipped', 'filling', 'submitting'].includes(j.status)) actions.append(btn('Skip', () => A.skip(j.id).then(render), 'quiet'));
  actions.append(btn('Report a problem', () => openReport(j.id), 'quiet always'));
  if (j.status === 'submitted' && j.url) actions.append(el('a', { href: '#', textContent: 'Posting', onclick: (e) => { e.preventDefault(); A.open(j.id); } }));
  for (const b of actions.querySelectorAll('button')) b.disabled = busy && b.textContent !== 'Open' && !b.classList.contains('always');
  li.append(head);
  const info = [];
  if (j.note) info.push(el('p', { className: 'note warn', textContent: j.note }));
  if (j.todo && j.todo.length) info.push(el('p', { className: 'note warn', textContent: 'Answer in the tab: ' + j.todo.join(' · ') }));
  if (j.essays && j.essays.length) info.push(el('p', { className: 'note', textContent: 'Written for you (read before submitting): ' + j.essays.join(' · ') }));
  for (const l of (j.review && j.review.lines) || []) info.push(el('p', { className: 'note' + (l.startsWith('Check') ? ' warn' : ''), textContent: l }));
  if (j.changes && j.changes.length) info.push(el('p', { className: 'note', textContent: 'Autopilot answered: ' + j.changes.slice(0, 12).join(' · ') + (j.changes.length > 12 ? ' …' : '') }));
  if (j.summary) { const d = el('details', {}, el('summary', { textContent: 'All answers' }), el('p', { className: 'summary', textContent: j.summary })); info.push(d); }
  if (j.status === 'needs-you') info.unshift(why(j));
  li.append(...info, logBox(j), actions, window.askBox(j.id));
  return li;
}

// Why a job needs you: the reason, a button to open its tab and the page's screenshot.
function why(j) {
  const box = el('div', { className: 'why' }, el('p', { textContent: j.why || 'Working out why…' }));
  if (j.tab) box.append(btn('Open tab', () => A.open(j.id).then(render), 'always'));
  if (j.hasShot) {
    const img = el('img', { className: 'thumb', alt: 'Screenshot of the stuck page', title: 'Click to enlarge' });
    const c = shotCache[j.id];
    if (c && c.why === j.why) img.src = c.url;
    else A.shot(j.id).then(url => { shotCache[j.id] = { why: j.why, url }; img.src = url; });
    img.addEventListener('click', () => { $('shotBig').src = img.src; $('shotDlg').showModal(); });
    box.prepend(img);
  }
  return box;
}

// The timestamped step log, collapsed; it stays open (and refreshes) across list updates.
function logBox(j) {
  const d = el('details', { className: 'log', open: openLogs.has(j.id) }, el('summary', { textContent: `Step log (${j.logCount || 0})` }));
  const pre = el('div', { className: 'logbox' });
  const paint = (lines) => {
    pre.textContent = '';
    for (const l of lines) pre.append(el('div', {}, el('span', { className: 'ts', textContent: new Date(l.t).toLocaleTimeString() + ' ' }), el('span', { className: l.level, textContent: l.text })));
    pre.scrollTop = pre.scrollHeight;
  };
  const load = () => A.log(j.id).then(r => { logCache[j.id] = { n: j.logCount, lines: r.lines }; if (d.open) paint(r.lines); });
  d.append(pre);
  const c = logCache[j.id];
  if (c) paint(c.lines);
  if (d.open && (!c || c.n !== j.logCount)) load();
  d.addEventListener('toggle', () => { if (d.open) { openLogs.add(j.id); load(); } else openLogs.delete(j.id); });
  return d;
}

// ── problem report: preview first, nothing leaves until the person acts ──
async function openReport(id) {
  const r = await A.reportPreview(id || null);
  $('saveTo').textContent = r.saveTo;
  $('reportMsg').textContent = '';
  const body = $('reportBody');
  body.textContent = '';
  for (const s of r.sections) {
    const d = el('details', { className: 'rs', open: s.id === 'summary' }, el('summary', { textContent: `${s.title} (${Math.max(1, Math.round(s.bytes / 1024))} KB)` }));
    d.append(s.image ? el('img', { src: s.image, alt: 'Screenshot' }) : el('pre', { textContent: s.text }));
    body.append(d);
  }
  $('reportDlg').showModal();
}
$('reportAll').addEventListener('click', () => openReport(null));
$('reportClose').addEventListener('click', () => $('reportDlg').close());
$('reportSave').addEventListener('click', async () => { try { $('reportMsg').textContent = 'Saved: ' + (await A.reportSave()).path; } catch (e) { $('reportMsg').textContent = 'Could not save: ' + e.message; } });
$('reportEmail').addEventListener('click', async () => {
  try { const r = await A.reportEmail(); $('reportMsg').textContent = r.saved ? 'Your mail app is opening. Attach the saved zip.' : 'Your mail app is opening. Press Save report first, then attach the zip.'; }
  catch (e) { $('reportMsg').textContent = 'Could not open mail: ' + e.message; }
});
$('shotDlg').addEventListener('click', () => $('shotDlg').close());

function fillForm(s) {
  const f = $('settings');
  for (const [k, v] of Object.entries(s)) { const i = f.elements[k]; if (!i || !i.name) continue; if (i.type === 'checkbox') i.checked = !!v; else i.value = v; }
  const on = new Set(String(s.sources || '').split(','));
  for (const c of document.querySelectorAll('[data-src]')) c.checked = on.has(c.dataset.src);
  siteWarn();
  formFilled = true;
}
function siteWarn() { $('siteWarn').hidden = ![...document.querySelectorAll('[data-src=indeed],[data-src=linkedin]')].some(c => c.checked); }
for (const c of document.querySelectorAll('[data-src]')) c.addEventListener('change', siteWarn);

$('settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, out = {};
  for (const i of f.elements) if (i.name) out[i.name] = i.type === 'checkbox' ? i.checked : i.value;
  out.sources = [...document.querySelectorAll('[data-src]')].filter(c => c.checked).map(c => c.dataset.src).join(',');
  render(await A.saveSettings(out));
  $('saved').textContent = 'Saved.';
  setTimeout(() => { $('saved').textContent = ''; }, 2000);
});
$('talk').addEventListener('click', () => A.openAssistant());
$('setupLink').addEventListener('click', (e) => { e.preventDefault(); A.openSetup(); });
$('go').addEventListener('click', () => A.findAndApply());
$('submitReady').addEventListener('click', () => A.submitReady());
$('stop').addEventListener('click', () => A.stop().then(render));
$('stopNow').addEventListener('click', () => A.stopNow().then(render));
$('pause').addEventListener('click', () => (last && last.paused ? A.resume() : A.pause()).then(render));
$('clearDone').addEventListener('click', () => A.clearDone().then(render));
for (const b of document.querySelectorAll('[data-filter]')) b.addEventListener('click', () => {
  filter = b.dataset.filter;
  for (const x of document.querySelectorAll('[data-filter]')) x.classList.toggle('on', x === b);
  if (last) render(last);
});
window.addEventListener('ask-idle', () => { if (last) render(last); });
A.onState(render);
A.view().then(render);
