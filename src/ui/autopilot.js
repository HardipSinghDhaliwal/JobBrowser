// autopilot.js (UI) — the Autopilot window. Talks to the main process only
// through window.jbAutopilot (preload/autopilot.js).
'use strict';
const A = window.jbAutopilot;
const $ = (id) => document.getElementById(id);
const LABEL = { queued: 'Queued', filling: 'Filling…', ready: 'Ready', 'needs-you': 'Needs you', submitting: 'Submitting…', submitted: 'Submitted', skipped: 'Skipped' };
let filter = 'active', last = null, formFilled = false;

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); for (const k of kids) if (k != null) e.append(k); return e; };
const btn = (text, fn, cls = '') => { const b = el('button', { type: 'button', textContent: text, className: cls }); b.addEventListener('click', fn); return b; };

function render(v) {
  last = v;
  const busy = !['idle', 'done', 'stopped', 'error'].includes(v.status);
  $('message').textContent = v.message || (v.status === 'idle' ? 'Ready.' : v.status);
  $('message').className = v.status === 'error' ? 'bad' : '';
  $('progress').textContent = v.progress || '';
  $('go').disabled = busy; $('submitReady').disabled = busy; $('stop').hidden = !busy;
  $('applied').textContent = v.applied;
  const ready = v.jobs.filter(j => j.status === 'ready').length;
  $('readyCount').textContent = ready;

  const p = v.profile || {};
  $('profileLine').textContent = [p.fullName, p.email, [p.city, p.state].filter(Boolean).join(', '), p.school].filter(Boolean).join(' · ') || 'not set';
  const missing = [!v.settings.currentCompany && 'current employer', !p.fullName && 'name', !p.city && 'city'].filter(Boolean);
  $('setupHint').textContent = missing.length ? 'Missing: ' + missing.join(', ') : '';
  if (missing.length && !formFilled) $('setup').open = true;
  if (!formFilled) fillForm(v.settings);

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
  if (j.status === 'needs-you') actions.append(btn('I submitted it', () => A.markDone(j.id).then(render)));
  if (!['submitted', 'skipped', 'filling', 'submitting'].includes(j.status)) actions.append(btn('Skip', () => A.skip(j.id).then(render), 'quiet'));
  if (j.status === 'submitted' && j.url) actions.append(el('a', { href: '#', textContent: 'Posting', onclick: (e) => { e.preventDefault(); A.open(j.id); } }));
  for (const b of actions.querySelectorAll('button')) b.disabled = busy && b.textContent !== 'Open';
  li.append(head);
  const info = [];
  if (j.note) info.push(el('p', { className: 'note warn', textContent: j.note }));
  if (j.todo && j.todo.length) info.push(el('p', { className: 'note warn', textContent: 'Answer in the tab: ' + j.todo.join(' · ') }));
  if (j.essays && j.essays.length) info.push(el('p', { className: 'note', textContent: 'Written for you (read before submitting): ' + j.essays.join(' · ') }));
  if (j.changes && j.changes.length) info.push(el('p', { className: 'note', textContent: 'Autopilot answered: ' + j.changes.slice(0, 12).join(' · ') + (j.changes.length > 12 ? ' …' : '') }));
  if (j.summary) { const d = el('details', {}, el('summary', { textContent: 'All answers' }), el('p', { className: 'summary', textContent: j.summary })); info.push(d); }
  li.append(...info, actions);
  return li;
}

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
$('go').addEventListener('click', () => A.findAndApply());
$('submitReady').addEventListener('click', () => A.submitReady());
$('stop').addEventListener('click', () => A.stop().then(render));
$('clearDone').addEventListener('click', () => A.clearDone().then(render));
for (const b of document.querySelectorAll('[data-filter]')) b.addEventListener('click', () => {
  filter = b.dataset.filter;
  for (const x of document.querySelectorAll('[data-filter]')) x.classList.toggle('on', x === b);
  if (last) render(last);
});
A.onState(render);
A.view().then(render);
