// assistant-context.js — builds what "Talk to Autopilot" already knows about the person, as one
// string for the model: saved profile fields, Autopilot settings, the resume as plain text, today's date.
// Pure (no I/O, no logging). The text goes only to the AI provider the person configured for the assistant.

const { plain } = require('./resume-facts');

const MAX_RESUME = 12000;
// Never included, even as context.
const SECRET = /key|token|secret|ssn|social|password|passwd|pdf|base64|latex|^jobs$|^resume$|dateOfBirth|driversLicense|^answerBank$|^instructions$|^baseResumeTex$|^resumeSource$/i;

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

// Readable resume text (LaTeX unwrapped), capped at `max` characters.
function resumeText(tex, max = MAX_RESUME) {
  const s = String(tex || '');
  const text = /\\(begin|[a-zA-Z]+\{)/.test(s) ? plain(s).join('\n') : s.replace(/\r/g, '').trim();
  return text.length > max ? text.slice(0, max) + '\n[…cut]' : text;
}

// profile: saved profile object; autopilot: { field: value } already mapped for the assistant;
// resume: LaTeX or plain text; now: Date.
function buildContext({ profile = {}, autopilot = {}, resume = '', now = new Date() } = {}) {
  const p = {};
  for (const [k, v] of Object.entries(profile)) {
    if (SECRET.test(k) || k === 'resumeFacts' || empty(v) || typeof v === 'object') continue;
    p[k] = typeof v === 'string' ? v.slice(0, 300) : v;
  }
  const a = {};
  for (const [k, v] of Object.entries(autopilot)) if (!empty(v)) a[k] = v;
  const r = resumeText(resume) || '';
  const facts = String(profile.resumeFacts || '').slice(0, 3000);
  const today = now.toISOString().slice(0, 10);
  return [
    `<today>${today}</today>`,
    `<profile>${JSON.stringify(p)}</profile>`,
    `<settings>${JSON.stringify(a)}</settings>`,
    `<resume>${[r, facts].filter(Boolean).join('\n')}</resume>`,
  ].join('\n');
}

module.exports = { buildContext, resumeText, MAX_RESUME };
