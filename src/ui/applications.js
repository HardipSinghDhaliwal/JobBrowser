// applications.js (UI) — the Applications panel: search box, newest first, buttons to open the
// resume, the job posting and the saved job description. Talks to the main process only through
// window.jbApplications (preload/applications.js), naming entries by id.
'use strict';
const A = window.jbApplications;
const $ = (id) => document.getElementById(id);
let seq = 0, timer = null;

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

function button(label, cls, fn) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', async () => {
    const r = await fn();
    if (r && !r.ok) $('count').textContent = r.error || 'Could not open it.';
  });
  return b;
}

function card(e) {
  const li = el('li');
  const top = el('div', 'top');
  top.append(el('span', 'co', e.company), el('span', 'date', e.date));
  const meta = [e.location, e.pay, e.source || e.ats, e.status].filter(Boolean).join(' · ');
  li.append(top, el('div', 'title', e.title), el('div', 'meta', meta));
  if (e.notes) li.append(el('div', 'meta', e.notes));
  const row = el('div', 'buttons');
  if (e.resume) row.append(button('Open resume', 'main', () => A.openResume(e.id)));
  else row.append(el('span', 'none', 'resume not found'));
  if (e.jobUrl) row.append(button('Open job posting', '', () => A.openJob(e.id)));
  if (e.jd) row.append(button('Show JD', '', () => A.showJd(e.id)));
  li.append(row);
  return li;
}

async function run() {
  const mine = ++seq;
  const hits = await A.search($('q').value);
  if (mine !== seq) return;
  $('list').replaceChildren(...hits.map(card));
  $('count').textContent = hits.length ? `${hits.length} application${hits.length === 1 ? '' : 's'}` : 'No applications match.';
}

$('q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 150); });
run();
$('q').focus();
