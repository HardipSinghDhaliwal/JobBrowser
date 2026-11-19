// protocol.js — jb:// serves the app's own pages; it exists only in the
// extension session, so job sites can never load it.
//
//   jb://ext/<path>   the extension, as copied into vendor/extension
//   jb://app/<path>   JobBrowser's own UI (src/ui)
//
// Extension HTML pages get two scripts first in <head>: the manifest
// (jb://app/ext-manifest.js) and chrome-bridge.js, which gives the page its
// `chrome` object. Every page is served with a Content-Security-Policy that
// allows scripts from jb:// only (no inline script, no eval, no remote code).

const fs = require('fs');
const path = require('path');
const { protocol } = require('electron');

const SCHEME = 'jb';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.pdf': 'application/pdf', '.map': 'application/json', '.txt': 'text/plain', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream' };
const CSP = "default-src 'self' jb:; script-src jb:; style-src jb: 'unsafe-inline' https://fonts.googleapis.com; font-src jb: data: https://fonts.gstatic.com; "
  + "img-src jb: data: blob: https:; connect-src jb: https: data: blob:; worker-src jb: blob:; frame-src jb: blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'";

function registerPrivileged() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
}

function inside(root, rel) {
  const p = path.normalize(path.join(root, decodeURIComponent(rel)));
  return p === root || p.startsWith(root + path.sep) ? p : null;
}

function serveOn(ses, { extRoot, uiRoot }) {
  const manifestJs = () => `window.__jbManifest = ${fs.readFileSync(path.join(extRoot, 'manifest.json'), 'utf8')};`;
  ses.protocol.handle(SCHEME, async (req) => {
    const u = new URL(req.url);
    const root = u.host === 'ext' ? extRoot : u.host === 'app' ? uiRoot : null;
    if (!root) return new Response('not found', { status: 404 });
    if (u.host === 'app' && u.pathname === '/ext-manifest.js') {
      return new Response(manifestJs(), { headers: { 'content-type': 'text/javascript' } });
    }
    const file = inside(root, u.pathname.replace(/^\/+/, '') || 'index.html');
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response('not found', { status: 404 });
    const ext = path.extname(file).toLowerCase();
    const headers = { 'content-type': TYPES[ext] || 'application/octet-stream', 'x-content-type-options': 'nosniff' };
    if (ext === '.html') {
      headers['content-security-policy'] = CSP;
      let html = fs.readFileSync(file, 'utf8');
      if (u.host === 'ext') {
        const inject = '<script src="jb://app/ext-manifest.js"></script><script src="jb://app/chrome-bridge.js"></script>';
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + inject) : inject + html;
      }
      return new Response(html, { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
    }
    return new Response(fs.readFileSync(file), { headers });
  });
}

module.exports = { registerPrivileged, serveOn, SCHEME };
