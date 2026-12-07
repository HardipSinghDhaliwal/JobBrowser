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

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const AREAS = ['San Francisco', 'Bay Area', 'San Jose', 'Oakland', 'Palo Alto', 'Mountain View', 'Sunnyvale', 'Santa Clara', 'Fremont',
  'San Mateo', 'Redwood City', 'Menlo Park', 'Foster City', 'Emeryville', 'Pleasanton', 'San Ramon', 'Hayward', 'Berkeley', 'Milpitas', 'Newark'];
const DEFAULTS = { currentCompany: '', currentTitle: '', gpa: '', raceDetail: '', pronouns: '', naturalBorn: true, minHourly: 30,
  batchSize: 30, areas: AREAS.join(', '), remoteOk: true, autoSubmit: false, boards: '', sources: 'greenhouse,ashby,lever,workable,smartrecruiters' };
const KEEP = 400;   // history rows kept in full

const pickKnown = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k in DEFAULTS));

function makeAutopilot({ tabs, store, data, runner, agent, gmail, userData, report }) {
  const call = (name, args) => agent.call(name, args);
  const fix = makeFixups(call);
  const sites = { indeed: makeIndeed(call, fix), linkedin: makeLinkedIn(call, fix) };   // sources searched and applied in a tab
  let st = { status: 'idle', message: '', progress: '' };
  let stopping = false, blocker = null, running = false;
  const limits = {};   // sources that hit a daily limit during this run

  const get = (k, d) => { const v = data.local.get(k)[k]; return v == null ? d : v; };
  const settings = () => ({ ...DEFAULTS, ...get('autopilotSettings', {}) });
  const jobs = () => get('autopilotJobs', []);
  const history = () => get('autopilotLog', []);
  const saveJobs = (list) => data.local.set({ autopilotJobs: list.slice(-200) });
  const update = (id, patch) => { const list = jobs(); const j = list.find(x => x.id === id); if (j) Object.assign(j, patch); saveJobs(list); push(); return j; };
  const view = () => ({ ...st, settings: settings(), jobs: jobs().map(({ description, ...j }) => j), applied: history().length,
    profile: answers.values(store.local.get(null), settings()) });
  const push = () => report(view());
  const set = (status, message, progress = '') => { st = { status, message, progress }; push(); };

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

  async function waitRunner(ms = 240000) {
    const t0 = Date.now();
    await sleep(1500);
    while (Date.now() - t0 < ms) {
      const s = runner.state();
      if (!['running', 'paused'].includes(s.status)) return s;
      await sleep(1500);
    }
    runner.stop();
    return runner.state();
  }

  // Indeed / LinkedIn: their own page-by-page flow (indeed.js, linkedin.js) in a tab of its own.
  async function prepareSite(job) {
    const opened = await call('open_tab', { url: job.url });
    const tab = Number((/Tab (\d+)/.exec(opened) || [])[1]);
    if (!tab) throw new Error('could not open the job');
    update(job.id, { tab });
    const { v, rules } = ruleset();
    const r = await sites[job.ats].prepare(job, tab, v, rules);
    const known = history().some(h => finder.sameJob(h, { ...job, company: r.company || job.company, title: r.title || job.title }));
    if (known && r.status !== 'submitted') { r.status = 'skipped'; r.note = 'Already applied.'; }
    else if (r.title && r.status !== 'submitted' && !finder.titleFits(r.title)) { r.status = 'skipped'; r.note = `Not a fit once opened: ${r.title}.`; }
    else if (r.status !== 'submitted' && finder.SPAM.test(r.company || '')) { r.status = 'skipped'; r.note = `Reposting / aggregator site (${r.company}).`; }
    if (r.limit) limits[job.ats] = true;
    update(job.id, { status: r.status, note: r.note || '', todo: r.todo || [], changes: r.changes || [], company: r.company || job.company,
      title: r.title || job.title, location: r.location || job.location, at: r.status === 'submitted' ? new Date().toISOString() : job.at });
    if (r.status === 'submitted') logApplied({ ...job, ...r });
    if (r.status === 'skipped') await call('close_tab', { tab }).catch(() => {});
  }

  async function prepare(job) {
    update(job.id, { status: 'filling', note: '' });
    if (sites[job.ats]) return prepareSite(job);
    const opened = await agent.call('open_tab', { url: job.applyUrl });
    const tab = Number((/Tab (\d+)/.exec(opened) || [])[1]);
    if (!tab) throw new Error('could not open the application');
    update(job.id, { tab });
    await sleep(2500);
    const page = await fix.text(tab);
    if (!/submit|apply/i.test(page) || /no longer (open|available|accepting)|job not found|page you('| a)re looking for/i.test(page.slice(0, 1500))) {
      update(job.id, { status: 'skipped', note: 'The posting has closed.' });
      await agent.call('close_tab', { tab }).catch(() => {});
      return;
    }
    if (finder.INTERNAL.test(page)) {
      update(job.id, { status: 'skipped', note: 'Internal posting (for current employees only).' });
      await agent.call('close_tab', { tab }).catch(() => {});
      return;
    }
    // The filler writes essays from savedTailorDesc: point it at this job, put the old one back after.
    const before = store.local.get('savedTailorDesc').savedTailorDesc;
    store.local.set({ savedTailorDesc: `${job.title} at ${job.company}\n\n${job.description || ''}`.slice(0, 8000) });
    try {
      await agent.call('autofill', { action: 'start', tab });
      const rs = await waitRunner();
      const { v, rules } = ruleset();
      const r = await fix.fixForm(tab, v, rules);
      const summary = (await fix.text(tab)).replace(/\n+/g, ' | ').slice(0, 3000);
      const flags = [...r.todo];
      if (/captcha|sign-in|account/i.test(rs.message || '') && rs.status === 'review' && !/final|submit/i.test(rs.message || '')) flags.push('Filler: ' + rs.message);
      update(job.id, { status: flags.length ? 'needs-you' : 'ready', changes: r.changes, todo: flags, essays: r.essays, summary });
    } finally {
      store.local.set({ savedTailorDesc: before == null ? '' : before });
    }
  }

  async function submitJob(id) {
    const job = jobs().find(j => j.id === id);
    if (!job || !job.tab || !tabs.get(job.tab)) { update(id, { status: 'needs-you', note: 'Its tab was closed: run it again.' }); return; }
    update(id, { status: 'submitting', note: '' });
    await agent.call('switch_tab', { tab: job.tab });
    if (sites[job.ats]) {
      const r = await sites[job.ats].submit(job.tab);
      if (r.result === 'submitted') { update(id, { status: 'submitted', note: '', at: new Date().toISOString() }); logApplied(job); await call('close_tab', { tab: job.tab }).catch(() => {}); }
      else update(id, { status: 'needs-you', note: r.detail || { captcha: 'A CAPTCHA is showing: tick it in the tab, then press Submit.', none: 'No Submit button found.' }[r.result] || 'The site did not confirm it. Check the tab.' });
      return;
    }
    const { rules } = ruleset();
    let r = await fix.submit(job.tab);
    for (let round = 0; round < 3 && r.result !== 'submitted'; round++) {
      if (r.result === 'code') {
        let code;
        try { code = await gmail.code({ sinceMs: Date.now() - 5 * 60000 }); } catch (e) { update(id, { status: 'needs-you', note: 'Security code: ' + e.message }); return; }
        await fix.enterCode(job.tab, code);
        r = await fix.submit(job.tab);
      } else if (r.result === 'missing') {
        const n = await fix.fixMissing(job.tab, rules, r.detail || []);
        if (!n) break;
        r = await fix.submit(job.tab);
      } else break;
    }
    if (r.result === 'submitted') {
      update(id, { status: 'submitted', note: '', at: new Date().toISOString() });
      logApplied(job);
      await agent.call('close_tab', { tab: job.tab }).catch(() => {});
      return;
    }
    const why = { captcha: 'A CAPTCHA is showing: tick it in the tab, then press Submit.', missing: 'Still missing: ' + [].concat(r.detail || []).join('; '),
      none: 'No Submit button found.', unclear: 'Submitted? The page did not confirm it. Check the tab.' }[r.result] || r.result;
    update(id, { status: 'needs-you', note: why });
  }

  async function guard(fn) {
    if (running) throw new Error('Autopilot is already running.');
    running = true; stopping = false;
    blocker = powerSaveBlocker.start('prevent-display-sleep');
    try { if (tabs.win && !tabs.win.isDestroyed()) { tabs.win.show(); tabs.win.focus(); } await fn(); }
    catch (e) { set('error', String(e.message || e).slice(0, 300)); }
    finally { if (blocker != null) powerSaveBlocker.stop(blocker); blocker = null; running = false; }
  }

  async function submitReady() {
    const ready = jobs().filter(j => j.status === 'ready');
    let i = 0;
    for (const j of ready) {
      if (stopping) break;
      set('submitting', `Submitting ${++i} of ${ready.length}: ${j.title} at ${j.company}`);
      try { await submitJob(j.id); } catch (e) { update(j.id, { status: 'needs-you', note: String(e.message || e).slice(0, 200) }); }
      await sleep(4000);
    }
  }

  return {
    view, push,
    importOnce() { const n = importHistory(); push(); return n; },
    saveSettings(patch) {
      const ok = {};
      for (const [k, v] of Object.entries(patch || {})) if (k in DEFAULTS) ok[k] = typeof DEFAULTS[k] === 'number' ? Number(v) || 0 : typeof DEFAULTS[k] === 'boolean' ? !!v : String(v).slice(0, 20000);
      data.local.set({ autopilotSettings: { ...settings(), ...ok } });
      push();
      return view();
    },
    findAndApply() {
      return guard(async () => {
        importHistory();
        const s = settings();
        set('finding', 'Looking for new jobs on company hiring boards…');
        const on = s.sources.split(',').map(x => x.trim()).filter(x => finder.SOURCES.includes(x));
        const cfg = { minHourly: s.minHourly, remoteOk: s.remoteOk, areas: s.areas.split(',').map(x => x.trim()).filter(Boolean),
          sources: on.filter(x => !sites[x]), boards: s.boards.split(/[\s,]+/).filter(x => /^(greenhouse|lever|ashby|workable|smartrecruiters):\S+$/.test(x)) };
        const known = [...history(), ...jobs().filter(j => j.status !== 'skipped')];
        const found = cfg.sources.length ? await finder.scan(cfg, known, fetch, (d, n) => set('finding', 'Looking for new jobs on company hiring boards…', `${d}/${n} boards`))
          : { jobs: [], seen: 0 };
        for (const k of Object.keys(limits)) delete limits[k];
        const siteOn = on.filter(x => sites[x]);
        if (siteOn.length && !stopping) {
          const work = Number((/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' })) || [])[1]);
          for (const name of siteOn) {
            if (stopping) break;
            const r = await sites[name].search(cfg, work, (p) => set('finding', 'Searching ' + name + '…', p));
            for (const j of r.jobs) if (!known.some(h => finder.sameJob(h, j)) && !found.jobs.some(o => o.id === j.id)) found.jobs.push(j);
            found.seen += r.jobs.length;
            if (r.blocked) set('finding', `${name} asked for a verification check; it stopped searching there.`);
          }
          await call('close_tab', { tab: work }).catch(() => {});
        }
        // Mix the sources so one site doesn't fill the whole batch.
        const bySrc = {};
        for (const j of found.jobs) (bySrc[j.ats] = bySrc[j.ats] || []).push(j);
        const mixed = [];
        for (let i = 0; mixed.length < found.jobs.length; i++) for (const k of Object.keys(bySrc)) if (bySrc[k][i]) mixed.push(bySrc[k][i]);
        const fresh = mixed.slice(0, Math.max(1, s.batchSize));
        saveJobs([...jobs().filter(j => !['skipped', 'submitted'].includes(j.status) || Date.now() - Date.parse(j.at || 0) < 864e5),
          ...fresh.map(j => ({ ...j, status: 'queued', description: (j.description || '').slice(0, 4000) }))]);
        let i = 0;
        for (const j of jobs().filter(x => x.status === 'queued')) {
          if (stopping) break;
          if (limits[j.ats]) { update(j.id, { status: 'skipped', note: `${j.ats} daily limit reached; it will be tried next run.` }); continue; }
          set('filling', `Filling ${++i} of ${fresh.length}: ${j.title}${j.company ? ' at ' + j.company : ''}`);
          try { await prepare(j); } catch (e) { update(j.id, { status: 'needs-you', note: String(e.message || e).slice(0, 200) }); }
        }
        if (s.autoSubmit && !stopping) await submitReady();
        const all = jobs();
        set(stopping ? 'stopped' : 'done', `Found ${found.jobs.length} new (of ${found.seen} open postings). Ready ${all.filter(j => j.status === 'ready').length} · Needs you ${all.filter(j => j.status === 'needs-you').length} · Submitted ${all.filter(j => j.status === 'submitted').length}.`);
      });
    },
    submitReady() { return guard(async () => { await submitReady(); set('done', 'Submitted the ready applications.'); }); },
    submitOne(id) { return guard(async () => { await submitJob(id); set('done', ''); }); },
    skip(id) { const j = update(id, { status: 'skipped', note: 'Skipped by you.' }); if (j && j.tab && tabs.get(j.tab)) tabs.close(j.tab); return view(); },
    markDone(id) { const j = jobs().find(x => x.id === id); if (j) { update(id, { status: 'submitted', at: new Date().toISOString() }); logApplied(j); } return view(); },
    open(id) { const j = jobs().find(x => x.id === id); if (j && j.tab && tabs.get(j.tab)) tabs.activate(j.tab); else if (j) tabs.create(j.applyUrl); return view(); },
    stop() { stopping = true; runner.stop(); set('stopped', 'Stopping after this application…'); return view(); },
    clearDone() { saveJobs(jobs().filter(j => !['submitted', 'skipped'].includes(j.status))); push(); return view(); }
  };
}

module.exports = { makeAutopilot, DEFAULTS };
