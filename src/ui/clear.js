// clear.js (UI) — the Clear Browsing Data panel. Talks to the main process only through
// window.jbClear (preload/clear.js). The main process re-validates every option.
'use strict';
const C = window.jbClear;
const $ = (id) => document.getElementById(id);

const sync = () => { $('warn').hidden = !$('cookies').checked; };
$('cookies').addEventListener('change', sync);
$('close').addEventListener('click', () => window.close());

$('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const st = $('status');
  $('go').disabled = true;
  st.className = '';
  st.textContent = 'Clearing…';
  try {
    const r = await C.run({ range: $('range').value, history: $('history').checked, cache: $('cache').checked, cookies: $('cookies').checked });
    if (!r || !r.ok) throw new Error((r && r.error) || 'Could not clear.');
    const parts = [];
    if (r.cleared.includes('history')) parts.push(r.historyRemoved + ' history ' + (r.historyRemoved === 1 ? 'entry' : 'entries'));
    if (r.cleared.includes('cache')) parts.push('cached files (' + r.freed + ' freed)');
    if (r.cleared.includes('cookies')) parts.push('cookies and sign-ins');
    st.textContent = parts.length ? 'Cleared: ' + parts.join(', ') + '.' : 'Nothing selected.';
  } catch (err) {
    st.className = 'err';
    st.textContent = String(err.message || err);
  }
  $('go').disabled = false;
});

C.view().then((v) => {
  $('range').value = v.defaults.range;
  $('history').checked = !!v.defaults.history;
  $('cache').checked = !!v.defaults.cache;
  $('cookies').checked = !!v.defaults.cookies;
  sync();
});
