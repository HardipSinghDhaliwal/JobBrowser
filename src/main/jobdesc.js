// jobdesc.js — which job description the filler engine may write essays from.
// The current page's own posting text always wins; a saved description (side panel / Autopilot) is used
// only when it was saved for this same page (savedKey === startKey). Otherwise '' beats a wrong job.

const pageKey = (u) => { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/$/, ''); } catch (_) { return String(u || ''); } };

function pickJobDescription({ saved, savedKey, startKey, postingText } = {}) {
  const s = String(saved || '').trim();
  if (s && savedKey && startKey && savedKey === startKey) return s;
  return String(postingText || '').trim();
}

module.exports = { pageKey, pickJobDescription };
