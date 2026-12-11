// pageerrors.js — what a page says when Next is refused, for the Apply runner.
//
//   readErrors(host, fm)   the page's visible error messages, every frame:
//                          the engine's scan, diag.js's banner reader, and the
//                          "Error-<label>" lines Workday lists (no cap)
//   stepMark(fm)           "current step 3 of 6", when the page says so
//   stuckMessage(res)      the hand-over message after the fix-and-retry loop
//
// The loop itself (map errors to fields, re-fill, press Next again, at most
// two rounds) is the engine's JafFill.advance; this file feeds it.

const { BANNER_SCRIPT, bannersFromText, whyStuck } = require('./diag');

async function readErrors(host, fm) {
  const lines = [];
  try { lines.push(...(await host.scan()).signals.errors); } catch (_) { /* mid-navigation */ }
  try {
    const r = await fm.evaluate(0, BANNER_SCRIPT);
    lines.push(...(r.banners || []));
    for (const l of String(r.text || '').split('\n')) lines.push(...bannersFromText(l));
  } catch (_) { /* mid-navigation */ }
  return { lines: [...new Set(lines.map(l => String(l).replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 60) };
}

const stepMark = (fm) => fm.evaluate(0, `((document.body && document.body.innerText || '').match(/(?:current step|step)\\s+(\\d+)\\s*(?:of|\\/)\\s*(\\d+)/i) || [])[0] || ''`).catch(() => '');

const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// res: the result of JafFill.advance.
function stuckMessage(res) {
  const base = res.rounds ? `Next did not move to a new page after ${res.rounds} fix attempt${res.rounds > 1 ? 's' : ''}.` : 'Next did not move to a new page.';
  let out = whyStuck({ message: base, banners: res.errors.slice(0, 3) });
  const you = [...new Map(res.needsYou.map(n => [n.label, n])).values()].slice(0, 3);
  if (you.length) out += ` Needs you: ${you.map(n => `${short(n.label, 60)} (${short(n.reason, 60)})`).join('; ')}.`;
  return out;
}

module.exports = { readErrors, stepMark, stuckMessage };
