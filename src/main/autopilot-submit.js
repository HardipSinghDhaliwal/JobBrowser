// autopilot-submit.js — the Review gate and pressing Submit, split out of autopilot.js.
//
// reviewJob / reviewAndMark run the gate (review.js) on a filled form and keep the result on the job;
// in 'review' mode a failed gate hands the job over as Needs you. submitJob presses Submit: a Greenhouse
// email code is read from Gmail, a missing answer is fixed once, a CAPTCHA goes to the person.

const { runReview } = require('./review');

function makeSubmit({ tabs, call, agent, fix, gmail, sites, jobs, update, log, fail, settings, ruleset, store, logApplied }) {
  // The Review gate (review.js): check the filled form against the profile, type the safe fixes, keep the result on the job.
  async function reviewJob(id, tab) {
    try {
      const { v } = ruleset();
      const r = await runReview({ call, fix, tab, v, profile: store.local.get(null) });
      for (const l of r.lines) log(id, 'Review: ' + l, l.startsWith('Check') ? 'warn' : '');
      log(id, r.pass ? 'Review gate: passed' : `Review gate: ${r.problems.length} to check`, r.pass ? '' : 'warn');
      update(id, { review: { pass: r.pass, lines: r.lines, fixes: r.fixes, problems: r.problems } });
      return r;
    } catch (e) { fail(id, e); return null; }
  }

  // After filling: run the gate. In 'review' mode a failed gate hands the job over with its problems.
  async function reviewAndMark(id, tab) {
    const r = await reviewJob(id, tab);
    if (r && !r.pass && settings().submitMode === 'review') update(id, { status: 'needs-you', note: 'Review gate: ' + r.lines.filter(l => l.startsWith('Check')).join(' · ').slice(0, 300) });
  }

  async function submitJob(id, gated = false) {
    const job = jobs().find(j => j.id === id);
    if (!job || !job.tab || !tabs.get(job.tab)) { update(id, { status: 'needs-you', note: 'Its tab was closed: run it again.' }); return; }
    if (gated) {   // 'review' mode: look again right before Submit
      const r = await reviewJob(id, job.tab);
      if (r && !r.pass) { update(id, { status: 'needs-you', note: 'Review gate: ' + r.lines.filter(l => l.startsWith('Check')).join(' · ').slice(0, 300) }); return; }
    }
    update(id, { status: 'submitting', note: '', why: '' });
    log(id, 'Pressing Submit');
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
  return { reviewJob, reviewAndMark, submitJob };
}

module.exports = { makeSubmit };
