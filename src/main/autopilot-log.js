// autopilot-log.js — Autopilot's step logs and "why is it stuck" diagnostics, split out of autopilot.js.
//
// makeLog: a capped log per job (saved, encrypted, with the store so a restart still shows why) and a
// short list of recent errors for a problem report. makeDiagnose: the page's own error banners, its
// text and a screenshot, kept with a job that needs the person.

const diag = require('./diag');
const report_ = require('./report');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const RUN = '_run';  // the log of Autopilot itself (searching, counts), not of one job

function makeLog({ store, data, get }) {
  const errors = [];   // recent errors, for a problem report
  // Step logs: a capped ring per job, saved (encrypted, with the store) so a restart still shows why.
  let knownAt = 0, knownVal = {};
  const known = () => { if (Date.now() - knownAt > 30000) { knownVal = diag.knownOf(store.local.get(null), data.local.get(null)); knownAt = Date.now(); } return knownVal; };
  const logs = diag.makeLogs({ cap: 300, keepJobs: 25, known });
  logs.load(get('autopilotJobLogs', []));
  let saveTimer = null;
  const persistLogs = () => { if (saveTimer) return; saveTimer = setTimeout(() => { saveTimer = null; data.local.set({ autopilotJobLogs: logs.dump() }); }, 2000); if (saveTimer.unref) saveTimer.unref(); };
  const log = (id, text, level = '') => { logs.add(id || RUN, text, level); persistLogs(); };
  const fail = (id, e) => { const text = diag.redact(String((e && e.message) || e).slice(0, 300), known()); errors.push({ t: Date.now(), text }); errors.splice(0, errors.length - 20); log(id, 'Error: ' + text, 'bad'); };
  return { logs, known, log, fail, errors, persistLogs };
}

function makeDiagnose({ tabs, fix, logs, log, jobs, update, persistLogs }) {
  // A picture of the tab, 800 px wide, as a base64 JPEG ('' when it can't be taken).
  async function shoot(tabId) {
    const t = tabs.get(tabId);
    if (!t) return '';
    const before = tabs.active;
    try {
      if (before !== tabId) { tabs.activate(tabId); await sleep(250); }
      let img = await t.view.webContents.capturePage();
      if (img.isEmpty()) return '';
      if (img.getSize().width > 800) img = img.resize({ width: 800 });
      return img.toJPEG(70).toString('base64');
    } catch (_) { return ''; }
    finally { if (before !== tabId && before != null && tabs.get(before)) tabs.activate(before); }
  }

  // Why a job needs the person: the page's own error banners, its text and a screenshot, kept with the job.
  async function diagnose(id) {
    const j = jobs().find(x => x.id === id);
    if (!j) return;
    let banners = [], text = '';
    const t = j.tab && tabs.get(j.tab);
    if (t && t.frames) {
      try { const r = await t.frames.evaluate(0, diag.BANNER_SCRIPT); banners = r.banners || []; text = r.text || ''; } catch (_) {}
      if (!text) text = await fix.text(j.tab).catch(() => '');
    }
    const shot = t ? await shoot(j.tab) : '';
    const why = diag.whyStuck({ message: j.runnerMsg || '', note: j.note || '', todo: j.todo || [], banners, pageText: text });
    logs.setExtra(id, { text: String(text).slice(0, report_.TEXT_CAP), shot: shot || (logs.extra(id) || {}).shot || '' });
    log(id, 'Why: ' + why, 'warn');
    update(id, { why });
    persistLogs();
  }
  return { shoot, diagnose };
}

module.exports = { makeLog, makeDiagnose, RUN };
