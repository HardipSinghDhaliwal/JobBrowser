// opentime.js — the text screen for jobs found on LinkedIn and Indeed. Their search results carry no
// posting text, so screen.js (which finder.fits runs for the hiring boards) can't judge them until the
// job's own tab is open. This reads the posting from that tab and runs the same screen().

const { screen } = require('./screen');

const CAP = 12000;
const between = (text, start, end) => {
  const m = start.exec(text); if (!m) return '';
  const rest = text.slice(m.index + m[0].length), e = end.exec(rest);
  return (e ? rest.slice(0, e.index) : rest).trim();
};
const END = { linkedin: /\n\s*(Show more|Set alert|About the company|Meet the hiring team|Company photos|Similar jobs|People also viewed)\b/i,
  indeed: /\n\s*(Report job|Hiring Insights|Get job updates|Apply now|Job activity|Be careful)\b/i };
const START = { linkedin: /\bAbout the job\b/i, indeed: /\b(Full Job Description|Job description)\b/i };

// The posting's own section when the page has one, else the page text.
function postingText(site, page) {
  const text = String(page || '');
  const part = START[site] ? between(text, START[site], END[site]) : '';
  return (part.length >= 80 ? part : text).slice(0, CAP);
}

// → { ok, reasons, text }. `read(tab)` returns the tab's page text; `sleep` is injectable for tests.
async function openScreen({ read, sleep = (ms) => new Promise(r => setTimeout(r, ms)) }, job, tab, prefs) {
  let page = '';
  for (let i = 0; i < 4; i++) { await sleep(i ? 1500 : 2500); page = await read(tab).catch(() => ''); if (String(page).length > 400) break; }
  const text = postingText(job.ats, page);
  if (!text) return { ok: true, reasons: [], text: '' };   // nothing readable: let the filler decide
  const r = screen(job, text, prefs);
  return { ok: r.ok, reasons: r.reasons, text };
}

module.exports = { openScreen, postingText };
