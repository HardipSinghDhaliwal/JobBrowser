// autopilot-submit.js — the Review gate and pressing Submit, split out of autopilot.js.
//
// reviewJob / reviewAndMark run the gate (review.js) on a filled form and keep the result on the job;
// in 'review' mode a failed gate hands the job over as Needs you. submitJob presses Submit: a Greenhouse
// email code is read from Gmail, a missing answer is fixed once, a CAPTCHA goes to the person.

const { runReview } = require('./review');
const { ANY_LINK_QUERY } = require('./gmailcode');

function makeSubmit({ tabs, call, agent, fix, gmail, sites, detector, holds, jobs, update, log, fail, settings, ruleset, store, logApplied }) {
  // The Review gate (review.js): check the filled form against the profile, type the safe fixes, keep the result on the job.
  async function reviewJob(id, tab) {
    try {
      const { v } = ruleset();
      const j = jobs().find(x => x.id === id) || {};
      const r = await runReview({ call, fix, tab, v, profile: store.local.get(null), job: { company: j.company, title: j.title } });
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
    return r;
  }

  // A CAPTCHA stopped Submit: the job waits for the person (tab and form stay) while the queue moves on, then Submit is pressed
  // again by this same step (the mode already allowed this Submit, so nothing new is submitted).
  async function captchaHold(job, gated, why) {
    const c = await detector.detect(job.tab).catch(() => null);
    if (!c && why !== 'captcha') return false;
    if (c && !c.blocking && why !== 'captcha') return false;
    await holds.hold(job, c && c.kind, () => submitJob(job.id, gated));
    return true;
  }

  async function submitJob(id, gated = false) {
    const job = jobs().find(j => j.id === id);
    if (!job || !job.tab || !tabs.get(job.tab)) { update(id, { status: 'needs-you', note: 'Its tab was closed: run it again.' }); return; }
    if (gated) {   // 'review' mode: look again right before Submit
      const r = await reviewJob(id, job.tab);
      if (r && !r.pass) { update(id, { status: 'needs-you', note: 'Review gate: ' + r.lines.filter(l => l.startsWith('Check')).join(' · ').slice(0, 300) }); return; }
    }
    const stale = ((job.review || {}).problems || []).filter(p => p.truth);   // an answer about another job, or claiming too much: never submitted, whatever the mode
    if (stale.length) { update(id, { status: 'needs-you', note: 'Answer check: ' + stale.map(p => p.why).join(' · ').slice(0, 300) }); return; }
    update(id, { status: 'submitting', note: '', why: '' });
    log(id, 'Pressing Submit');
    await agent.call('switch_tab', { tab: job.tab });
    if (sites[job.ats]) {
      const r = await sites[job.ats].submit(job.tab);
      if (r.result === 'submitted') { update(id, { status: 'submitted', note: '', at: new Date().toISOString() }); logApplied(job); await call('close_tab', { tab: job.tab }).catch(() => {}); }
      else if (r.result === 'captcha' && await captchaHold(job, gated, 'captcha')) return;
      else update(id, { status: 'needs-you', note: r.detail || { captcha: 'A CAPTCHA is showing: tick it in the tab, then press Submit.', none: 'No Submit button found.' }[r.result] || 'The site did not confirm it. Check the tab.' });
      return;
    }
    const { rules } = ruleset();
    let r = await fix.submit(job.tab);
    for (let round = 0; round < 3 && r.result !== 'submitted'; round++) {
      if (r.result === 'code') {
        let code;
        log(id, 'The site emailed a code: reading it from Gmail');
        try { code = await gmail.code({ company: job.company, sinceMs: Date.now() - 5 * 60000 }); } catch (e) { update(id, { status: 'needs-you', note: `Security code (tab ${job.tab}): ${e.message} Type it in the tab, then press Submit.` }); return; }
        if (!(await fix.enterCode(job.tab, code))) break;
        r = await fix.submit(job.tab);
      } else if (r.result === 'link') {   // "check your email to verify": open the emailed link in its own tab, come back, submit again
        log(id, 'The site emailed a verification link: opening it from Gmail');
        let url;
        try { url = await gmail.link({ query: ANY_LINK_QUERY, sinceMs: Date.now() - 10 * 60000, waitMs: 60000, accept: (u) => (/verif|activat|confirm/i.test(u) && !/unsubscribe|privacy|terms/i.test(u) ? u : null) }); }
        catch (e) { update(id, { status: 'needs-you', note: `Verification link (tab ${job.tab}): ${e.message} Open the email, click the link, then press Submit.` }); return; }
        const t = Number((/Tab (\d+)/.exec(await agent.call('open_tab', { url })) || [])[1]);
        await new Promise(res => setTimeout(res, 4000));
        if (t) await agent.call('close_tab', { tab: t }).catch(() => {});
        await agent.call('switch_tab', { tab: job.tab });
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
    if ((r.result === 'captcha' || r.result === 'unclear') && await captchaHold(job, gated, r.result)) return;
    const why = { captcha: `A CAPTCHA is showing in tab ${job.tab} (${job.title}${job.company ? ' at ' + job.company : ''}): tick it there yourself, then press Submit.`, missing: 'Still missing: ' + [].concat(r.detail || []).join('; '),
      none: 'No Submit button found.', unclear: 'Submitted? The page did not confirm it. Check the tab.' }[r.result] || r.result;
    update(id, { status: 'needs-you', note: why });
  }
  return { reviewJob, reviewAndMark, submitJob };
}

module.exports = { makeSubmit };
