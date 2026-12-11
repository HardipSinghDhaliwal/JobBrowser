// ask.js (UI) — "Ask about this page": a short chat box, one per job and one for the active tab.
// Used by autopilot.js (askBox). The question goes to the main process (pagehelper.js), which sends
// Claude the redacted page, its errors and the job's step log; the answer comes back in plain English,
// with a "Try it" button when it has concrete steps (the same bounded helper as Autopilot's, same rules).
'use strict';
(function () {
  const A = window.jbAutopilot;
  const TIP = 'Tip: press Fn twice (Mac) or Win+H (Windows) to dictate your question.';
  const KEEP = 4;                 // turns shown per box: the chat stays short
  const chats = new Map();        // job id ('' = the active tab) → { open, draft, turns, busy }
  const mk = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); for (const k of kids) if (k != null) e.append(k); return e; };
  const chatOf = (id) => { if (!chats.has(id)) chats.set(id, { open: false, draft: '', turns: [], busy: false }); return chats.get(id); };

  function askBox(id) {
    const c = chatOf(id);
    const box = mk('div', { className: 'ask' });
    const paint = () => {
      box.textContent = '';
      if (!c.open) { box.append(mk('button', { type: 'button', className: 'quiet always', textContent: 'Ask', title: 'Ask Claude about this page', onclick: () => { c.open = true; paint(); box.querySelector('textarea').focus(); } })); return; }
      const log = mk('div', { className: 'askLog', 'aria-live': 'polite' });
      for (const t of c.turns.slice(-KEEP)) {
        log.append(mk('p', { className: 'q', textContent: t.q }));
        if (t.a != null) log.append(mk('p', { className: t.bad ? 'a bad' : 'a', textContent: t.a }));
        if (t.steps && t.steps.length) {
          log.append(mk('ol', {}, ...t.steps.map(s => mk('li', { textContent: s }))));
          if (t.canTry && id) log.append(mk('button', { type: 'button', className: 'primary always', textContent: 'Try it', title: 'Claude works the page with these steps. It never submits, solves CAPTCHAs or types passwords.',
            onclick: (e) => { e.target.disabled = true; e.target.textContent = 'Trying…'; A.tryPage(id, t.q); } }));
        }
      }
      if (c.busy) log.append(mk('p', { className: 'typing', textContent: 'Claude is reading the page' }, mk('span', { className: 'dots' })));
      const input = mk('textarea', { rows: 2, placeholder: 'Why is it stuck? What does this page want?', value: c.draft });
      input.addEventListener('input', () => { c.draft = input.value; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
      input.addEventListener('blur', () => setTimeout(() => window.dispatchEvent(new Event('ask-idle')), 0));
      const send = async () => {
        const q = input.value.trim();
        if (!q || c.busy) return;
        const turn = { q, a: null }; c.turns.push(turn); c.draft = ''; c.busy = true; paint();
        try { Object.assign(turn, await A.askPage(id || null, q)); turn.a = turn.answer; }
        catch (e) { turn.a = String((e && e.message) || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''); turn.bad = true; }
        c.busy = false; paint();
      };
      box.append(log, input, mk('div', { className: 'askBar' }, mk('span', { className: 'note', textContent: TIP }),
        mk('button', { type: 'button', textContent: 'Send', disabled: c.busy, onclick: send }), mk('button', { type: 'button', className: 'quiet', textContent: 'Close', onclick: () => { c.open = false; paint(); } })));
    };
    paint();
    return box;
  }
  // True while the person is typing in a box, so the job list is not rebuilt under them.
  const askBusy = () => !!(document.activeElement && document.activeElement.closest && document.activeElement.closest('.ask'));
  window.askBox = askBox;
  window.askBusy = askBusy;
  const g = document.getElementById('askGlobal');
  if (g) g.append(askBox(''));
})();
