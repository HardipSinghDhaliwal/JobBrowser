// autopilot-captcha.js — a job that hit a CAPTCHA waits for the person; the rest of the queue carries on.
//
// hold() marks the job "Needs you: CAPTCHA" (its tab and filled form stay as they are), shows a macOS
// notification (click → the main window, on that tab), and polls the tab every ~2 s for up to ~10 min
// (captcha.js watch). When the CAPTCHA is gone or solved the job's own `resume` is queued; the Autopilot run
// calls drain() between jobs so only one tab is worked at a time. Nothing here touches the CAPTCHA itself.

const { watch } = require('./captcha');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const LABEL = { recaptcha: 'reCAPTCHA', hcaptcha: 'hCaptcha', turnstile: 'Cloudflare check', arkose: 'Arkose puzzle', 'human-check': 'human check' };

function defaultNotify(tabs) {
  const keep = new Set();   // a Notification dropped too early never shows its click
  return ({ title, body, tab }) => {
    const { Notification } = require('electron');
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: false });
    keep.add(n);
    n.on('click', () => { try { if (tabs.win && !tabs.win.isDestroyed()) { if (tabs.win.isMinimized()) tabs.win.restore(); tabs.win.show(); tabs.win.focus(); } if (tabs.get(tab)) tabs.activate(tab); } catch (_) {} keep.delete(n); });
    n.on('close', () => keep.delete(n));
    n.show();
  };
}

function makeHold({ tabs, detector, update, log, push, notify, pause = sleep, intervalMs = 2000, maxMs = 600000 }) {
  const note = notify || defaultNotify(tabs);
  const active = new Map();   // job id → { tab, company, title, kind, cancelled }
  const queue = [];           // solved: [{ id, resume }]
  const tries = new Map();    // job id → how many times it was resumed (a CAPTCHA that keeps coming back goes to the person)

  async function hold(job, kind, resume) {
    if (active.has(job.id)) return;
    if ((tries.get(job.id) || 0) >= 3) { update(job.id, { status: 'needs-you', note: 'The CAPTCHA keeps coming back. Solve it in the tab, then press Submit.' }); return; }
    tries.set(job.id, (tries.get(job.id) || 0) + 1);
    const k = kind || 'human-check', what = LABEL[k] || 'CAPTCHA';
    const h = { id: job.id, tab: job.tab, company: job.company || '', title: job.title || '', kind: k, cancelled: false };
    active.set(job.id, h);
    update(job.id, { status: 'needs-you', note: `Needs you: CAPTCHA (${what}). Solve it in its tab; Autopilot continues by itself.` });
    log(job.id, `CAPTCHA (${what}) in tab ${job.tab}: waiting for you; other jobs carry on`, 'warn');
    try { note({ title: `Autopilot needs you: CAPTCHA on ${h.company || 'a job'} — ${h.title}`, body: 'Click to open its tab. Autopilot continues once it is solved.', tab: job.tab }); } catch (_) {}
    push();
    watch({ check: detector.checker(job.tab), sleep: pause, intervalMs, maxMs, cancelled: () => h.cancelled }).then((r) => {
      active.delete(job.id);
      if (r === 'solved') { log(job.id, 'CAPTCHA done: continuing this job'); queue.push({ id: job.id, resume }); }
      else if (r === 'closed') update(job.id, { status: 'needs-you', note: 'Its tab was closed: run it again.' });
      else if (r === 'timeout') { log(job.id, 'CAPTCHA not solved in 10 minutes', 'warn'); update(job.id, { status: 'needs-you', note: 'CAPTCHA not solved in 10 minutes. Solve it in the tab, then press Submit.' }); }
      push();
    }).catch(() => { active.delete(job.id); });
  }

  // Run the resumes of solved jobs, one at a time.
  async function drain() {
    while (queue.length) {
      const { id, resume } = queue.shift();
      try { await resume(); } catch (e) { update(id, { status: 'needs-you', note: String(e.message || e).slice(0, 200) }); }
    }
  }

  return {
    hold, drain,
    pending: () => active.size + queue.length,
    list: () => [...active.values()].map(({ id, tab, company, title, kind }) => ({ id, tab, company, title, kind })),
    cancelAll() { for (const h of active.values()) h.cancelled = true; active.clear(); queue.length = 0; }
  };
}

module.exports = { makeHold, defaultNotify };
