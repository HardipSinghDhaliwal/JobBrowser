// captcha.js — one place that knows what a CAPTCHA / "prove you are human" check looks like, and when it is gone.
//
// JobBrowser never solves, clicks or works around these checks: this only SEES them, so the person
// can be told which tab needs them and the job can carry on by itself once they have done it.
//
//   classify(snap)   pure: a page snapshot → { kind, blocking, solved }
//   SNAP_SCRIPT      the in-page script that builds one frame's snapshot
//   detectFrames(fm) every frame of a tab → the merged classification (+ url)
//   makeDetector     detect(tabId) → { kind, tab, blocking, solved } | null, and watchTab(...) for polling
//   watch(...)       pure poll loop: checks every ~2 s (up to ~10 min) until solved, gone, closed or timed out

const FRAME_KINDS = [
  ['recaptcha', /google\.com\/recaptcha\/(api2|enterprise)\/(anchor|bframe)/i],
  ['hcaptcha', /hcaptcha\.com/i],
  ['turnstile', /challenges\.cloudflare\.com/i],
  ['arkose', /arkoselabs\.com|funcaptcha/i]
];
const TEXT = /verify (that )?you are (a )?human|i'?m not a robot|i am not a robot|prove you('| a)re (a )?human|are you a robot/i;
const PASSED = /\bsuccess!?|you are verified|verification complete/i;
const INVISIBLE = /size=invisible/i;

// snap = { url, text, frames: [{ url, w, h, visible }], frameTexts: [{ url, text }], tokens: [{ name, value }] }
function classify(snap) {
  const s = snap || {};
  let kind = null;
  for (const f of s.frames || []) {
    const hit = FRAME_KINDS.find(([, re]) => re.test(f.url || ''));
    // The invisible kind keeps a frame too (hidden, tiny, or size=invisible): not something the person must do.
    if (!hit || INVISIBLE.test(f.url) || !f.visible || f.w < 60 || f.h < 40) continue;
    kind = hit[0];
    break;
  }
  if (!kind && TEXT.test(s.text || '')) kind = 'human-check';
  if (!kind) return { kind: null, blocking: false, solved: false };
  const token = (s.tokens || []).some(t => t.value && String(t.value).length > 20);
  const passed = kind === 'turnstile' && (s.frameTexts || []).some(f => /challenges\.cloudflare\.com/i.test(f.url) && PASSED.test(f.text || ''));
  const solved = token || passed;
  return { kind, blocking: !solved, solved };
}

const SNAP_SCRIPT = `(() => {
  const q = (s) => [...document.querySelectorAll(s)];
  const frames = q('iframe').map(f => { const r = f.getBoundingClientRect(), c = getComputedStyle(f);
    return { url: f.src || '', w: r.width, h: r.height, visible: c.visibility !== 'hidden' && c.display !== 'none' && c.opacity !== '0' }; });
  const tokens = q('[name=g-recaptcha-response],[name=h-captcha-response],[name=cf-turnstile-response],[name=fc-token],[name=arkose-token]').map(e => ({ name: e.name, value: e.value || '' }));
  return { url: location.href, text: document.body ? document.body.innerText.slice(0, 6000) : '', frames, tokens };
})()`;

// Every frame of a tab (fm = its FrameManager), merged into one snapshot and classified.
async function detectFrames(fm) {
  const merged = { url: '', text: '', frames: [], frameTexts: [], tokens: [] };
  for (const f of await fm.frames()) {
    if (!/^https?:/.test(f.url)) continue;
    let s;
    try { s = await fm.evaluate(f.frameId, SNAP_SCRIPT, { gesture: false }); } catch (_) { continue; }
    if (f.frameId === 0) { merged.url = s.url; }
    if (/challenges\.cloudflare\.com/i.test(f.url)) merged.frameTexts.push({ url: f.url, text: s.text });
    else merged.text += '\n' + s.text;
    merged.frames.push(...s.frames);
    merged.tokens.push(...s.tokens);
  }
  return { ...classify(merged), url: merged.url };
}

// check() → { blocking, solved, closed? }. Solved when the check says so, or it was clear for `clearNeeded` polls in a row.
async function watch({ check, sleep, now = Date.now, intervalMs = 2000, maxMs = 600000, cancelled = () => false, clearNeeded = 2 }) {
  const t0 = now();
  let clear = 0;
  for (;;) {
    if (cancelled()) return 'cancelled';
    let s;
    try { s = await check(); } catch (_) { s = null; }
    if (s && s.closed) return 'closed';
    if (s) {
      if (s.solved) return 'solved';
      clear = s.blocking ? 0 : clear + 1;
      if (clear >= clearNeeded) return 'solved';
    }
    if (now() - t0 >= maxMs) return 'timeout';
    await sleep(intervalMs);
  }
}

function makeDetector({ tabs }) {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const frames = (id) => { const t = tabs.get(id); return t && t.frames ? t.frames : null; };
  async function detect(tab) {
    const fm = frames(tab);
    if (!fm) return null;
    const r = await detectFrames(fm).catch(() => null);
    return r && r.kind ? { kind: r.kind, tab, blocking: r.blocking, solved: r.solved } : null;
  }
  // check() for one tab: solved when the frames say so or the page moved on; `extra()` (optional) is the caller's own
  // "still see a CAPTCHA" scan for kinds the frames do not show.
  function checker(tab, extra) {
    let start = '';
    return async () => {
      const fm = frames(tab);
      if (!fm) return { closed: true };
      const r = await detectFrames(fm);
      if (!start) start = r.url;
      const more = extra ? await extra().catch(() => false) : false;
      if (r.solved) return { solved: true };
      if (r.url && start && r.url !== start) return { solved: true };
      return { blocking: !!(r.blocking || more) };
    };
  }
  const watchTab = (tab, { extra, cancelled, intervalMs, maxMs, pause = sleep } = {}) => watch({ check: checker(tab, extra), sleep: pause, cancelled, intervalMs, maxMs });
  return { detect, checker, watchTab };
}

module.exports = { classify, SNAP_SCRIPT, detectFrames, makeDetector, watch };
