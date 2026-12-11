// autopilot-prepare.js — opening and filling one application, split out of autopilot.js.
//
// prepare opens the job in a tab, screens it, runs the filler (runner) and the fix-up pass, lets the page
// helper rescue what is left, and lands the job as Ready or Needs you. Indeed / LinkedIn have their own
// page-by-page flow (prepareSite). `ctl()` gives the live { paused, stopNow } of the Autopilot run.

const finder = require('./finder');
const { pageKey } = require('./jobdesc');
const { openScreen } = require('./opentime');
const { screenPrefs } = require('./autopilot-settings');

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function makePrepare({ tabs, call, agent, fix, runner, sites, helper, detector, holds, store, settings, ruleset, history, applied, limits, update, log, fail, logApplied, reviewAndMark, ctl, tailor }) {
  // Waits for the filler to stop, copying its steps into the job's log and honouring Pause / Stop now.
  async function waitRunner(ms = 240000, id = null) {
    let t0 = Date.now(), seen = 0, stoppedAt = 0;
    const pump = () => { const steps = runner.state().steps || []; for (; seen < steps.length; seen++) log(id, steps[seen].text, steps[seen].level); };
    await sleep(1500);
    while (Date.now() - t0 < ms) {
      const s = runner.state();
      pump();
      if (!['running', 'paused'].includes(s.status)) return s;
      if (ctl().stopNow) { if (!stoppedAt) { stoppedAt = Date.now(); runner.stop(); } else if (Date.now() - stoppedAt > 6000) return runner.state(); }
      else if (ctl().paused && s.status === 'running') runner.pause();
      else if (!ctl().paused && s.status === 'paused') runner.resume();
      if (s.status === 'paused') t0 += 700;   // time spent paused does not count
      await sleep(700);
    }
    runner.stop();
    pump();
    return runner.state();
  }

  // The filler stopped at a CAPTCHA (a sign-in page's, or one before Next; not the one next to the final Submit): this job waits
  // for the person (its tab and filled form stay) and the queue moves on; `resume` runs once it is solved.
  async function captchaHold(job, tab, rs, resume) {
    if (rs.status !== 'review' || !/captcha/i.test(rs.message || '') || /final|submit/i.test(rs.message || '')) return false;
    const c = await detector.detect(tab).catch(() => null);
    await holds.hold({ ...job, tab }, c && c.kind, resume);
    return true;
  }

  // Indeed / LinkedIn: their own page-by-page flow (indeed.js, linkedin.js) in a tab of its own.
  async function prepareSite(job) {
    const opened = await call('open_tab', { url: job.url });
    const tab = Number((/Tab (\d+)/.exec(opened) || [])[1]);
    if (!tab) throw new Error('could not open the job');
    update(job.id, { tab });
    log(job.id, 'Opened tab ' + tab);
    // These sources have no posting text at search time: screen it now the tab is open (opentime.js).
    const os = await openScreen({ read: (t) => fix.text(t) }, job, tab, screenPrefs(settings()));
    if (!os.ok) {
      const note = 'Skipped: ' + os.reasons.join('; ');
      log(job.id, note, 'warn');
      update(job.id, { status: 'skipped', note });
      await call('close_tab', { tab }).catch(() => {});
      return;
    }
    const { v, rules } = ruleset();
    const r = await sites[job.ats].prepare(job, tab, v, rules);
    const known = [...history(), ...applied()].some(h => finder.sameJob(h, { ...job, company: r.company || job.company, title: r.title || job.title }));
    if (known && r.status !== 'submitted') { r.status = 'skipped'; r.note = 'Already applied.'; }
    else if (r.title && r.status !== 'submitted' && !finder.titleFits(r.title)) { r.status = 'skipped'; r.note = `Not a fit once opened: ${r.title}.`; }
    else if (r.status !== 'submitted' && finder.SPAM.test(r.company || '')) { r.status = 'skipped'; r.note = `Reposting / aggregator site (${r.company}).`; }
    if (r.limit) limits[job.ats] = true;
    update(job.id, { runnerMsg: r.note || '', status: r.status, note: r.note || '', todo: r.todo || [], changes: r.changes || [], company: r.company || job.company,
      title: r.title || job.title, location: r.location || job.location, at: r.status === 'submitted' ? new Date().toISOString() : job.at });
    if (r.status === 'submitted') logApplied({ ...job, ...r });
    if (r.status === 'skipped') await call('close_tab', { tab }).catch(() => {});
    else if (r.status === 'ready' || r.status === 'needs-you') await reviewAndMark(job.id, tab);
  }

  // Answers the Review gate marked as untrue for this job (another company or role, more years than the resume shows, an
  // invented story): clear them, run the filler again with THIS job's description, and check again. Still wrong → Needs you.
  async function ensureTruthful(job, tab, review, startArgs) {
    let bad = ((review || {}).problems || []).filter(p => p.truth);
    if (!bad.length) return true;
    log(job.id, `Answer check: ${bad.length} answer${bad.length > 1 ? 's' : ''} do not fit this job or your resume; writing them again from this job's description`, 'warn');
    for (const p of bad) { log(job.id, 'Answer check: ' + p.why, 'warn'); if (p.ref) await call('type', { tab, ref: p.ref, text: '' }).catch(() => {}); }
    await agent.call('autofill', startArgs);
    await waitRunner(240000, job.id);
    const { v, rules } = ruleset();
    await fix.fixForm(tab, v, rules);
    const again = await reviewAndMark(job.id, tab);
    bad = ((again || {}).problems || []).filter(p => p.truth);
    if (!bad.length) { log(job.id, 'Answer check: rewritten answers pass'); return true; }
    update(job.id, { status: 'needs-you', note: 'Answer check: ' + bad.map(p => p.why).join(' · ').slice(0, 300) + ' Edit it in the tab.' });
    return false;
  }

  async function prepare(job) {
    update(job.id, { status: 'filling', note: '', why: '', runnerMsg: '' });
    log(job.id, `Opening ${job.ats || 'site'} application: ${job.title}${job.company ? ' at ' + job.company : ''}`);
    if (sites[job.ats]) return prepareSite(job);
    const opened = await agent.call('open_tab', { url: job.applyUrl });
    const tab = Number((/Tab (\d+)/.exec(opened) || [])[1]);
    if (!tab) throw new Error('could not open the application');
    update(job.id, { tab });
    await sleep(2500);
    const page = await fix.text(tab);
    if (!/submit|apply/i.test(page) || /no longer (open|available|accepting)|job not found|page you('| a)re looking for/i.test(page.slice(0, 1500))) {
      log(job.id, 'Skipped: the page has no Submit/Apply button, or says the posting is closed', 'warn');
      update(job.id, { status: 'skipped', note: 'The posting has closed.' });
      await agent.call('close_tab', { tab }).catch(() => {});
      return;
    }
    if (finder.INTERNAL.test(page)) {
      update(job.id, { status: 'skipped', note: 'Internal posting (for current employees only).' });
      await agent.call('close_tab', { tab }).catch(() => {});
      return;
    }
    return fillTab(job, tab, false);
  }

  // Fill an opened tab, then fix-up, helper and the Review gate. `again`: a CAPTCHA stopped it earlier and the person has dealt
  // with it, so the filler starts over on the same tab (fields already filled are left alone). It never submits (submitJob does).
  async function fillTab(job, tab, again) {
    if (again) {
      if (!tabs.get(tab)) { update(job.id, { status: 'needs-you', note: 'Its tab was closed: run it again.' }); return; }
      update(job.id, { status: 'filling', note: '', why: '' });
      log(job.id, 'Continuing after the CAPTCHA');
    }
    // The filler writes essays from savedTailorDesc: point it at this job, put the old one back after.
    const prev = store.local.get(['savedTailorDesc', 'savedTailorDescKey']);
    const before = prev.savedTailorDesc;
    store.local.set({ savedTailorDesc: `${job.title} at ${job.company}\n\n${job.description || ''}`.slice(0, 8000), savedTailorDescKey: pageKey(tab.view.webContents.getURL()) });
    try {
      // A resume ordered for this job from the person's own resume (tailor-resume.js); none → the saved resume is used.
      let resumePath = again ? job.resumeFile || null : null;
      if (!again && settings().tailorResume && tailor) {
        try { resumePath = await tailor.forJob(job, { ai: settings().tailorWithAI, log: (m) => log(job.id, m) }); } catch (e) { log(job.id, 'Resume tailoring skipped: ' + String(e.message || e).slice(0, 120), 'warn'); }
        if (resumePath) update(job.id, { resumeFile: resumePath });
      }
      const startArgs = { action: 'start', tab, auto: true, ...(resumePath ? { resume_path: resumePath } : {}), cover_letter: settings().coverLetterFile !== false };
      log(job.id, 'Starting the filler');
      await agent.call('autofill', startArgs);
      const rs = await waitRunner(240000, job.id);
      if (await captchaHold(job, tab, rs, () => fillTab(job, tab, true))) return;
      if (ctl().stopNow) {   // Stop now: hand it over as it is, before the fix-up pass
        update(job.id, { status: 'needs-you', runnerMsg: 'Stopped by you', note: 'Stopped by you while filling. Open the tab to finish it; nothing was submitted.' });
        return;
      }
      log(job.id, `Filler finished: ${rs.status}${rs.message ? ' · ' + rs.message : ''}`);
      log(job.id, 'Fixing leftover answers');
      const { v, rules } = ruleset();
      const r = await fix.fixForm(tab, v, rules);
      log(job.id, `Fix-up: ${r.changes.length} answered, ${r.todo.length} left`);
      const summary = (await fix.text(tab)).replace(/\n+/g, ' | ').slice(0, 3000);
      let flags = [...r.todo];
      if (/captcha|sign-in|account/i.test(rs.message || '') && rs.status === 'review' && !/final|submit/i.test(rs.message || '')) flags.push('Filler: ' + rs.message);
      if (flags.length) {   // Claude works the page before it becomes Needs you
        const h = await helper.rescue({ tab, job, flags, message: rs.message, refix: () => fix.fixForm(tab, v, rules) }).catch((e) => { fail(job.id, e); return null; });
        if (h) { flags = h.flags; if (h.fixed) { r.changes.push(...h.fixed.changes); r.essays = h.fixed.essays || r.essays; } }
      }
      update(job.id, { status: flags.length ? 'needs-you' : 'ready', changes: r.changes, todo: flags, essays: r.essays, summary, runnerMsg: rs.message || '' });
      const review = await reviewAndMark(job.id, tab);
      await ensureTruthful(job, tab, review, startArgs);
    } finally {
      store.local.set({ savedTailorDesc: before == null ? '' : before, savedTailorDescKey: prev.savedTailorDescKey || '' });
    }
  }
  return { prepare };
}

module.exports = { makePrepare };
