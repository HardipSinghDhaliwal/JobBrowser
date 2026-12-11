// accounts.js (UI) — the Job Site Accounts window. Talks to the main process
// only through window.jbAccounts (preload/accounts.js); the saved password
// never comes back to this page.
'use strict';
const A = window.jbAccounts;
const $ = (id) => document.getElementById(id);

function render(v) {
  $('on').checked = !!v.on;
  $('email').value = v.email || '';
  $('password').value = '';
  $('password').placeholder = v.hasPassword ? 'Saved (type to replace)' : 'Not set';
  const ul = $('sites');
  ul.textContent = '';
  const hosts = Object.keys(v.sites || {}).sort();
  if (!hosts.length) { ul.append(Object.assign(document.createElement('li'), { textContent: 'None yet.' })); return; }
  for (const h of hosts) {
    const s = v.sites[h];
    const li = document.createElement('li');
    const name = document.createElement('div');
    name.textContent = h + ' ';
    name.append(Object.assign(document.createElement('span'), { textContent: (s.created ? 'created ' : 'signed in ') + String(s.at || '').slice(0, 10) }));
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Forget' });
    b.addEventListener('click', async () => render(await A.forget(h)));
    li.append(name, b);
    ul.append(li);
  }
}

$('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = await A.save({ on: $('on').checked, email: $('email').value, password: $('password').value });
  render(v);
  $('status').textContent = v.on && !v.hasPassword ? 'Set a password to turn it on.' : 'Saved.';
  setTimeout(() => { $('status').textContent = ''; }, 2500);
});

$('close').addEventListener('click', () => window.close());
A.view().then(render);
