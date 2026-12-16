// End-to-end: the real app (Electron) in smoke mode — a throwaway profile
// directory, the worker offline. See src/main/smoke.js for the page checks.

const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const electron = require('electron');   // path to the binary when required from node

test('app: side panel Fill and multi-page Apply on test pages; never submits', { timeout: 300000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbrowser-smoke-'));
  const out = await new Promise((resolve) => {
    let buf = '';
    const p = spawn(electron, ['.'], { cwd: ROOT, env: { ...process.env, JOBBROWSER_SMOKE: dir, ELECTRON_ENABLE_LOGGING: '0' } });
    p.stdout.on('data', (d) => { buf += d; });
    p.stderr.on('data', () => {});
    p.on('exit', () => resolve(buf));
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const line = out.split('\n').find(l => l.startsWith('SMOKE_RESULT '));
  assert.ok(line, 'the app printed a result');
  const r = JSON.parse(line.slice('SMOKE_RESULT '.length));
  assert.ok(r.ok, r.error);
  const c = r.checks;
  assert.strictEqual(c.panelBridge, true, 'the extension panel has its chrome object');
  assert.ok(c.idleToolbarUpdates <= 2, `toolbar redraws while idle: ${c.idleToolbarUpdates}`);
  assert.strictEqual(c.plusOpensTab, true, 'the + button opens a tab');
  assert.strictEqual(c.jobTabHasNoBridge, true, 'job sites get no bridge, no chrome.*, no node');
  assert.deepStrictEqual(c.conditional, { a18: 'Yes', city: 'Fresno', ex: 'Taylor', fn: 'Taylor', mgr: null, ph: '555-010-0199' });
  assert.match(c.conditionalStatus, /Still needs you: Have you ever worked here under a different manage/);
  assert.deepStrictEqual(c.adversarial, { cm: '', fn: 'Taylor Rivera', hp: '', hp2: '', ssn: '' }, 'an SSN is never stored (store.js NEVER_KEPT), so it is never filled');
  assert.deepStrictEqual(c.combobox, { c: 'United States', l: 'Fresno, California, United States', s: '' });

  // Apply: page 1 filled, Next clicked; page 2 stops on the required essay
  // the profile cannot answer (AI offline), after filling and uploading.
  assert.strictEqual(c.apply1.url, 'mp-step2.html');
  assert.strictEqual(c.apply1.status, 'review');
  assert.deepStrictEqual(c.apply1Page, { auth: 'yes', file: 'Taylor_Rivera_Resume.pdf', spons: 'no', why: '' });
  assert.deepStrictEqual(c.afterUndo, { auth: null, file: 0, spons: null }, 'Undo page restores the page');
  // The candidate writes the essay, presses Continue: page 2 again, then the
  // review page, where it stops before Submit and saves to the tracker.
  assert.deepStrictEqual(c.apply2, { status: 'review', message: 'Last page: check every page, then submit it yourself.', url: 'mp-step3.html' });
  assert.strictEqual(c.summary, '{"fn":"Taylor","ln":"Rivera"}\n{"file":"Taylor_Rivera_Resume.pdf"}');
  assert.deepStrictEqual(c.tracker, [{ url: 'mp-step1.html', status: 'Saved', source: 'jobbrowser-apply' }]);
  assert.strictEqual(c.final, 'done');
  assert.ok(!c.steps.some(t => /Taylor|Rivera|555|example\.com|999/.test(t)), 'the step log carries no values');
  assert.match(c['mp-login.html'], /Sign-in or account page/);
  assert.strictEqual(c['mp-login.html:filled'], '|', 'nothing typed on a sign-in page');
  assert.match(c['mp-captcha.html'], /CAPTCHA/);
  assert.strictEqual(c['mp-captcha.html:filled'], '');
  assert.strictEqual(c.submits, 0, 'Submit was never pressed');

  // Side panel Fill, every page: page 1 filled and Next clicked; page 2
  // filled, resume uploaded, stops on the required essay (AI offline);
  // after the candidate writes it, Fill goes on to the last page and stops.
  const pp = c.panelPages;
  assert.strictEqual(pp.firstUrl, 'mp-step2.html', 'Fill clicked Next on page 1');
  assert.deepStrictEqual(pp.page2, { auth: 'yes', file: 'resume.pdf' });
  assert.match(pp.first, /AI step failed|need/);
  assert.strictEqual(pp.secondUrl, 'mp-step3.html');
  assert.match(pp.second, /last page: check everything, then press Submit yourself/i);
  assert.strictEqual(c.submits, 0, 'Submit was never pressed');

  // Claude Code control (agent.js): the door, a whole application by refs,
  // an out-of-process iframe, and no typing into password fields.
  const ag = c.agent;
  assert.strictEqual(ag.wrongKey, 401, 'a wrong access key is refused');
  assert.strictEqual(ag.fromPage, 403, 'a request from a web page is refused');
  assert.strictEqual(ag.server, 'jobbrowser');
  assert.strictEqual(ag.notification, 202);
  assert.ok(ag.lists, 'snapshot lists fields with type, label, value and required');
  assert.ok(ag.validation, 'a real click ran the page\'s own validation');
  assert.ok(ag.page2 && ag.page3, 'the application moved through every page');
  assert.match(ag.checked, /now checked/);
  assert.match(ag.upload, /Attached Taylor_Rivera_Resume\.pdf/);
  assert.ok(ag.password.error && /password/i.test(ag.password.text), 'it refuses to type a password');
  assert.ok(ag.frameRef, 'fields inside an iframe get frame refs');
  assert.match(ag.frameClick, /Clicked button "Next"/, 'a click lands inside the out-of-process iframe (mouse, or script when the window is covered)');
  assert.deepStrictEqual(ag.frameState, { fn: 'Grace', err: 'Please complete all required fields.' });
  assert.ok(ag.popup && ag.popupSnapshot, 'a pop-up window a job tab opens is listed and readable');
  assert.strictEqual(ag.unknown, true);
  assert.strictEqual(ag.closed, 'closed', 'turned off means nothing listens');

  // Job Site Accounts: account created on the first visit, signed in on the second, then the form.
  const ac = c.accounts;
  assert.deepStrictEqual(JSON.parse(ac.user), { email: 'taylor@example.com', pw: 'Job-Sites-Only-42!', name: 'Taylor Rivera' }, 'the account was created with the saved email, password and names');
  assert.strictEqual(ac.first.url, 'mp-step2.html', 'after creating the account it filled the form and moved on');
  assert.ok(ac.first.steps.some(t => /Account created/.test(t)), ac.first.steps.join(' | '));
  assert.strictEqual(ac.second.url, 'mp-step2.html');
  assert.strictEqual(ac.signins, '1', 'the second time it signed in');
  assert.ok(ac.second.steps.some(t => /^Signed in$/.test(t)), ac.second.steps.join(' | '));
  assert.deepStrictEqual(ac.sites, ['127.0.0.1']);
  assert.strictEqual(ac.stuck.presses, '1', 'a sign-up that does not go through is pressed once, never again (Continue included)');
  assert.match(ac.stuck.message, /did not move on\. The page says: Password must include 1 special character/);
  assert.match(ac.stuck.after, /will not press its button again/);
  assert.ok(!ac.allSteps.some(t => t.includes('Job-Sites-Only-42!')), 'the password is never in the step log');
  // Workday-like: social landing → "Sign in with email" → React-like fields → signed in; never a social button.
  assert.strictEqual(ac.wdSignIn.signins, '1', 'signed in through the email button and React-like fields: ' + ac.wdSignIn.steps.join(' | ') + ac.wdSignIn.message);
  assert.strictEqual(ac.wdSignIn.social, null, 'no social button was pressed');
  assert.deepStrictEqual(ac.guard, { plain: '', native: 'native@example.com' }, 'a plain .value assignment is ignored by the guard, setValue is not');
  // No account yet: the wrong-password message switches to Create Account once, then waits for the emailed link.
  assert.strictEqual(ac.wdNoAccount.creates, '1', 'account created exactly once: ' + ac.wdNoAccount.message);
  assert.strictEqual(ac.wdNoAccount.social, null);
  assert.match(ac.wdNoAccount.message, /check your email for a verification link/i, 'with no Gmail connected it hands over');
  // An account was made here before: stop, no second one.
  assert.strictEqual(ac.wdCreatedBefore.creates, null, 'no second account');
  assert.match(ac.wdCreatedBefore.message, /created here earlier/);
  assert.ok(!ac.wdSteps.some(t => t.includes('Job-Sites-Only-42!')), 'the password is never in the step log');

  // Browser basics
  assert.deepStrictEqual(c.browser, {
    resolveSearch: true, resolveHost: true, suggest: ['mp-step1.html', 'mp-step2.html', 'mp-step3.html'],
    bookmarked: true, unbookmarked: true, findMatches: 1, reopened: true, errorPage: true, download: true, panelDownload: true, popupWindow: true
  });
});
