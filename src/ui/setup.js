// setup.js (UI) — the Set Up Claude window. Talks to the main process only through
// window.jbSetup (preload/setup.js). The API key is never sent back to this page.
'use strict';
const S = window.jbSetup;
const $ = (id) => document.getElementById(id);
const busy = (btn, on) => { btn.disabled = on; };

function render(v) {
  if (!v) return;
  $('summary').textContent = v.summary;
  const missing = v.cli.installed === false, out = v.cli.installed && !v.cli.signedIn;
  $('s-install').hidden = !missing;
  $('s-signin').hidden = !out;
  $('cmd').textContent = v.installCommand;
  const run = v.install.status === 'running';
  $('install').disabled = run;
  $('install').textContent = run ? 'Installing…' : 'Install Claude';
  $('log').hidden = !v.install.lines.length;
  $('log').textContent = v.install.lines.join('\n');
  $('install-err').hidden = v.install.status !== 'failed';
  $('install-err').textContent = v.install.error;
  $('manual').hidden = v.install.status !== 'failed';
  const wait = v.login.status === 'waiting';
  $('login').disabled = wait;
  $('login-cancel').hidden = !wait;
  $('login-open').hidden = !(wait && v.login.url);
  $('login-msg').textContent = wait ? 'Waiting for you to finish signing in in your browser…' : v.login.status === 'failed' ? v.login.error : v.login.status === 'done' ? 'Signed in.' : '';
  $('key-state').textContent = v.apiKey.set ? `A key is saved: ${v.apiKey.masked}` : 'No key saved.';
  $('key-clear').hidden = !v.apiKey.set;
  $('agent').textContent = v.agent.on ? 'Connect again' : 'Turn on and connect';
  if (v.agent.error) $('agent-msg').textContent = v.agent.error;
  $('details').textContent = [`Computer: ${v.platform}`, `Claude Code: ${v.cli.details || 'not found'}`, v.cli.version && `Version: ${v.cli.version}`, v.cli.problem].filter(Boolean).join('\n');
}

const guard = (btn, fn, msg) => btn.addEventListener('click', async () => {
  busy(btn, true);
  try { render(await fn()); } catch (e) { if (msg) $(msg).textContent = String(e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''); } finally { busy(btn, false); }
});

guard($('install'), () => S.install(true), 'install-err');
guard($('login'), () => S.login(), 'login-msg');
guard($('login-cancel'), () => S.cancelLogin());
guard($('login-open'), () => S.openSignIn());
guard($('key-clear'), () => S.clearKey());
$('docs').addEventListener('click', (e) => { e.preventDefault(); S.openDocs(); });
$('talk').addEventListener('click', () => S.openAssistant());

$('key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { render(await S.saveKey($('key').value)); $('key').value = ''; $('key-msg').textContent = 'Saved.'; } catch (err) { $('key-msg').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''); }
});

$('agent').addEventListener('click', async () => {
  busy($('agent'), true);
  $('agent-msg').textContent = 'Working…';
  try { const r = await S.registerAgent(); $('agent-msg').textContent = r.message; render(r.state); } catch (e) { $('agent-msg').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''); } finally { busy($('agent'), false); }
});

$('health').addEventListener('click', async () => {
  busy($('health'), true);
  const ul = $('checks');
  ul.textContent = 'Checking…';
  try {
    const r = await S.health();
    ul.textContent = '';
    for (const c of r.checks) {
      const li = document.createElement('li');
      li.className = c.ok ? 'ok' : 'no';
      li.append(document.createTextNode(c.label));
      if (c.detail) li.append(Object.assign(document.createElement('small'), { textContent: c.detail }));
      ul.append(li);
    }
  } catch (e) { ul.textContent = 'The check could not run.'; } finally { busy($('health'), false); }
});

S.onState(render);
S.status().then(render);
