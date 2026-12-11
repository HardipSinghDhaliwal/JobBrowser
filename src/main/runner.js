// runner.js — Apply: fill a multi-page application one page at a time.
//
// Per page: look (CAPTCHA? sign-in or account wall?) → fill with the shared
// engine (engine-host.js) → upload the resume (tailored for this job if one
// was made on it, else the base resume) → decide → click Next with a real
// mouse click → wait until the page settles → check it moved on.
//
// Sign-in and account pages: with Job Site Accounts on (accounts.js) it signs
// in, or creates the account, with the person's saved email and default
// password, then fills the page it lands on; otherwise it hands over.
//
// It stops and hands over (status 'review', the Continue button) at:
//   the final page (a Submit button and no Next): it never submits
//   sign-in or account creation it could not finish, CAPTCHA, signature or attestation
//   required fields it could not fill, low-confidence answers, AI failure
//   page errors after Next that two fix-and-retry rounds did not clear, a page
//   that cleared values, a page that did not move or did not finish loading
// When Next is refused the page's own error messages are read, each is mapped
// to its field, and only those fields are filled again (the engine's
// JafFill.advance; formats corrected, never passwords, SSN, bank, signatures
// or CAPTCHAs); then Next is pressed again, at most twice.
// Continue picks up on the same page: fields already filled are left alone,
// so after a network or AI failure it resumes from the last verified page.
// Pause holds before the next action; Stop ends the run; Undo page puts the
// current page's fields back as they were. One run at a time; actions at
// least 300 ms apart. The step log names fields and where each answer came
// from, never the values.

const fs = require('fs');
const path = require('path');
const { makeEngineHost } = require('./engine-host');
const { readErrors, stepMark, stuckMessage } = require('./pageerrors');

const MAX_PAGES = 15;
const PACE = 300;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function parseAnswerBank(text) {
  return String(text || '').split(/\n\s*\n/).map(block => {
    const q = (block.match(/^\s*Q:\s*([\s\S]*?)(?=^\s*A:|$)/m) || [])[1];
    const a = (block.match(/^\s*A:\s*([\s\S]*)$/m) || [])[1];
    return q && a ? { q: q.trim(), a: a.trim() } : null;
  }).filter(Boolean);
}
const { pageKey, pickJobDescription } = require('./jobdesc');
const resumeFacts = require('./resume-facts');
const { makeCoverLetter } = require('./coverletter');

function makeRunner({ tabs, store, worker, coreRoot, userData, report, accounts, captcha }) {
  const { JafFill } = require(path.join(coreRoot, 'fill.js'));
  let st = { status: 'idle', steps: [], message: '' };
  let ctl = 'run', busy = false, run = null;
  const coverLetter = makeCoverLetter({ worker, store, userData });
  let tailoredFor = null;    // page the last tailored resume was made on (this session)

  store.onChanged.add((changes, area) => {
    if (area === 'local' && changes.lastTailoredLatex) { const t = tabs.activeJob(); tailoredFor = t ? pageKey(t.view.webContents.getURL()) : null; }
  });

  const say = () => report({ ...st, steps: st.steps.slice(-300) });
  const step = (text, level = '') => { st.steps.push({ text, level }); say(); };
  const set = (status, message) => { st.status = status; st.message = message || ''; say(); };
  // Handed over at a CAPTCHA: say so, then poll the tab (captcha.js) and carry on by itself once it is solved or gone.
  // Autopilot (run.auto) does its own waiting per job, so the filler stays quiet there.
  function captchaStop(tab, message) {
    set('review', message);
    if (!captcha || !run || run.auto) return;
    const mine = run;
    const sees = async () => (await makeHost(tab).scan()).signals.captcha;
    captcha.watchTab(tab.id, { extra: sees, cancelled: () => run !== mine || ctl === 'stop' || st.status !== 'review' }).then((r) => {
      if (r === 'solved' && run === mine && st.status === 'review' && !busy) { step('CAPTCHA done: continuing', 'good'); run.signIns = 0; api.continueAfterReview(); }
      else if (r === 'timeout' && run === mine && st.status === 'review') step('Still waiting for the CAPTCHA; press Continue when you have solved it.', 'warn');
    }).catch(() => {});
  }
  const WAIT_MSG = 'Solve the CAPTCHA in this tab — I\'ll continue automatically.';
  async function waitTurn() { while (ctl === 'pause') await sleep(200); return ctl !== 'stop'; }

  async function settle(fm) {
    const t0 = Date.now();
    let last = '', since = Date.now();
    while (Date.now() - t0 < 20000) {
      await sleep(300);
      let s;
      try {
        s = await fm.evaluate(0, `({ u: location.href, r: document.readyState, n: document.querySelectorAll('input,select,textarea,button').length,
          b: document.body ? document.body.innerText.length : 0, busy: !!document.querySelector('[aria-busy="true"],[role=progressbar]') })`);
      } catch (_) { last = ''; since = Date.now(); continue; }   // mid-navigation
      const sig = `${s.u}|${s.n}|${s.b}`;
      if (sig !== last || s.r !== 'complete' || s.busy) { last = sig; since = Date.now(); continue; }
      if (Date.now() - since >= 800) return true;
    }
    return false;
  }

  function profile() {
    const all = { ...store.local.get(null) };
    Object.assign(all, resumeFacts.overlay(all));   // current employer / title from the resume's job marked Present; location from the profile's city and state
    return { all, opts: { resumeSlot: worker.resumeSlot, resumeFacts: all.resumeFacts || '', answerBank: parseAnswerBank(all.answerBank),
      jobDescription: pickJobDescription({ saved: all.savedTailorDesc, savedKey: all.savedTailorDescKey, startKey: run.startKey, postingText: run.postingText }), autoAgree: all.autoAgree === true } };
  }

  // Is a file already attached? Workday etc. show the file's name after an upload and the file input stays empty, so a
  // second fill would stack another copy. `stem` is the start of the name we upload ("Jane_Doe_Resume").
  async function attached(field, stem) {
    try { return !!(await run.tab.frames.evaluate(field.frame, `!!document.body && document.body.innerText.includes(${JSON.stringify(stem)})`)); } catch (_) { return false; }
  }
  async function attach(tab, field, file) {
    const id = field.id.slice(field.id.indexOf('::') + 2);
    await tab.frames.setFiles(field.frame, `JafPage._u.deepAll(document, '[data-jaf-id]').find(e => e.getAttribute('data-jaf-id') === ${JSON.stringify(id)})`, [file]);
    run.uploads.push(field);
  }

  async function upload(tab, fields) {
    const files = fields.filter(f => f.kind === 'file' && !f.value);
    if (!files.length) return;
    const resume = files.find(f => /resume|cv\b|curriculum/i.test(f.label || ''))
      || (files.length === 1 && !/cover|transcript|portfolio|writing|sample|other|letter/i.test(files[0].label || '') ? files[0] : null);
    const cover = files.find(f => f !== resume && /cover/i.test(f.label || '') && f.required);
    for (const f of files) if (f !== resume && f !== cover && f.required) step(`${f.label || 'File upload'}: upload it yourself (only the resume${run.coverLetter ? ' and a required cover letter are' : ' is'} uploaded)`, 'warn');
    if (cover && run.coverLetter) await uploadCover(tab, cover);
    if (!resume) return;
    if (!(await waitTurn())) return;
    const s = store.local.get(['lastTailoredLatex', 'lastTailoredFormat', 'fullName']);
    const stem = String(s.fullName || 'Resume').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_') + '_Resume';
    if (await attached(resume, stem)) { step(`${resume.label || 'Resume'}: a resume is already attached, not uploading another`, 'good'); return; }
    let pdf = null, which = 'base resume';
    if (run.resumeFile) {
      try { pdf = fs.readFileSync(run.resumeFile).toString('base64'); which = 'resume chosen for this job: ' + path.basename(run.resumeFile); }
      catch (e) { step('Resume upload: cannot read ' + run.resumeFile, 'warn'); return; }
    }
    if (!pdf && s.lastTailoredLatex && s.lastTailoredFormat === 'latex' && tailoredFor && tailoredFor === run.startKey) {
      const r = await worker.request({ type: 'COMPILE_LATEX', source: s.lastTailoredLatex }).catch(() => null);
      if (r && r.pdfBase64) { pdf = r.pdfBase64; which = 'resume tailored for this job'; }
    }
    if (!pdf) {
      const r = await worker.request({ type: 'BASE_RESUME_PDF' }).catch(() => null);
      if (r && r.pdfBase64) pdf = r.pdfBase64; else { step('Resume upload: no resume PDF available (Settings → Resume)', 'warn'); return; }
    }
    const dir = path.join(userData, 'uploads');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, stem + '.pdf');
    fs.writeFileSync(file, Buffer.from(pdf, 'base64'), { mode: 0o600 });
    await attach(tab, resume, file);
    step(`${resume.label || 'Resume'} ← ${which}`, 'good');
    await sleep(PACE);
  }

  // A required cover letter FILE: write one from the person's profile and resume and this job's description, then attach it.
  async function uploadCover(tab, field) {
    const stem = String(store.local.get('fullName').fullName || 'Cover').replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_') + '_CoverLetter';
    if (await attached(field, stem)) { step(`${field.label || 'Cover letter'}: already attached`, 'good'); return; }
    step(`${field.label || 'Cover letter'}: this form requires one, writing it from your resume…`);
    const jd = profile().opts.jobDescription || '';
    const head = /^(.+?) at (.+?)(?:\n|$)/.exec(jd) || [];
    const r = await coverLetter.forJob({ title: head[1] || run.title, company: head[2] || '', description: jd }).catch(() => null);
    if (!r) { step(`${field.label || 'Cover letter'}: could not write one safely; upload it yourself`, 'warn'); return; }
    await attach(tab, field, r.file);
    step(`${field.label || 'Cover letter'} ← cover letter written for this job`, 'good');
    await sleep(PACE);
  }

  async function saveToTracker(tab, note) {
    const J = worker.ctx.JafStorage;
    const jobs = (J ? (await J.get('jobs')).jobs : store.local.get('jobs').jobs) || [];
    const key = pageKey(run.startUrl);
    const now = new Date().toISOString();
    let entry = jobs.find(j => !j.deletedAt && pageKey(j.url) === key);
    if (!entry) {
      entry = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: run.title || tab.view.webContents.getTitle() || '',
        company: '', location: '', url: run.startUrl, urlKey: key, status: 'Saved', savedAt: now.slice(0, 10), appliedAt: '', notes: '',
        source: 'jobbrowser-apply', statusChangedAt: now, updatedAt: now, deletedAt: null };
      jobs.unshift(entry);
    }
    entry.notes = [entry.notes, `${now.slice(0, 10)}: ${note}`].filter(Boolean).join('\n');
    entry.updatedAt = now;
    if (J) await J.set({ jobs }); else store.local.set({ jobs });
    step('Saved to the tracker (status stays Saved: mark it Applied after you submit)', 'good');
  }

  function makeHost(tab) {
    return makeEngineHost({ tab, coreRoot, worker, control: () => ctl, log: (e) => {
      if (e.type === 'filled' && e.agreed) return step(`Agreed for you: ${e.field || '(no label)'}`, 'warn');
      if (e.type === 'filled') step(e.written ? `${e.field || '(no label)'}: written for you from your resume (read it before submitting)`
        : `✓ ${e.field || '(no label)'} ← ${e.source}${e.unconfirmed ? ' (typed; check it)' : ''}`, e.unconfirmed || e.written ? 'warn' : '');
      if (e.type === 'failed') step(`✗ ${e.field || '(no label)'}: ${e.reason}`, 'bad');
      if (e.type === 'ai-error') step(`AI step failed: ${e.message}`, 'bad');
    } });
  }

  // One page; returns true when it moved on to the next page.
  async function onePage(tab) {
    const host = makeHost(tab);
    let scan = await host.scan();
    if (scan.signals.captcha) {
      const lastPage = !scan.buttons.some(b => b.kind === 'next') && scan.buttons.some(b => b.kind === 'submit');
      if (!lastPage) return captchaStop(tab, WAIT_MSG), false;
      // On the last page the CAPTCHA sits next to Submit: fill the page first.
      run.captchaOnLast = true;
    }
    const withFrame = (frames) => frames.flatMap(fr => fr.fields.map(x => ({ ...x, frame: fr.frame })));
    const formFields = withFrame(await host.collect());
    if (scan.signals.password || (scan.buttons.some(b => b.kind === 'account') && formFields.length <= 4)) {
      if (!accounts || !accounts.on()) return set('review', 'Sign-in or account page: sign in yourself, or turn on Job Site Accounts (Accounts menu), then press Continue.');
      if (run.signIns >= 1) return set('review', 'Still on a sign-in or account page. Finish it yourself (JobBrowser will not press its button again), then press Continue.');
      run.signIns = (run.signIns || 0) + 1;
      // A sign-up page that is also a profile form (resume, names, phone…):
      // fill it like any page first; accounts.js adds the login and submits.
      if (formFields.filter(f => f.kind !== 'password').length > 4) {
        step('Account page with a profile form: filling it first');
        const { all, opts } = profile();
        const rep = await JafFill.run(host, all, { ...opts, url: scan.url });
        if (rep.stopped) return set('stopped', 'Stopped.');
        await upload(tab, formFields);
      }
      const r = await accounts.handle(tab, (text) => step(text));
      if (!r.ok) return /captcha/i.test(r.message) ? (captchaStop(tab, `${r.message.replace(/\s*(Solve it|Finish it)[^.]*(\.|$).*$/i, '').trim()} ${WAIT_MSG}`), false) : set('review', r.message);
      step(r.created ? 'Account created and signed in' : 'Signed in', 'good');
      if (!(await settle(tab.frames))) return set('review', 'The page after sign-in did not finish loading. Check it, then press Continue.');
      return onePage(tab);
    }

    // The posting, for answers such as why this role: the grabbed one in
    // Tailor, else the first page's own text.
    if (!run.postingText || run.postingText.length < 300) run.postingText = await tab.frames.evaluate(0, 'document.body ? document.body.innerText.slice(0, 6000) : ""').catch(() => '');
    step(`Page ${run.page}: filling`);
    const { all, opts } = profile();
    const rep = await JafFill.run(host, all, { ...opts, url: scan.url });
    run.undo.push(...rep.undo);
    if (rep.stopped) return set('stopped', 'Stopped.');
    await upload(tab, formFields);
    for (const n of rep.needsYou) step(`• ${n.label}${n.required ? ' *' : ''}: ${n.reason}`, n.required ? 'warn' : '');
    // Fields the engine tried and left for the person (a source picker with no safe choice…).
    for (const f of rep.failed.filter(x => !x.required)) {
      step(`• ${f.label}: ${f.reason} (yours to do)`, 'warn');
      if (!run.left.some(l => l.label === f.label)) run.left.push({ label: f.label, reason: f.reason });
    }

    scan = await host.scan();
    const blockers = [...rep.failed.filter(f => f.required), ...rep.needsYou.filter(n => n.required || /low confidence/.test(n.reason))];
    if (scan.signals.signaturePad) return set('review', 'This page needs a signature drawn by hand: sign it, then press Continue.');
    if ((scan.signals.signature && !opts.autoAgree) || rep.needsYou.some(n => /attestation|signature/.test(n.reason))) {
      return set('review', 'A signature or attestation is on this page: yours to give (or turn on "Agree & sign for me"). Then press Continue.');
    }
    if (rep.aiError) return set('review', 'The AI step failed; profile answers are filled. Fix the rest or press Continue to retry this page.');
    if (blockers.length) {
      const b = blockers[0];
      return set('review', `${blockers.length} field${blockers.length > 1 ? 's' : ''} on this page need you (marked * above): ${b.label || 'a field'}${b.reason ? ' (' + b.reason + ')' : ''}${blockers.length > 1 ? ' and more' : ''}. Fill them, then press Continue.`);
    }

    const next = scan.buttons.find(b => b.kind === 'next' && !b.disabled);
    const submit = scan.buttons.find(b => b.kind === 'submit');
    if (!next) {
      await saveToTracker(tab, `filled ${run.page} page${run.page > 1 ? 's' : ''} with JobBrowser Apply; submit pending`);
      run.final = true;
      const mine = run.left.length ? ` Left for you: ${run.left.slice(0, 3).map(l => `${l.label} (${l.reason})`).join('; ')}.` : '';
      return set('review', (submit ? (run.captchaOnLast ? 'Last page: solve the CAPTCHA, check every page, then submit it yourself.' : 'Last page: check every page, then submit it yourself.') : 'No Next button here: finish this page yourself.') + mine);
    }

    const beforeIds = formFields.map(f => f.id).sort().join('|');
    const beforeKey = pageKey(scan.url);
    const beforeMark = await stepMark(tab.frames);
    if (!(await waitTurn())) return set('stopped', 'Stopped.');
    await sleep(PACE);
    await host.clickButton(next);
    step(`Clicked “${next.text}”`);
    let slow = false;
    const look = async () => {
      if (!(await settle(tab.frames))) { slow = true; return null; }
      await sleep(PACE);
      const after = await host.scan();
      const afterFields = withFrame(await host.collect());
      const mark = await stepMark(tab.frames);
      const same = afterFields.map(f => f.id).sort().join('|') === beforeIds && pageKey(after.url) === beforeKey;
      // A page that shows errors and the same "current step 3 of 6" has not moved, whatever it re-rendered.
      const stuckStep = !!mark && mark === beforeMark && after.signals.errors.length > 0;
      return { after, afterFields, moved: !same && !stuckStep };
    };
    const slowMsg = 'The next page did not finish loading in 20 s. Check it, then press Continue.';
    let seen = await look();
    if (!seen) return set('review', slowMsg);
    if (!seen.moved) {
      host.errors = () => readErrors(host, tab.frames);
      const res = await JafFill.advance(host, all, { ...opts, url: scan.url, maxRounds: 2, step: (t, level) => step(t, level), clickNext: async () => {
        if (ctl === 'stop' || !(await waitTurn())) return false;
        const btn = (await host.scan()).buttons.find(b => b.kind === 'next' && !b.disabled);
        if (!btn) return false;
        await sleep(PACE);
        await host.clickButton(btn);
        step(`Clicked “${btn.text}” again`);
        const again = await look();
        if (again) seen = again;
        return !!again && again.moved;
      } });
      if (ctl === 'stop' || res.stopped) return set('stopped', 'Stopped.');
      if (slow) return set('review', slowMsg);
      if (!res.advanced && !res.noErrors) return set('review', stuckMessage(res));
      if (!res.advanced) {
        const { after, afterFields } = seen;
        if (after.signals.errors.length) return set('review', 'The page reports: ' + after.signals.errors.slice(0, 3).join(' · '));
        const cleared = rep.filled.filter(f => { const now = afterFields.find(x => x.id === f.id); return now && (now.value === '' || now.value === false); });
        if (cleared.length) return set('review', `The page cleared ${cleared.length} value${cleared.length > 1 ? 's' : ''} after Next. Press Continue to fill again.`);
        return set('review', 'Next did not move to a new page. Check it, then press Continue.');
      }
    }
    run.page++;
    run.signIns = 0;
    run.undo = [];
    run.uploads = [];
    return true;
  }

  async function loop() {
    if (busy) return;
    busy = true;
    try {
      set('running', `Page ${run.page}`);
      for (;;) {
        if (!(await waitTurn())) { set('stopped', 'Stopped.'); return; }
        if (!tabs.get(run.tab.id)) { set('stopped', 'The tab was closed.'); return; }
        if (run.page > MAX_PAGES) { set('stopped', `Stopped after ${MAX_PAGES} pages.`); return; }
        if ((await onePage(run.tab)) !== true) return;
        set('running', `Page ${run.page}`);
      }
    } catch (e) {
      step('Error: ' + String(e.message || e).slice(0, 200), 'bad');
      set('review', 'Something went wrong on this page. Check it, then press Continue to try again.');
    } finally {
      busy = false;
    }
  }

  const api = {
    watch() {},
    worker,   // the extension worker (Autopilot's resume tailoring and cover letters compile through it)
    state: () => st,
    start(tab, opts = {}) {
      if (busy) throw new Error('An application is already running.');
      const url = tab ? tab.view.webContents.getURL() : '';
      if (!/^https?:/.test(url)) throw new Error('Open the application form in a tab first.');
      ctl = 'run';
      st = { status: 'running', steps: [], message: '' };
      run = { tab, auto: !!opts.auto, page: 1, left: [], undo: [], uploads: [], startUrl: url, startKey: pageKey(url), resumeFile: opts.resumeFile || null, coverLetter: opts.coverLetter !== false, title: tab.view.webContents.getTitle(), final: false };
      step('Apply started. It stops before submitting, and before anything only you should answer.');
      loop();
      return st;
    },
    pause() { if (st.status === 'running') { ctl = 'pause'; set('paused', 'Paused.'); } },
    resume() { if (st.status === 'paused') { ctl = 'run'; set('running', `Page ${run.page}`); } },
    stop() { ctl = 'stop'; if (!busy) set('stopped', 'Stopped.'); },
    async undoPage() {
      if (busy || !run) return;
      const host = makeEngineHost({ tab: run.tab, coreRoot, worker, control: () => 'run', log: () => {} });
      let n = 0;
      for (const u of [...run.undo].reverse()) { try { await host.restore(u.field, u.before); n++; } catch (_) {} await sleep(PACE); }
      for (const f of run.uploads) {
        const id = f.id.slice(f.id.indexOf('::') + 2);
        await run.tab.frames.evaluate(f.frame, `(() => { const e = JafPage._u.deepAll(document, '[data-jaf-id]').find(x => x.getAttribute('data-jaf-id') === ${JSON.stringify(id)}); if (e) { e.value = ''; e.dispatchEvent(new Event('change', { bubbles: true })); } })()`).catch(() => {});
      }
      run.undo = []; run.uploads = [];
      step(`Undid ${n} field${n !== 1 ? 's' : ''} on this page`, 'warn');
      set('review', 'This page is back as it was. Press Continue to fill it again.');
    },
    continueAfterReview() {
      if (!run || busy) return;
      if (run.final) { set('done', 'Done. Submit it yourself when ready.'); return; }
      ctl = 'run';
      loop();
    }
  };
  return api;
}

module.exports = { makeRunner, parseAnswerBank };
