// autopilot.js — one click: find jobs, fill every application, submit the ready ones.
//
//   Find & Apply   finder.js scans the company hiring boards for new postings
//                  that fit; each one opens in its own tab, the filler (runner)
//                  fills it with this job's description as context, fixups.js
//                  answers what is left and corrects known mistakes, and the
//                  job lands in the list as Ready (nothing left to answer) or
//                  Needs you (with the questions listed).
//   Submit ready   presses Submit on every Ready job; a Greenhouse email code
//                  is read from Gmail (gmailcode.js); a missing answer is fixed
//                  once; a CAPTCHA goes to the person.
//   Auto-submit    (setting) does the second step by itself for Ready jobs.
//   Sources        (setting) which sites to use: the hiring systems' public boards
//                  (finder.js) and, only if switched on, Indeed and LinkedIn (indeed.js,
//                  linkedin.js), which ban automation in their terms.
//
// Everything is kept in the encrypted browser store (browser.bin): settings,
// the job list and the full history of applications, so a restart picks up
// where it left off and nothing is applied to twice. A history table in
// <userData>/history-import.md (| date | company | role | …) and default settings in
// <userData>/autopilot-settings.json are merged once, the first time Autopilot opens.

const fs = require('fs');
const path = require('path');
const { powerSaveBlocker } = require('electron');
const finder = require('./finder');
const answers = require('./answers');
const { makeFixups } = require('./fixups');
const { makeIndeed } = require('./indeed');
const { makeLinkedIn } = require('./linkedin');
const dedupe = require('./dedupe');
const { DEFAULTS, pick: pickKnown, list, appliedPaths, screenPrefs, submitModeOf } = require('./autopilot-settings');
const diag = require('./diag');
const report_ = require('./report');
const { makePageHelper } = require('./pagehelper');
const { makeDetector } = require('./captcha');
const { makeHold } = require('./autopilot-captcha');

const { makeLog, makeDiagnose, RUN } = require('./autopilot-log');
const { makeSubmit } = require('./autopilot-submit');
const { makePrepare } = require('./autopilot-prepare');
const { makeTailor } = require('./tailor-resume');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const KEEP = 400;   // history rows kept in full

const reportEnv = () => { const { app } = require('electron'); return { version: app.getVersion(), os: `${process.platform} ${require('os').release()} (${process.arch})` }; };
const downloads = () => require('electron').app.getPath('downloads');

function makeAutopilot({ tabs, store, data, runner, agent, gmail, userData, report, askClaude }) {
  const call = (name, args) => agent.call(name, args);
  const fix = makeFixups(call);
  const sites = { indeed: makeIndeed(call, fix), linkedin: makeLinkedIn(call, fix) };   // sources searched and applied in a tab
  let st = { status: 'idle', message: '', progress: '' };
  let stopping = false, blocker = null, running = false, paused = false, stopNow = false, pending = null;
  const limits = {};   // sources that hit a daily limit during this run
  let appliedExtra = [], skips = [];   // the applied-list files (loaded once per run); jobs the filters skipped this run

  const get = (k, d) => { const v = data.local.get(k)[k]; return v == null ? d : v; };
  const settings = () => { const raw = get('autopilotSettings', {}); return { ...DEFAULTS, ...raw, submitMode: submitModeOf(raw) }; };
  const jobs = () => get('autopilotJobs', []);
  const history = () => get('autopilotLog', []);
  const saveJobs = (list) => data.local.set({ autopilotJobs: list.slice(-200) });
  const { logs, known, log, fail, errors, persistLogs } = makeLog({ store, data, get });

  // Page helper (pagehelper.js): Claude works pages the filler is stuck on, and answers "Ask about this page".
  const bannersOf = async (tab) => { const t = tab != null ? tabs.get(tab) : tabs.activeJob(); return t && t.frames ? (await t.frames.evaluate(0, diag.BANNER_SCRIPT)).banners || [] : []; };
  const helper = makePageHelper({ call, ask: (r) => (askClaude ? askClaude(r) : Promise.reject(new Error('Claude is not set up.'))), settings, known, log, banners: bannersOf,
    profile: () => answers.values(store.local.get(null), settings()), halt: () => stopNow || stopping });

  const update = (id, patch) => {
    const list = jobs(); const j = list.find(x => x.id === id);
    if (j) Object.assign(j, patch);
    saveJobs(list); push();
    if (j && patch.status) { log(id, `Status: ${patch.status}${patch.note ? ' · ' + patch.note : ''}`, patch.status === 'needs-you' ? 'warn' : ''); if (patch.status === 'needs-you') diagnose(id).catch(() => {}); }
    return j;
  };
  const view = () => ({ ...st, paused, settings: settings(), skips, applied: history().length, profile: answers.values(store.local.get(null), settings()),
    captcha: holds.list(),
    jobs: jobs().map(({ description, ...j }) => ({ ...j, logCount: logs.count(j.id), hasShot: !!(logs.extra(j.id) || {}).shot })) });
  const push = () => report(view());
  const set = (status, message, progress = '') => { st = { status, message, progress }; push(); };
  const detector = makeDetector({ tabs });
  const holds = makeHold({ tabs, detector, update: (...a) => update(...a), log, push });   // a job waiting on a CAPTCHA does not stop the queue

  function logApplied(j) {
    const rows = history();
    rows.push({ company: j.company, title: j.title, url: j.url, ats: j.ats, at: new Date().toISOString() });
    data.local.set({ autopilotLog: rows.slice(-KEEP * 5) });
  }

  function importHistory() {
    if (get('autopilotHistoryImported', false)) return 0;
    const file = path.join(userData, 'history-import.md');
    let n = 0;
    if (fs.existsSync(file)) {
      const rows = history();
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const c = line.split('|').map(s => s.trim());
        if (c.length < 4 || !/^\d{4}-\d\d-\d\d$/.test(c[1])) continue;
        rows.push({ company: c[2], title: c[3].replace(/,.*$/, '').replace(/\s*\(.*$/, ''), url: '', ats: c[4] || '', at: c[1] });
        n++;
      }
      data.local.set({ autopilotLog: rows });
    }
    const sfile = path.join(userData, 'autopilot-settings.json');   // optional one-time defaults
    if (fs.existsSync(sfile)) {
      try { const extra = JSON.parse(fs.readFileSync(sfile, 'utf8')); data.local.set({ autopilotSettings: { ...settings(), ...pickKnown(extra) } }); } catch (_) {}
    }
    data.local.set({ autopilotHistoryImported: true });
    return n;
  }

  function ruleset() {
    const v = answers.values(store.local.get(null), settings());
    return { v, rules: { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) } };
  }

  const { diagnose } = makeDiagnose({ tabs, fix, logs, log, jobs, update: (...a) => update(...a), persistLogs });

  const gateCtl = () => ({ paused, stopNow });
  const { reviewAndMark, submitJob } = makeSubmit({ tabs, call, agent, fix, gmail, sites, detector, holds, jobs, update, log, fail, settings, ruleset, store, logApplied });
  const { prepare } = makePrepare({ tabs, call, agent, fix, runner, sites, helper, detector, holds, store, settings, ruleset, history, applied: () => appliedExtra, limits, update, log, fail, logApplied, reviewAndMark, ctl: gateCtl,
    tailor: runner.worker ? makeTailor({ worker: runner.worker, store, userData }) : null });

  // Pause holds Autopilot between steps (and the filler, via its own pause); Stop now ends the current job.
  async function gate() { while (paused && !stopping) await sleep(300); }

  async function guard(fn) {
    if (running) throw new Error('Autopilot is already running.');
    running = true; stopping = false; paused = false; stopNow = false;
    blocker = powerSaveBlocker.start('prevent-display-sleep');
    try { if (tabs.win && !tabs.win.isDestroyed()) { tabs.win.show(); tabs.win.focus(); } await fn(); }
    catch (e) { fail(RUN, e); set('error', String(e.message || e).slice(0, 300)); }
    finally { holds.cancelAll(); paused = false; if (blocker != null) powerSaveBlocker.stop(blocker); blocker = null; running = false; }
  }

  async function submitReady() {
    const ready = jobs().filter(j => j.status === 'ready');
    let i = 0;
    for (const j of ready) {
      await gate();
      if (stopping) break;
      set('submitting', `Submitting ${++i} of ${ready.length}: ${j.title} at ${j.company}`);
      try { await submitJob(j.id, settings().submitMode === 'review'); } catch (e) { fail(j.id, e); update(j.id, { status: 'needs-you', note: String(e.message || e).slice(0, 200) }); }
      await holds.drain();
      await sleep(4000);
    }
  }

  // Jobs waiting on a CAPTCHA: keep the run alive (and resume each as it is solved) until none is left, Stop, or the 10 min run out.
  async function settleHolds() {
    while (holds.pending() && !stopping) {
      await gate();
      const c = holds.list()[0];
      set('waiting', c ? `Waiting for you: CAPTCHA on ${c.company || 'a job'} — ${c.title} (tab ${c.tab}). Autopilot continues by itself.` : 'Continuing…');
      await holds.drain();
      await sleep(1000);
    }
  }

  return {
    view, push,
    importOnce() { const n = importHistory(); push(); return n; },
    saveSettings(patch) {
      data.local.set({ autopilotSettings: { ...settings(), ...pickKnown(patch) } });
      push();
      return view();
    },
    findAndApply() {
      return guard(async () => {
        importHistory();
        const s = settings();
        log(RUN, 'Find & Apply started');
        set('finding', 'Looking for new jobs on company hiring boards…');
        const on = s.sources.split(',').map(x => x.trim()).filter(x => finder.SOURCES.includes(x));
        appliedExtra = dedupe.loadApplied(appliedPaths(s.appliedFiles));   // read once per run
        if (appliedExtra.length) log(RUN, `Applied-list files: ${appliedExtra.length} earlier applications`);
        const cfg = { ...screenPrefs(s), remoteOk: s.remoteOk, areas: list(s.areas),
          sources: on.filter(x => !sites[x]), boards: s.boards.split(/[\s,]+/).filter(x => /^(greenhouse|lever|ashby|workable|smartrecruiters):\S+$/.test(x)) };
        const known = [...history(), ...appliedExtra, ...jobs().filter(j => j.status !== 'skipped')];
        const found = cfg.sources.length ? await finder.scan(cfg, known, fetch, (d, n) => set('finding', 'Looking for new jobs on company hiring boards…', n > 1 ? `${d}/${n} boards` : 'startups…'))
          : { jobs: [], seen: 0 };
        skips = found.skipList || [];
        const why = Object.entries(found.skipped || {}).map(([k, n]) => `${k} ${n}`).join(', ');
        if (why) log(RUN, 'Skipped by filters: ' + why);
        for (const x of skips.slice(0, 40)) log(RUN, `Skipped ${x.title} at ${x.company}: ${x.reasons.join('; ')}`);
        push();
        for (const k of Object.keys(limits)) delete limits[k];
        const siteOn = on.filter(x => sites[x]);
        if (siteOn.length && !stopping) {
          const work = Number((/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' })) || [])[1]);
          for (const name of siteOn) {
            if (stopping) break;
            const r = await sites[name].search(cfg, work, (p) => set('finding', 'Searching ' + name + '…', p));
            for (const j of r.jobs) if (!known.some(h => finder.sameJob(h, j)) && !found.jobs.some(o => o.id === j.id)) found.jobs.push(j);
            found.seen += r.jobs.length;
            log(RUN, `${name}: ${r.jobs.length} postings${r.blocked ? ' (verification check; stopped searching there)' : ''}`);
            if (r.blocked) set('finding', `${name} asked for a verification check; it stopped searching there.`);
          }
          await call('close_tab', { tab: work }).catch(() => {});
        }
        // Mix the sources so one site doesn't fill the whole batch.
        const bySrc = {};
        for (const j of found.jobs) (bySrc[j.ats] = bySrc[j.ats] || []).push(j);
        log(RUN, `Boards: ${found.jobs.length} new of ${found.seen} open postings`);
        const mixed = [];
        for (let i = 0; mixed.length < found.jobs.length; i++) for (const k of Object.keys(bySrc)) if (bySrc[k][i]) mixed.push(bySrc[k][i]);
        const fresh = mixed.slice(0, Math.max(1, s.batchSize));
        saveJobs([...jobs().filter(j => !['skipped', 'submitted'].includes(j.status) || Date.now() - Date.parse(j.at || 0) < 864e5),
          ...fresh.map(j => ({ ...j, status: 'queued', description: (j.description || '').slice(0, 4000) }))]);
        let i = 0;
        for (const j of jobs().filter(x => x.status === 'queued')) {
          await gate();
          if (stopping) break;
          if (limits[j.ats]) { update(j.id, { status: 'skipped', note: `${j.ats} daily limit reached; it will be tried next run.` }); continue; }
          set('filling', `Filling ${++i} of ${fresh.length}: ${j.title}${j.company ? ' at ' + j.company : ''}`);
          try { await prepare(j); } catch (e) { fail(j.id, e); update(j.id, { status: 'needs-you', note: String(e.message || e).slice(0, 200) }); }
          await holds.drain();
        }
        if (s.submitMode !== 'stop' && !stopping) await submitReady();
        await settleHolds();
        if (s.submitMode !== 'stop' && !stopping && jobs().some(x => x.status === 'ready')) { await submitReady(); await settleHolds(); }
        const all = jobs();
        set(stopping ? 'stopped' : 'done', `Found ${found.jobs.length} new (of ${found.seen} open postings). Ready ${all.filter(j => j.status === 'ready').length} · Needs you ${all.filter(j => j.status === 'needs-you').length} · Submitted ${all.filter(j => j.status === 'submitted').length}.${skips.length ? ` Skipped by filters: ${skips.length}${found.skipList && found.skipList.length >= 60 ? '+' : ''}.` : ''}`);
      });
    },
    submitReady() { return guard(async () => { await submitReady(); await settleHolds(); set('done', 'Submitted the ready applications.'); }); },
    submitOne(id) { return guard(async () => { await submitJob(id); await settleHolds(); set('done', ''); }); },
    skip(id) { const j = update(id, { status: 'skipped', note: 'Skipped by you.' }); if (j && j.tab && tabs.get(j.tab)) tabs.close(j.tab); return view(); },
    markDone(id) { const j = jobs().find(x => x.id === id); if (j) { update(id, { status: 'submitted', at: new Date().toISOString() }); logApplied(j); } return view(); },
    open(id) { const j = jobs().find(x => x.id === id); if (j && j.tab && tabs.get(j.tab)) { if (tabs.win && !tabs.win.isDestroyed()) { tabs.win.show(); tabs.win.focus(); } tabs.activate(j.tab); } else if (j) tabs.create(j.applyUrl); return view(); },
    stop() { stopping = true; paused = false; set('stopped', 'Stopping after this application…'); return view(); },
    // Interrupts the application being filled and hands it over as Needs you. A Submit in flight is never cut off.
    stopNow() { stopping = true; stopNow = true; paused = false; runner.stop(); log(RUN, 'Stop now pressed'); set('stopped', 'Stopping now…'); return view(); },
    pause() { if (running && !stopping) { paused = true; log(RUN, 'Paused'); st = { ...st, message: 'Paused. Press Resume to continue.' }; push(); } return view(); },
    resume() { if (paused) { paused = false; log(RUN, 'Resumed'); push(); } return view(); },
    // Ask about this page: the answer, and whether "Try it" (tryPage) has concrete steps to run.
    async askPage(id, question) {
      const j = id ? jobs().find(x => x.id === id) : null;
      const busy = running && !paused;   // a live snapshot would switch tabs under the filler: use what was kept
      const live = !busy && !(id && !(j && j.tab && tabs.get(j.tab)));
      const e = (id && logs.extra(id)) || {};
      return helper.askAbout({ tab: j ? j.tab : undefined, live, job: j || {}, why: j ? j.why || j.note || '' : '', question, page: live ? '' : e.text || '',
        logTail: logs.lines(id || RUN).slice(-25).map(l => l.text) });
    },
    // Try it: the helper loop with the person's question as the goal (same rules and budget), then the usual fix-up pass.
    tryPage(id, goal) {
      return guard(async () => {
        const j = jobs().find(x => x.id === id);
        if (!j || !j.tab || !tabs.get(j.tab)) throw new Error('Its tab was closed: run it again.');
        set('filling', `Page helper working on ${j.title}…`);
        const r = await helper.run({ tab: j.tab, job: j, why: j.why || j.note || '', goal: String(goal || '').slice(0, 400) });
        if (r.state !== 'done') { update(id, { status: 'needs-you', note: 'Page helper: ' + r.reason }); set('done', 'The helper handed it back: ' + r.reason); return; }
        const { v, rules } = ruleset();
        const again = await fix.fixForm(j.tab, v, rules);
        update(id, { status: again.todo.length ? 'needs-you' : 'ready', todo: again.todo, note: '', why: '' });
        set('done', again.todo.length ? 'The helper finished; questions are left for you.' : 'The helper finished: ready to submit.');
      });
    },
    log: (id) => ({ lines: logs.lines(id || RUN), why: ((jobs().find(j => j.id === id) || {}).why) || '' }),
    shot: (id) => { const e = logs.extra(id); return e && e.shot ? 'data:image/jpeg;base64,' + e.shot : ''; },
    // Problem report: preview exactly what would be sent, then save it or email about it.
    reportPreview(id) {
      const job = id ? jobs().find(j => j.id === id) : null;
      const e = (id && logs.extra(id)) || {};
      const sections = report_.build({ env: reportEnv(), job, logs: logs.lines(id || RUN), page: { text: e.text, shot: e.shot },
        errors, status: runner.state(), why: job ? job.why || '' : '', known: known() });
      pending = { sections, zipPath: '' };
      return { sections: sections.map(s => ({ id: s.id, title: s.title, bytes: s.bytes, text: s.text, image: s.image ? 'data:image/jpeg;base64,' + s.image : '' })), saveTo: downloads() };
    },
    reportSave() {
      if (!pending) throw new Error('Preview the report first.');
      const dir = downloads();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `JobBrowser-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.zip`);
      fs.writeFileSync(file, report_.zip(report_.filesOf(pending.sections)), { mode: 0o600 });
      pending.zipPath = file;
      return { path: file };
    },
    reportEmail() {
      if (!pending) throw new Error('Preview the report first.');
      require('electron').shell.openExternal(report_.mailto(pending.sections, pending.zipPath));
      return { saved: !!pending.zipPath };
    },
    clearDone() { saveJobs(jobs().filter(j => !['submitted', 'skipped'].includes(j.status))); push(); return view(); }
  };
}

module.exports = { makeAutopilot, DEFAULTS };
