// assistant-context.js — builds what "Talk to Autopilot" already knows about the person, as one
// string for the model: saved profile fields, references, saved answers, job-site account hosts, Autopilot settings, the resume as plain text, today's date.
// Pure (no I/O, no logging). The text goes only to the AI provider the person configured for the assistant.

const { plain } = require('./resume-facts');

const MAX_RESUME = 12000;
// Never included, even as context.
const SECRET = /key|token|secret|ssn|social|password|passwd|pdf|base64|latex|^jobs$|^resume$|dateOfBirth|driversLicense|^instructions$|^baseResumeTex$|^resumeSource$|routing|bankAcc|cardNum|accountNum/i;

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

// Readable resume text (LaTeX unwrapped), capped at `max` characters.
function resumeText(tex, max = MAX_RESUME) {
  const s = String(tex || '');
  const text = /\\(begin|[a-zA-Z]+\{)/.test(s) ? plain(s).join('\n') : s.replace(/\r/g, '').trim();
  return text.length > max ? text.slice(0, max) + '\n[…cut]' : text;
}

const MAX_TOTAL = 20000;
const BLOB = /^(pdf|jobs|resume|baseResume|resumeSource|resumeTexHash|tailoredHistory|usageLog|instructions|last[A-Z]|saved(Job|Cover|Tailor|Recipient)|tailor|compileCache|jobQueue|jobScan|autopilot(State|Log)|sync|secure|pending|smartApply|usage|gmail|answerBank|references)/i;
const cut = (v, n) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const flat = (o, max) => {   // scalar fields only, secrets and blobs left out, long strings cut
  const out = {};
  for (const [k, v] of Object.entries(o || {})) {
    if (SECRET.test(k) || BLOB.test(k) || empty(v) || (typeof v === 'object' && !Array.isArray(v))) continue;
    out[k] = typeof v === 'string' ? cut(v, max) : Array.isArray(v) ? v.filter(x => typeof x !== 'object').join(', ') : v;
  }
  return out;
};
// "Q: … / A: …" blocks → "Q: … → A: …" lines, each answer cut.
function answerLines(bank, max = 400) {
  const t = String(bank || '').replace(/\r/g, '');
  return t.split(/\n\s*\n/).map(b => {
    const q = (/^\s*Q:\s*([\s\S]*?)(?=^\s*A:|$)/m.exec(b) || [])[1], a = (/^\s*A:\s*([\s\S]*)$/m.exec(b) || [])[1];
    return q && a ? `- Q: ${cut(q, 200)} → A: ${cut(a, max)}` : (b.trim() ? `- ${cut(b, max)}` : '');
  }).filter(Boolean).join('\n');
}
const refLines = (refs) => (Array.isArray(refs) ? refs : []).filter(r => r && r.name)
  .map((r, i) => `Reference ${i + 1}: ${cut(r.name, 80)} | ${cut(r.title, 80)} at ${cut(r.company, 80)} | ${cut(r.phone, 40)} | ${cut(r.email, 80)} | ${cut(r.relationship, 80)}`).join('\n');

// profile: saved profile object; autopilot: { field: value } Autopilot settings; resume: LaTeX or plain
// text; sites: { host: { email, created, at } } job-site accounts (host names only, never the password); now: Date.
function buildContext({ profile = {}, autopilot = {}, resume = '', sites = {}, now = new Date() } = {}) {
  const p = flat(profile, 400);
  delete p.resumeFacts;
  const a = flat(autopilot, 300);
  const r = resumeText(resume) || '';
  const facts = String(profile.resumeFacts || '').slice(0, 3000);
  const refs = refLines(profile.references);
  const answers = answerLines(profile.answerBank);
  const hosts = Object.keys(sites || {}).slice(0, 100);
  const tags = [
    ['today', now.toISOString().slice(0, 10)],
    ['profile', JSON.stringify(p)],
    ['references', refs],
    ['saved_answers', answers],
    ['settings', JSON.stringify(a)],
    ['job_site_accounts', hosts.map(h => `${h}${sites[h] && sites[h].created ? ' (account created by Autopilot)' : ''}`).join(', ')],
    ['resume', [r, facts].filter(Boolean).join('\n')],
  ];
  let out = tags.map(([t, v]) => `<${t}>${v}</${t}>`);
  // Over budget: cut the biggest section(s) (answers, then resume) rather than drop any.
  for (const i of [3, 6]) {
    const over = out.join('\n').length - MAX_TOTAL;
    if (over <= 0) break;
    const v = tags[i][1];
    tags[i][1] = v.slice(0, Math.max(500, v.length - over)) + '\n[…cut]';
    out = tags.map(([t, x]) => `<${t}>${x}</${t}>`);
  }
  return out.join('\n');
}

module.exports = { buildContext, resumeText, MAX_RESUME, MAX_TOTAL };
