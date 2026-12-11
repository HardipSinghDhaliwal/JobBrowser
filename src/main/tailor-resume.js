// tailor-resume.js — a resume tailored to one job, from the person's OWN saved LaTeX resume.
//
// Nothing is written or invented: the job's words decide the ORDER of what the resume already says
//   - bullets inside each job / project (most relevant first)
//   - the items of each skills line, and the skills lines themselves, and a "core competencies" row
// and, when the PDF runs past two pages, the least relevant bullets are dropped (never the last bullet of
// a job, never from the current job) until it fits. With the tailorWithAI setting the extension's own
// tailoring (GENERATE_TAILORED_RESUME, which has strict no-invention rules) is tried first.
// The pure parts (keywords, reorder, trimCandidates) are tested; forJob compiles through the worker.
//
//   makeTailor({ worker, store, userData }) → { forJob(job, { ai }) → path of a PDF, or null (use the saved resume) }

const fs = require('fs');
const path = require('path');

const STOP = new Set(('a an and are as at be by for from has have in into is it its of on or our that the their this to we will with you your who what when where which while within without ' +
  'about across all also any can more most other over per such than them then these they those through up us use used using very was were work working able ability experience experienced ' +
  'role team company job position candidate required requirements responsibilities preferred plus including etc').split(/\s+/));

// Words of a text that can match: lowercase terms like "active directory" are covered by the single words plus bigrams.
const tokens = (s) => String(s || '').toLowerCase().replace(/\\[a-z]+\*?/g, ' ').replace(/[^a-z0-9+#./ -]+/g, ' ').split(/\s+/).map(w => w.replace(/^[.\-/]+|[.\-/]+$/g, '')).filter(Boolean);

// term → weight, from the job text: how often it appears (log), more for bigrams, none for filler words.
function keywords(jd) {
  const t = tokens(jd), freq = new Map();
  const bump = (k, w) => freq.set(k, (freq.get(k) || 0) + w);
  t.forEach((w, i) => {
    if (w.length < 2 || STOP.has(w) || /^\d+$/.test(w)) return;
    bump(w, 1);
    const n = t[i + 1];
    if (n && !STOP.has(n) && n.length > 1) bump(w + ' ' + n, 1.5);
  });
  const out = new Map();
  for (const [k, n] of freq) out.set(k, 1 + Math.log2(n));
  return out;
}

// How well one piece of resume text matches the job: sum of the weights of the job's terms it contains.
function score(text, kw) {
  const t = tokens(text), set = new Set(t);
  let s = 0;
  for (const w of set) if (kw.has(w)) s += kw.get(w);
  for (let i = 0; i + 1 < t.length; i++) { const b = t[i] + ' ' + t[i + 1]; if (kw.has(b)) s += kw.get(b); }
  return Math.round(s * 100) / 100;
}

const stable = (arr, textOf, kw) => arr.map((x, i) => ({ x, i, s: score(textOf(x), kw) })).sort((a, b) => b.s - a.s || a.i - b.i).map(o => o.x);

// Split on commas that are not inside (), {} or [].
function splitTop(s, sep = ',') {
  const out = []; let depth = 0, cur = '';
  for (const c of s) {
    if ('({['.includes(c)) depth++; else if (')}]'.includes(c)) depth--;
    if (c === sep && depth <= 0) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

const ITEMIZE = /(\\begin\{(itemize|enumerate)\}[^\n]*\n)([\s\S]*?)(\\end\{\2\})/g;
const bulletsOf = (body) => { const c = body.split(/(?=^[ \t]*\\item\b)/m); return /^\s*\\item\b/.test(c[0]) ? ['', ...c] : c; };   // [text before the first item, item, item …]

// Reorder every list's items by relevance (the first chunk, before the first \item, stays put).
function reorderBullets(tex, kw) {
  return tex.replace(ITEMIZE, (_m, open, _env, body, close) => {
    const [head, ...items] = bulletsOf(body);
    if (items.length < 2) return _m;
    const last = items[items.length - 1], tail = /\n\s*$/.test(last) ? '\n' : '';   // keep the newline before \end
    const sorted = stable(items.map(x => x.replace(/\s+$/, '')), x => x, kw);
    return open + head + sorted.join('\n') + tail + close;
  });
}

const SKILL_SECTION = /^\\section\*?\{[^}]*(skill|competenc|technolog|tools|proficienc)[^}]*\}/im;
const SKILL_LINE = /^(\s*\\textbf\{[^}]*:?\}:?\s*)(.+?)(\s*(?:\\\\)?\s*)$/;
const ROW_SEP = /\s*\\quad\s*\\textbullet\s*\\quad\s*|\s+\\textbullet\s+|\s*\\textbar\s*/;

// Inside skills sections: items of each "Label: a, b, c" line, then the lines; and bullet-separated rows.
function reorderSkills(tex, kw) {
  const parts = tex.split(/(?=^\\section)/m);
  return parts.map(p => {
    if (!SKILL_SECTION.test(p)) return p;
    const lines = p.split('\n'), head = lines[0];
    const body = lines.slice(1);
    const labelled = [], out = [];
    for (const l of body) {
      const m = SKILL_LINE.exec(l);
      if (m && /,/.test(m[2])) { labelled.push({ at: out.length, l: m[1] + stable(splitTop(m[2]).map(x => x.trim()).filter(Boolean), x => x, kw).join(', ') + m[3] }); out.push(null); continue; }
      const sep = ROW_SEP.exec(l);
      if (sep && l.split(ROW_SEP).length >= 4 && !/\\item|\\begin|\\end/.test(l)) { out.push(stable(l.trim().split(ROW_SEP), x => x, kw).join(sep[0])); continue; }
      out.push(l);
    }
    const order = stable(labelled, x => x.l, kw);
    labelled.forEach((slot, i) => { out[slot.at] = order[i].l; });
    return [head, ...out].join('\n');
  }).join('');
}

const reorder = (tex, jd) => { const kw = keywords(jd); return kw.size ? reorderSkills(reorderBullets(tex, kw), kw) : tex; };

// Bullets that can go, least relevant first: { start, end, score } spans in `tex`. Never the first list (the current job),
// never a list's last remaining bullet.
function trimCandidates(tex, jd) {
  const kw = keywords(jd), out = [];
  let n = 0;
  tex.replace(ITEMIZE, (m, open, _env, body, _close, at) => {
    if (n++ === 0) return m;
    const [head, ...items] = bulletsOf(body);
    if (items.length < 2) return m;
    let pos = at + open.length + head.length;
    items.forEach((it, i) => { out.push({ start: pos, end: pos + it.length, score: score(it, kw), order: i, list: n, last: i === items.length - 1 }); pos += it.length; });
    return m;
  });
  const left = new Map();   // bullets left per list, so one list is never emptied
  for (const c of out) left.set(c.list, (left.get(c.list) || 0) + 1);
  return out.sort((a, b) => a.score - b.score || b.order - a.order).filter(c => { const n2 = left.get(c.list); if (n2 > 1) { left.set(c.list, n2 - 1); return true; } return false; });
}

function dropSpans(tex, spans) {
  let out = tex;
  for (const c of [...spans].sort((a, b) => b.start - a.start)) out = out.slice(0, c.start) + out.slice(c.end);
  return out;
}

// Page count of a compiled PDF (base64): the /Count of the page tree, or the number of /Type /Page objects; null when unreadable.
function pagesOf(pdfBase64) {
  const s = Buffer.from(String(pdfBase64 || ''), 'base64').toString('latin1');
  const counts = [...s.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map(m => Number(m[1] || m[2]));
  if (counts.length) return Math.max(...counts);
  const n = (s.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
  return n || null;
}

const safe = (s) => String(s || 'job').replace(/[^\w.-]+/g, '_').slice(0, 60);

function makeTailor({ worker, store, userData, maxPages = 2 }) {
  async function compile(tex) {
    const r = await worker.request({ type: 'ATS_TEXT_CHECK', source: tex }).catch(() => null);
    if (r && r.pdfBase64) return { pdf: r.pdfBase64, pages: r.pages || pagesOf(r.pdfBase64) };
    const c = await worker.request({ type: 'COMPILE_LATEX', source: tex }).catch(() => null);
    if (c && c.pdfBase64) return { pdf: c.pdfBase64, pages: pagesOf(c.pdfBase64) };
    return null;
  }

  async function forJob(job, { ai = false, log = () => {} } = {}) {
    const all = store.local.get(['baseResumeTex', 'resumeSource']);
    const base = String(all.baseResumeTex || '').trim();
    const jd = `${job.title || ''}\n${job.description || ''}`;
    if (!base || !/\\begin\{document\}/.test(base) || jd.trim().length < 80) return null;
    let tex = null;
    if (ai) {
      const r = await worker.request({ type: 'GENERATE_TAILORED_RESUME', profile: store.local.get(null), jobDescription: jd, format: 'latex' }).catch(() => null);
      if (r && r.text && /\\begin\{document\}/.test(r.text)) { tex = r.text; log('Resume: tailored with AI'); }
    }
    if (!tex) { tex = reorder(base, jd); log('Resume: reordered for this job (nothing added)'); }
    let built = await compile(tex);
    if (!built && tex !== base) { tex = reorder(base, jd); built = await compile(tex); }
    if (!built) return null;
    for (let round = 0; built.pages && built.pages > maxPages && round < 6; round++) {
      const cand = trimCandidates(tex, jd);
      if (!cand.length) break;
      tex = dropSpans(tex, cand.slice(0, Math.max(1, Math.ceil(cand.length / 4))));
      built = await compile(tex) || built;
      log(`Resume: trimmed to ${built.pages || '?'} page${built.pages === 1 ? '' : 's'}`);
    }
    if (built.pages && built.pages > maxPages) { log(`Resume: still ${built.pages} pages; using your saved resume`); return null; }
    const dir = path.join(userData, 'uploads', 'tailored');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = String(store.local.get('fullName').fullName || 'Resume').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_');
    const file = path.join(dir, `${name}_Resume_${safe(job.company)}.pdf`);
    fs.writeFileSync(file, Buffer.from(built.pdf, 'base64'), { mode: 0o600 });
    return file;
  }
  return { forJob };
}

module.exports = { makeTailor, keywords, score, reorder, reorderBullets, reorderSkills, trimCandidates, dropSpans, pagesOf, splitTop };
