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

// ── voice: click Mic to start (it turns red), click again to stop; the transcript goes in the box to edit, then Send; Esc cancels ──
// A toggle, not press-and-hold: Autopilot raising the window while it applies used to end a
// hold (pointer lost), so the recording was dropped as an "accidental tap".
let cancelled = false;
const micUi = (on) => {
  const m = $('mic');
  m.classList.toggle('rec', on);
  m.textContent = on ? 'Stop' : 'Mic';
  m.title = on ? 'Recording… click to stop (Esc cancels)' : 'Click to talk, click again to stop';
  m.setAttribute('aria-label', on ? 'Recording… click to stop' : 'Click to talk');
  m.setAttribute('aria-pressed', String(on));
};
async function startRec() {
  if (rec) return;
  if (!voice.canTranscribe) { $('tip').hidden = false; return; }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) { bubble('I could not use the microphone. Allow it in your computer\'s privacy settings, or type instead.', 'err'); return; }
  chunks = []; cancelled = false;
  const r = rec = new MediaRecorder(recStream);
  r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  r.onstop = async () => {
    recStream.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
    rec = null;
    micUi(false);
    if (cancelled || blob.size < 2000) return;   // cancelled, or an accidental tap
    const dots = typing();
    try {
      const t = await A.transcribe(await blob.arrayBuffer(), blob.type);
      dots.remove();
      if (t.text) { const box = $('text'), cur = box.value.trim(); box.value = cur ? cur + ' ' + t.text.trim() : t.text.trim(); box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    } catch (e) { dots.remove(); bubble(clean(e), 'err'); }
  };
  r.start();
  micUi(true);
}
const stopRec = (cancel) => { if (rec && rec.state === 'recording') { cancelled = !!cancel; rec.stop(); } };
$('mic').addEventListener('click', () => (rec ? stopRec(false) : startRec()));
window.__dockEsc = () => { if (rec && rec.state === 'recording') { stopRec(true); return true; } return false; };   // the panel's Esc: cancel a recording first
window.addEventListener('pagehide', () => stopRec(true));

$('form').addEventListener('submit', (e) => { e.preventDefault(); send($('text').value); });
$('text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send($('text').value); } });
$('reset').addEventListener('click', async () => { await A.reset(); start(); });
$('setup').addEventListener('click', () => A.openSetup());
start();
