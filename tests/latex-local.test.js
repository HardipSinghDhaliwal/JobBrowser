const test = require('node:test');
const assert = require('node:assert');
const { localLatexFetch, latexSource, forXetex } = require('../src/main/latex-local');

const form = (tex) => { const f = new FormData(); f.append('filecontents[]', tex); f.append('engine', 'pdflatex'); return f; };

test('texlive.net and latexonline.cc requests are recognised, others are not', () => {
  assert.equal(latexSource('https://texlive.net/cgi-bin/latexcgi', { body: form('\\x') }), '\\x');
  assert.equal(latexSource('https://latexonline.cc/compile?text=' + encodeURIComponent('\\y')), '\\y');
  assert.equal(latexSource('https://api.anthropic.com/v1/messages', {}), null);
  assert.equal(latexSource('not a url'), null);
});

test('LaTeX requests never reach the network', async () => {
  let calls = 0;
  const f = localLatexFetch(async () => { calls++; return new Response('net'); });
  const r = await f('https://texlive.net/cgi-bin/latexcgi', { method: 'POST', body: form('') });
  assert.equal(r.status, 400);
  await f('https://latexonline.cc/compile?text=');
  assert.equal(calls, 0);
});

test('other requests pass through untouched', async () => {
  const f = localLatexFetch(async (u) => new Response('net:' + u));
  assert.equal(await (await f('https://example.com/a')).text(), 'net:https://example.com/a');
});

test('pdfTeX-only glyphtounicode lines are dropped for XeTeX', () => {
  const out = forXetex('\\usepackage{x}\n\\input{glyphtounicode}\n\\pdfgentounicode=1\n\\begin{document}');
  assert.doesNotMatch(out, /^\\input\{glyphtounicode\}/m);
  assert.doesNotMatch(out, /^\\pdfgentounicode/m);
  // an already-guarded block stays balanced
  assert.match(forXetex('\\ifdefined\\pdfgentounicode % c\n\\input{glyphtounicode} % c\n\\pdfgentounicode=1\n\\fi'), /\\ifdefined[^]*\n\\fi$/);
  assert.match(out, /\\usepackage\{x\}/);
});
