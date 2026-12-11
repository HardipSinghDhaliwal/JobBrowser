// assistant.js (UI) — the Talk to Autopilot window. Talks to the main process only through
// window.jbAssistant (preload/assistant.js). Nothing is saved until Accept is clicked; the
// page sends only proposal ids back, never values.
'use strict';
const A = window.jbAssistant;
const $ = (id) => document.getElementById(id);
const log = $('log');
const GREETING = 'Hi! I will help set up your profile and the jobs you want. To start: what is your name, and what kind of work are you looking for?';
let busy = false, voice = { canTranscribe: false, tip: '' };
let rec = null, chunks = [], recStream = null;

const clean = (e) => String(e && e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
function bubble(text, cls = '') {
  const d = Object.assign(document.createElement('div'), { className: 'msg ' + cls, textContent: text });
  log.append(d); log.scrollTop = log.scrollHeight;
  return d;
}
const typing = () => {
  const d = document.createElement('div');
  d.className = 'msg dots'; d.setAttribute('aria-label', 'Autopilot is typing');
  d.append(...[0, 1, 2].map(() => document.createElement('span')));
  log.append(d); log.scrollTop = log.scrollHeight;
  return d;
};

function card(proposals) {
  const c = document.createElement('div');
  c.className = 'card';
  c.append(Object.assign(document.createElement('h3'), { textContent: 'Review these changes' }));
  const open = new Set(proposals.map(p => p.id));
  const done = (ids, text) => {
    for (const id of ids) { open.delete(id); const el = c.querySelector(`[data-id="${id}"]`); if (el) el.replaceChildren(Object.assign(document.createElement('span'), { className: 'done', textContent: text })); }
    if (!open.size) all.remove();
  };
  for (const p of proposals) {
    const it = document.createElement('div');
    it.className = 'item'; it.dataset.id = p.id;
    const line = document.createElement('div');
    line.append(Object.assign(document.createElement('strong'), { textContent: p.label + ': ' }));
    if (p.old) line.append(Object.assign(document.createElement('span'), { className: 'old', textContent: p.old }), document.createTextNode(' → '));
    line.append(document.createTextNode(p.new));
    const q = Object.assign(document.createElement('q'), { textContent: 'You said: ' + p.quote });
    const acts = document.createElement('div');
    acts.className = 'acts';
    const ok = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Accept' });
    const no = Object.assign(document.createElement('button'), { type: 'button', className: 'ghost', textContent: 'Skip' });
    ok.addEventListener('click', async () => { try { await A.accept([p.id]); done([p.id], `Saved: ${p.label}`); } catch (e) { bubble(clean(e), 'err'); } });
    no.addEventListener('click', async () => { await A.dismiss([p.id]); done([p.id], 'Skipped'); });
    acts.append(ok, no);
    it.append(line, q, acts);
    c.append(it);
  }
  const all = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Accept all' });
  all.addEventListener('click', async () => { const ids = [...open]; try { await A.accept(ids); done(ids, 'Saved'); } catch (e) { bubble(clean(e), 'err'); } });
  c.append(all);
  log.append(c); log.scrollTop = log.scrollHeight;
}

async function send(text) {
  const t = String(text || '').trim();
  if (!t || busy) return;
  busy = true; $('send').disabled = true;
  bubble(t, 'me');
  $('text').value = '';
  const dots = typing();
  try {
    const r = await A.turn(t);
    dots.remove();
    bubble(r.reply);
    if (r.proposals.length) card(r.proposals);
  } catch (e) { dots.remove(); bubble(clean(e), 'err'); } finally { busy = false; $('send').disabled = false; $('text').focus(); }
}

async function start() {
  voice = await A.voice();
  $('tip').hidden = voice.canTranscribe;
  $('tip').textContent = voice.tip;
  log.textContent = '';
  bubble(GREETING);
}

// ── voice: hold the Mic button, or hold the space bar when the box is not focused ──
async function startRec() {
  if (rec || busy) return;
  if (!voice.canTranscribe) { $('tip').hidden = false; return; }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) { bubble('I could not use the microphone. Allow it in your computer\'s privacy settings, or type instead.', 'err'); return; }
  chunks = [];
  rec = new MediaRecorder(recStream);
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = async () => {
    recStream.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
    rec = null;
    $('mic').classList.remove('rec');
    if (blob.size < 2000) return;   // an accidental tap
    const dots = typing();
    try { const r = await A.transcribe(await blob.arrayBuffer(), blob.type); dots.remove(); if (r.text) await send(r.text); } catch (e) { dots.remove(); bubble(clean(e), 'err'); }
  };
  rec.start();
  $('mic').classList.add('rec');
}
const stopRec = () => { if (rec && rec.state === 'recording') rec.stop(); };

$('mic').addEventListener('pointerdown', startRec);
$('mic').addEventListener('pointerup', stopRec);
$('mic').addEventListener('pointerleave', stopRec);
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat && document.activeElement === document.body) { e.preventDefault(); startRec(); }
});
document.addEventListener('keyup', (e) => { if (e.code === 'Space') stopRec(); });

$('form').addEventListener('submit', (e) => { e.preventDefault(); send($('text').value); });
$('text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('text').value); } });
$('reset').addEventListener('click', async () => { await A.reset(); start(); });
$('setup').addEventListener('click', () => A.openSetup());
start();
