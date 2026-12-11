// coverletter.js — a cover letter PDF for one job, written from the person's own profile and resume.
// Uses the extension's cover-letter writer (GENERATE_COVER_LETTER: facts only from the profile and resume,
// no invented company facts) and its PDF maker (coverToPdf), both inside the worker. Used when a form
// requires a cover letter FILE and none is attached (runner.js upload step).
//
//   makeCoverLetter({ worker, store, userData }) → { forJob({ title, company, description }) → { file, text } | null }

const fs = require('fs');
const path = require('path');
const { truthProblems } = require('./review-truth');

const safe = (s) => String(s || 'job').replace(/[^\w.-]+/g, '_').slice(0, 60);

function makeCoverLetter({ worker, store, userData }) {
  async function forJob(job) {
    const r = await worker.request({ type: 'GENERATE_COVER_LETTER', profile: store.local.get(null), style: 'A',
      jobDescription: `${job.title || ''}${job.company ? ' at ' + job.company : ''}\n\n${job.description || ''}`.slice(0, 8000) }).catch(() => null);
    if (!r || !r.text || r.error) return null;
    if (truthProblems({ label: 'Cover letter', value: r.text, job: { company: job.company, title: job.title } }).length) return null;   // names another company or role: not used
    const pdf = worker.ctx && typeof worker.ctx.coverToPdf === 'function' ? worker.ctx.coverToPdf(r.text) : null;
    if (!pdf) return null;
    const dir = path.join(userData, 'uploads', 'cover-letters');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const name = String(store.local.get('fullName').fullName || 'Cover').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_');
    const file = path.join(dir, `${name}_CoverLetter_${safe(job.company)}.pdf`);
    fs.writeFileSync(file, Buffer.from(pdf, 'latin1'), { mode: 0o600 });
    return { file, text: r.text };
  }
  return { forJob };
}

module.exports = { makeCoverLetter };
