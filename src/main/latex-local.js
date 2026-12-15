// latex-local.js — LaTeX compiles run on this machine (tectonic), never online.
//
// The extension compiles by POSTing to texlive.net (latexcgi) and falling back
// to latexonline.cc. JobBrowser hands its worker a fetch that answers those two
// URLs itself: the source is compiled locally and the reply looks like the
// service's (a PDF, or the TeX log as text), so the extension's own
// diagnosis keeps working. The resume never leaves the machine.
//
//   localLatexFetch(fetch) → a fetch that compiles LaTeX locally and passes
//                            every other request to `fetch`
//   compileLocal(tex)      → { pdf: Buffer } or { log: string }
//
// Needs tectonic (`brew install tectonic`). It downloads TeX packages it has
// not cached yet; nothing of the document is sent.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const BINS = ['/opt/homebrew/bin/tectonic', '/usr/local/bin/tectonic', '/usr/bin/tectonic'];
const tectonic = () => BINS.find((b) => fs.existsSync(b)) || null;

// pdfTeX-only primitives that XeTeX (tectonic's engine) rejects; XeTeX writes
// Unicode text on its own, so ATS extraction stays clean without them.
function forXetex(tex) {
  return tex
    .replace(/^[ \t]*\\input\{glyphtounicode\}.*$/gm, '% \\input{glyphtounicode}: pdfTeX only')
    .replace(/^[ \t]*\\pdfgentounicode\s*=\s*1.*$/gm, '% \\pdfgentounicode=1: pdfTeX only');
}

function compileLocal(tex) {
  const bin = tectonic();
  if (!bin) return Promise.resolve({ log: '! LaTeX compiler not installed. JobBrowser compiles resumes locally with tectonic: run `brew install tectonic`.' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jb-latex-'));
  fs.writeFileSync(path.join(dir, 'document.tex'), forXetex(String(tex)));
  return new Promise((resolve) => {
    execFile(bin, ['-X', 'compile', 'document.tex'], { cwd: dir, timeout: 180000, maxBuffer: 1 << 24 }, (err, stdout, stderr) => {
      const pdfPath = path.join(dir, 'document.pdf');
      const out = !err && fs.existsSync(pdfPath) ? { pdf: fs.readFileSync(pdfPath) } : { log: String(stderr || stdout || (err && err.message) || 'tectonic failed') };
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(out);
    });
  });
}

// The LaTeX source in a request to either service, or null when it is not one.
function latexSource(url, init) {
  let u;
  try { u = new URL(typeof url === 'string' ? url : url.url); } catch (_) { return null; }
  if (u.hostname === 'texlive.net' && u.pathname.startsWith('/cgi-bin/latexcgi')) {
    const body = init && init.body;
    return body && typeof body.get === 'function' ? String(body.get('filecontents[]') || '') : '';
  }
  if (u.hostname === 'latexonline.cc' && u.pathname.startsWith('/compile')) return u.searchParams.get('text') || '';
  return null;
}

function localLatexFetch(realFetch) {
  return async (url, init) => {
    const tex = latexSource(url, init);
    if (tex === null) return realFetch(url, init);
    if (!tex.trim()) return new Response('! No LaTeX source.', { status: 400, headers: { 'content-type': 'text/plain' } });
    const r = await compileLocal(tex);
    return r.pdf
      ? new Response(r.pdf, { status: 200, headers: { 'content-type': 'application/pdf' } })
      : new Response(r.log, { status: 200, headers: { 'content-type': 'text/plain' } });
  };
}

module.exports = { localLatexFetch, compileLocal, latexSource, forXetex };
