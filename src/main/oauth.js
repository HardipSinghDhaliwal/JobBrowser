// oauth.js — chrome.identity.launchWebAuthFlow for JobBrowser.
//
// Google refuses sign-in inside embedded browsers, so the sign-in page opens
// in the system browser, and the provider redirects back to a one-shot
// server on this machine: http://127.0.0.1:53682/ (getRedirectURL()). The
// extension's code already builds its auth URLs from getRedirectURL(), so
// Gmail and cloud sync (Supabase) work unchanged once that URL is allowed
// in the Google OAuth client and in Supabase → URL Configuration.
//
// Tokens often come back in the URL fragment, which a browser never sends to
// a server; the landing page posts the fragment back to /done and shows
// "you can close this tab". The server answers only 127.0.0.1, only while a
// sign-in is waiting, and only for the state it is waiting for.

const http = require('http');
const { shell } = require('electron');

const PORT = Number(process.env.JOBBROWSER_OAUTH_PORT) || 53682;
const REDIRECT = `http://127.0.0.1:${PORT}/`;
const ALLOWED_HOSTS = [/^accounts\.google\.com$/, /\.supabase\.co$/, /^github\.com$/, /^login\.microsoftonline\.com$/];

const LANDING = `<!doctype html><meta charset="utf-8"><title>JobBrowser sign-in</title>
<body style="font:15px -apple-system,system-ui,sans-serif;padding:40px;color:#222">
<p id="m">Finishing sign-in…</p>
<script>
fetch('/done', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: location.href })
  .then(() => { document.getElementById('m').textContent = 'Signed in. You can close this tab and go back to JobBrowser.'; })
  .catch(() => { document.getElementById('m').textContent = 'Could not reach JobBrowser. Is it still open?'; });
</script>`;

function makeOAuth() {
  let waiting = null;   // { resolve, reject, timer }
  let server = null;

  function ensureServer() {
    if (server) return Promise.resolve();
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        if (req.socket.remoteAddress !== '127.0.0.1' && req.socket.remoteAddress !== '::ffff:127.0.0.1') { res.writeHead(403).end(); return; }
        if (req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'" });
          res.end(LANDING);
          return;
        }
        if (req.method === 'POST' && req.url === '/done') {
          let body = '';
          req.on('data', (c) => { body += c; if (body.length > 20000) req.destroy(); });
          req.on('end', () => {
            res.writeHead(204).end();
            if (!waiting || !body.startsWith(REDIRECT)) return;
            const w = waiting; waiting = null;
            clearTimeout(w.timer);
            w.resolve(body);
          });
          return;
        }
        res.writeHead(404).end();
      });
      server.on('error', reject);
      server.listen(PORT, '127.0.0.1', resolve);
    });
  }

  async function launch(url, interactive) {
    let u;
    try { u = new URL(url); } catch (e) { throw new Error('bad sign-in URL', { cause: e }); }
    if (u.protocol !== 'https:' || !ALLOWED_HOSTS.some(re => re.test(u.hostname))) throw new Error('sign-in host not allowed: ' + u.hostname);
    if (!interactive) throw new Error('User interaction required.');
    if (waiting) { waiting.reject(new Error('Another sign-in started.')); clearTimeout(waiting.timer); waiting = null; }
    await ensureServer();
    const result = new Promise((resolve, reject) => {
      waiting = { resolve, reject, timer: setTimeout(() => { waiting = null; reject(new Error('Sign-in timed out.')); }, 5 * 60000) };
    });
    await shell.openExternal(u.toString());
    return result;
  }

  function close() { if (server) server.close(); server = null; }
  return { launch, close, REDIRECT };
}

module.exports = { makeOAuth, REDIRECT };
