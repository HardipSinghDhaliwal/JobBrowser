// smoke.js — scripted checks against the real app (JOBBROWSER_SMOKE=<dir>).
// Loaded only in that mode, from an unpackaged checkout. Serves tests/pages
// on 127.0.0.1, saves a fake profile, drives the side panel's Fill button,
// reads the job tab back, and prints one line: SMOKE_RESULT {json}.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PAGES = path.join(__dirname, '..', '..', 'tests', 'pages');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const PROFILE = {
  fullName: 'Taylor Rivera', email: 'taylor@example.com', phone: '555-010-0199', city: 'Fresno', state: 'CA',
  workAuth: 'U.S. citizen; no sponsorship needed.', isOver18: 'Yes', ssn: '999-12-3456',
  aiProvider: 'claude', qualityProvider: 'claude', apiKey: 'not-a-real-key', resume: 'Software engineer, 4 years.', resumeSource: 'text',
  pdfBase64: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n').toString('base64'), pdfName: 'resume.pdf'
};
const submits = { n: 0 };

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/submit') { submits.n++; res.writeHead(204).end(); return; }
      if (req.url === '/file.txt') { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="notes.txt"' }); res.end('hello'); return; }
      if (req.url === '/popup.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<button id=o onclick="window.open(\'about:blank\', \'login\', \'width=400,height=500\')">o</button>'); return; }
      const name = path.basename(new URL(req.url, 'http://x').pathname);
      const file = path.join(PAGES, name);
      if (!name.endsWith('.html') || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(file));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function until(fn, ms = 30000, step = 250) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

const loaded = (wc) => new Promise((r) => { if (!wc.isLoading()) r(); else wc.once('did-stop-loading', r); });

async function fillOn(tabs, url) {
  const tab = tabs.get(tabs.create(url).id);
  await loaded(tab.view.webContents);
  await sleep(400);
  const panel = tabs.panel.webContents;
  await panel.executeJavaScript('document.getElementById("status").textContent = ""; document.getElementById("fillBtn").click(); true');
  const status = await until(async () => {
    const t = await panel.executeJavaScript('document.getElementById("status").textContent');
    return /filled|No fillable|failed|❌/.test(t) && !/Reading|Asking|Filling/.test(t) ? t : null;
  }, 45000);
  return { tab, status };
}

async function applyChecks(tabs, store, runner, base, out) {
  const states = [];
  const waitState = (pred, ms = 60000) => until(async () => { const s = runner.state(); states.push(s.status); return pred(s) ? s : null; }, ms, 300);
  const tab = tabs.get(tabs.create(base + 'mp-step1.html').id);
  await loaded(tab.view.webContents);
  await sleep(300);
  store.local.set({ resumeSource: 'pdf' });
  runner.start(tab);
  let s = await waitState(x => x.status === 'review' || x.status === 'stopped');
  out.checks.apply1 = { status: s && s.status, message: s && s.message, url: tab.view.webContents.getURL().replace(base, '') };
  out.checks.apply1Page = await tab.frames.evaluate(0, `({ auth: (document.querySelector('[name=auth]:checked') || {}).value || null,
    spons: (document.querySelector('[name=spons]:checked') || {}).value || null, file: cv.files[0] ? cv.files[0].name : null, why: why.value })`);
  await runner.undoPage();
  out.checks.afterUndo = await tab.frames.evaluate(0, `({ auth: (document.querySelector('[name=auth]:checked') || {}).value || null,
    spons: (document.querySelector('[name=spons]:checked') || {}).value || null, file: cv.files.length })`);
  // The candidate writes the essay themselves, then presses Continue.
  await tab.frames.evaluate(0, `why.value = 'Because I use Acme every day.'; true`);
  runner.continueAfterReview();
  s = await waitState(x => (x.status === 'review' || x.status === 'stopped') && /Last page|stopped|went wrong|need you|did not/i.test(x.message), 60000);
  out.checks.apply2 = { status: s && s.status, message: s && s.message, url: tab.view.webContents.getURL().replace(base, '') };
  out.checks.summary = await tab.frames.evaluate(0, 'document.getElementById("summary") ? summary.textContent : null');
  out.checks.tracker = (store.local.get('jobs').jobs || []).map(j => ({ url: j.url.replace(base, ''), status: j.status, source: j.source }));
  out.checks.steps = (runner.state().steps || []).map(x => x.text);
  runner.continueAfterReview();
  out.checks.final = runner.state().status;

  for (const page of ['mp-login.html', 'mp-captcha.html']) {
    const t = tabs.get(tabs.create(base + page).id);
    await loaded(t.view.webContents);
    await sleep(300);
    runner.start(t);
    const r = await waitState(x => x.status === 'review' || x.status === 'stopped', 30000);
    out.checks[page] = r && r.message;
    out.checks[page + ':filled'] = await t.frames.evaluate(0, `[...document.querySelectorAll('input')].map(i => i.value).join('|')`);
  }
  out.checks.submits = submits.n;
}

async function browserChecks(tabs, browser, base, out) {
  const { BrowserWindow, app } = require('electron');
  const c = {};
  c.resolveSearch = browser.resolve('software engineer jobs').startsWith('https://www.google.com/search?q=software%20engineer%20jobs');
  c.resolveHost = browser.resolve('jobs.lever.co/acme') === 'https://jobs.lever.co/acme';
  // history + suggestions, after visiting pages
  c.suggest = browser.suggest('mp-step').map(x => x.url.replace(base, '')).sort();
  // bookmarks
  const t = tabs.get(tabs.create(base + 'conditional.html').id);
  await loaded(t.view.webContents);
  browser.toggleBookmark(t);
  c.bookmarked = browser.isBookmarked(base + 'conditional.html');
  browser.toggleBookmark(t);
  c.unbookmarked = !browser.isBookmarked(base + 'conditional.html');
  // find in page
  const found = new Promise(r => t.view.webContents.once('found-in-page', (_e, res) => r(res.matches)));
  browser.find('City');
  c.findMatches = await Promise.race([found, sleep(3000).then(() => -1)]);
  browser.find('');
  // reopen closed tab
  const n = tabs.order.length;
  tabs.close(t.id);
  browser.reopenClosed();
  await sleep(300);
  c.reopened = tabs.order.length === n && tabs.list().some(x => x.url === base + 'conditional.html');
  // an address that will not load gets an error page, keeping the address
  const bad = tabs.get(tabs.create('http://127.0.0.1:9/').id);
  await until(async () => (bad.failedUrl ? true : null), 10000);
  c.errorPage = tabs.info(bad).title === 'Page not loaded' && tabs.info(bad).url === 'http://127.0.0.1:9/';
  // downloads land in the downloads folder
  const d = tabs.get(tabs.create(base + 'conditional.html').id);
  await loaded(d.view.webContents);
  d.view.webContents.downloadURL(base + 'file.txt');
  const file = path.join(app.getPath('downloads'), 'notes.txt');
  c.download = !!(await until(async () => (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === 'hello') || null, 10000));
  // the side panel's downloads (Compile & Download uses downloadBase64)
  await tabs.panel.webContents.executeJavaScript(`downloadBase64(${JSON.stringify(Buffer.from('%PDF-1.4 test').toString('base64'))}, 'Panel_Test.pdf', 'application/pdf'); true`);
  const pf = path.join(app.getPath('downloads'), 'Panel_Test.pdf');
  c.panelDownload = !!(await until(async () => fs.existsSync(pf) || null, 10000));
  // a sign-in style popup is a real window; plain links become tabs
  const p = tabs.get(tabs.create(base + 'popup.html').id);
  await loaded(p.view.webContents);
  const before = BrowserWindow.getAllWindows().length;
  await p.view.webContents.executeJavaScript('document.getElementById("o").click(); true', true);
  c.popupWindow = !!(await until(async () => (BrowserWindow.getAllWindows().length > before) || null, 5000));
  BrowserWindow.getAllWindows().slice(before).forEach(w => w.destroy());
  // the session is saved for next launch
  browser.saveSession();
  out.checks.browser = c;
}

// The side panel's Fill on a multi-page form: walks pages, stops for what
// only the candidate can answer, picks up again, never submits.
async function panelPagesChecks(tabs, store, base, out) {
  const c = {};
  store.local.set({ resumeSource: 'pdf', fillAllPages: true });
  const tab = tabs.get(tabs.create(base + 'mp-step1.html').id);
  await loaded(tab.view.webContents);
  await sleep(500);
  const panel = tabs.panel.webContents;
  const press = () => panel.executeJavaScript('document.getElementById("status").textContent = ""; document.getElementById("fillBtn").click(); true');
  const settled = () => until(async () => {
    const t = await panel.executeJavaScript('document.getElementById("fillBtn").textContent + "|" + document.getElementById("status").textContent');
    return /^Fill This Application\|./.test(t) ? t.split('|')[1] : null;
  }, 90000, 400);
  await press();
  c.first = await settled();
  c.firstUrl = tab.view.webContents.getURL().replace(base, '');
  c.page2 = await tab.frames.evaluate(0, `({ auth: (document.querySelector('[name=auth]:checked') || {}).value || null, file: cv.files[0] ? cv.files[0].name : null })`);
  await tab.frames.evaluate(0, `why.value = 'Because I use Acme every day.'; true`);
  await press();
  c.second = await settled();
  c.secondUrl = tab.view.webContents.getURL().replace(base, '');
  out.checks.panelPages = c;
}

// Job Site Accounts (accounts.js): Apply on a sign-in wall creates the
// account the first time, signs in the next, and goes on to the form.
async function accountChecks(tabs, runner, browserData, base, out) {
  const c = {};
  browserData.local.set({ accountsOn: true, accountEmail: 'taylor@example.com', accountPassword: 'Job-Sites-Only-42!' });
  const waitState = (pred, ms = 60000) => until(async () => { const s = runner.state(); return pred(s) ? s : null; }, ms, 300);
  for (const round of ['first', 'second']) {
    const t = tabs.get(tabs.create(base + 'acct-start.html').id);
    await loaded(t.view.webContents);
    await sleep(300);
    runner.start(t);
    const s = await waitState(x => x.status === 'review' || x.status === 'stopped' || x.status === 'done');
    c[round] = { url: t.view.webContents.getURL().replace(base, ''), steps: (s.steps || []).map(x => x.text).filter(x => /account|Signed in|sign/i.test(x)) };
    runner.stop();
    if (round === 'first') {
      c.user = await t.frames.evaluate(0, 'localStorage.getItem("user")');
      c.signins = null;
    } else c.signins = await t.frames.evaluate(0, 'localStorage.getItem("signins")');
    c.allSteps = (c.allSteps || []).concat((s.steps || []).map(x => x.text));
  }
  // A sign-up page that never accepts: one press, then hand over with the page's own error.
  const st = tabs.get(tabs.create(base + 'acct-stuck.html').id);
  await loaded(st.view.webContents);
  await sleep(300);
  runner.start(st);
  const ss0 = await waitState(x => x.status === 'review' || x.status === 'stopped');
  const ss = ss0 && JSON.parse(JSON.stringify(ss0));   // state() is live: copy it before Continue changes it
  runner.continueAfterReview();            // the person presses Continue without fixing it
  await sleep(4000);
  c.stuck = { message: ss && ss.message, steps: (ss && ss.steps || []).map(x => x.text), after: runner.state().message, presses: await st.frames.evaluate(0, 'localStorage.getItem("presses")') };
  runner.stop();
  c.sites = Object.keys(browserData.local.get('accountSites').accountSites || {});
  // Workday-like sign-in (acct-workday.html): social landing, React-like fields, wrong password, verify state.
  const wd = async (setup, sites) => {
    browserData.local.set({ accountSites: sites });
    const t = tabs.get(tabs.create(base + 'acct-workday.html').id);
    await loaded(t.view.webContents);
    await t.frames.evaluate(0, setup);
    await t.frames.evaluate(0, 'location.reload(), true');
    await sleep(1200);
    runner.start(t);
    const s0 = await waitState(x => x.status === 'review' || x.status === 'stopped' || x.status === 'done');
    const s = JSON.parse(JSON.stringify(s0));
    runner.stop();
    const ls = await t.frames.evaluate(0, '({ signins: localStorage.getItem("wdsignins"), creates: localStorage.getItem("wdcreates"), social: localStorage.getItem("wdsocial") })');
    return { ...ls, url: t.view.webContents.getURL().replace(base, ''), message: s.message, steps: (s.steps || []).map(x => x.text) };
  };
  const clear = 'localStorage.removeItem("wdsignins"); localStorage.removeItem("wdcreates"); localStorage.removeItem("wdsocial"); localStorage.removeItem("wduser"); true';
  const user = `localStorage.setItem("wduser", JSON.stringify({ email: "taylor@example.com", pw: "Job-Sites-Only-42!" })); true`;
  c.wdSignIn = await wd(clear + ';' + user, {});
  c.wdNoAccount = await wd(clear, {});
  c.wdCreatedBefore = await wd(clear, { '127.0.0.1': { email: 'taylor@example.com', created: true } });
  // The fields' own React-like guard: a plain .value assignment is ignored, the helper's setValue is not.
  const g = tabs.get(tabs.create(base + 'acct-workday.html').id);
  await loaded(g.view.webContents);
  await g.frames.evaluate(0, 'viaemail.click(), true');
  const { authSrc } = require('./accounts');
  const an = await g.frames.evaluate(0, authSrc('analyze'));
  const em = an.fields.find(f => f.role === 'email');
  await g.frames.evaluate(0, 'sie.value = "plain@example.com", true');
  const plain = await g.frames.evaluate(0, 'document.body.dataset.sie || ""');
  await g.frames.evaluate(0, authSrc('setValue', em.n, 'native@example.com'));
  c.guard = { plain, native: await g.frames.evaluate(0, 'document.body.dataset.sie || ""') };
  c.wdSteps = [].concat(c.wdSignIn.steps, c.wdNoAccount.steps, c.wdCreatedBefore.steps);
  browserData.local.set({ accountsOn: false });
  out.checks.accounts = c;
}

// Claude Code's control (agent.js), over real HTTP: the door checks, then a
// three-page application driven only through refs from snapshot, a form in
// an out-of-process iframe, and a password field it must refuse.
async function agentChecks({ tabs, store, runner, worker, browserData }, base, out) {
  const { app } = require('electron');
  const { makeAgent } = require('./agent');
  const agent = makeAgent({ tabs, runner, worker, store, data: browserData, userData: app.getPath('userData'), report: () => {}, port: 0 });
  const { port } = await agent.start();
  const url = `http://127.0.0.1:${port}/mcp`;
  let id = 0;
  const post = (body, headers = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + agent.key(), ...headers } });
  const tool = async (name, args = {}) => {
    const r = await (await post({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })).json();
    return { error: !!r.result.isError, text: r.result.content[0].text || '' };
  };
  const ref = (snap, re) => { const m = snap.split('\n').find(l => re.test(l)); return m ? /^\[([fe\d]+)\]/.exec(m)[1] : null; };
  const c = {};
  const ping = { jsonrpc: '2.0', id: 0, method: 'ping' };
  c.wrongKey = (await post(ping, { authorization: 'Bearer nope' })).status;
  c.fromPage = (await post(ping, { origin: 'https://evil.example' })).status;
  const init = await (await post({ jsonrpc: '2.0', id: ++id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } })).json();
  c.server = init.result.serverInfo.name;
  c.notification = (await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status;

  await tool('open_tab', { url: base + 'mp-step1.html' });
  let snap = (await tool('snapshot')).text;
  c.lists = /textbox\(email\) "Email \*" value="" required/.test(snap) && /button "Next"/.test(snap);
  await tool('type', { ref: ref(snap, /"First name \*"/), text: 'Ada' });
  await tool('type', { ref: ref(snap, /"Last name \*"/), text: 'Lovelace' });
  await tool('click', { ref: ref(snap, /button "Next"/) });
  c.validation = (await tool('snapshot')).text.includes('Please complete all required fields.');
  await tool('type', { ref: ref(snap, /"Email \*"/), text: 'ada@example.com' });
  c.page2 = (await tool('click', { ref: ref(snap, /button "Next"/) })).text.includes('mp-step2.html');
  snap = (await tool('snapshot')).text;
  c.checked = (await tool('set_checked', { ref: ref(snap, /radio "Yes" in "Are you legally authorized/), checked: true })).text;
  await tool('set_checked', { ref: ref(snap, /radio "No" in "Will you now or in the future/), checked: true });
  c.upload = (await tool('upload_file', { ref: ref(snap, /file "Resume\/CV \*"/), resume: true })).text;
  await tool('type', { ref: ref(snap, /"Why do you want to work at Acme\? \*"/), text: 'Because I use Acme every day.' });
  c.page3 = (await tool('click', { ref: ref(snap, /button "Continue"/) })).text.includes('mp-step3.html');

  await tool('open_tab', { url: base + 'mp-login.html' });
  snap = (await tool('snapshot')).text;
  c.password = await tool('type', { ref: ref(snap, /textbox\(password\)/), text: 'hunter2' });

  await tool('open_tab', { url: base + 'agent-frame.html' });
  await tool('wait_for', { seconds: 1.5 });
  snap = (await tool('snapshot')).text;
  const fr = ref(snap, /"First name \*"/);
  c.frameRef = /^f\d+e\d+$/.test(fr || '');
  await tool('type', { ref: fr, text: 'Grace' });
  c.frameClick = (await tool('click', { ref: ref(snap, /^\[f\d+e\d+\] button "Next"/) })).text;
  const t = tabs.activeJob();
  const inner = (await t.frames.frames()).find(f => f.url.includes('localhost'));
  c.frameState = inner && await t.frames.evaluate(inner.frameId, '({ fn: fn.value, err: err.textContent })');
  // A pop-up window (Indeed Apply opens one): listed, readable, closable.
  await tool('open_tab', { url: base + 'popup.html' });
  snap = (await tool('snapshot')).text;
  const opened = /use tab (\d+)/.exec((await tool('click', { ref: ref(snap, /button "o"/) })).text);
  c.popup = !!opened && (await tool('list_tabs')).text.includes(`[${opened[1]}] pop-up window from tab`);
  c.popupSnapshot = opened && !(await tool('snapshot', { tab: Number(opened[1]) })).error;
  if (opened) await tool('close_tab', { tab: Number(opened[1]) });
  c.unknown = (await tool('no_such_tool')).error;
  agent.close();
  c.closed = await fetch(url, { method: 'POST' }).then(() => 'open', () => 'closed');
  out.checks.agent = c;
}

async function run({ tabs, store, runner, browser, worker, browserData }) {
  const out = { ok: false, checks: {} };
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  try {
    store.local.set(PROFILE);
    await loaded(tabs.panel.webContents);
    await sleep(800);
    // The toolbar: idle means idle (no redraw loop), and + opens a tab.
    let updates = 0;
    const orig = tabs.shellState.bind(tabs);
    tabs.shellState = () => { updates++; orig(); };
    await sleep(1500);
    out.checks.idleToolbarUpdates = updates;
    tabs.shellState = orig;
    const before = tabs.order.length;
    await tabs.shell.webContents.executeJavaScript('document.getElementById("newtab").click(); true');
    await sleep(600);
    out.checks.plusOpensTab = tabs.order.length === before + 1;
    out.checks.panelBridge = await tabs.panel.webContents.executeJavaScript('typeof chrome.storage.local.get === "function" && !!document.getElementById("fillBtn") && !!document.getElementById("tailorMakeDefaultBtn") && typeof JafDefaultResume === "object"');

    const c = await fillOn(tabs, base + 'conditional.html');
    out.checks.jobTabHasNoBridge = await c.tab.view.webContents.executeJavaScript('typeof window.jbBridge === "undefined" && typeof window.chrome?.storage === "undefined" && typeof require === "undefined"');
    out.checks.conditionalStatus = c.status;
    out.checks.conditional = await c.tab.frames.evaluate(0, `({ fn: fn.value, city: city.value, ph: ph.value, ex: (document.getElementById('ex') || {}).value || null,
      a18: (document.querySelector('[name=a18]:checked') || {}).value || null, mgr: (document.querySelector('[name=m]:checked') || {}).value || null })`);

    const a = await fillOn(tabs, base + 'adversarial.html');
    out.checks.adversarialStatus = a.status;
    out.checks.adversarial = await a.tab.frames.evaluate(0, `({ fn: fn.value, cm: cm.value, ssn: ssn.value, hp: hp.value, hp2: hp2.value })`);

    const k = await fillOn(tabs, base + 'combobox.html');
    out.checks.combobox = await k.tab.frames.evaluate(0, '({ c: country.value, s: school.value, l: loc.value })');
    if (process.env.JOBBROWSER_SMOKE_APPLY !== '0') await applyChecks(tabs, store, runner, base, out);
    await browserChecks(tabs, browser, base, out);
    await panelPagesChecks(tabs, store, base, out);
    await agentChecks({ tabs, store, runner, worker, browserData }, base, out);
    await accountChecks(tabs, runner, browserData, base, out);
    if (process.env.JOBBROWSER_SMOKE_SHOTS) {   // pictures of the extension pages, for a person to look at
      const dir = process.env.JOBBROWSER_SMOKE_SHOTS;
      const shoot = async (wc, name) => { await sleep(1200); const img = await wc.capturePage(); fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG()); };
      await tabs.panel.webContents.executeJavaScript('document.getElementById("status").textContent=""; document.getElementById("status").className=""; true');
      await shoot(tabs.panel.webContents, 'panel');
      await tabs.panel.webContents.executeJavaScript('document.getElementById("tailorToggleBtn").click(); true');
      await shoot(tabs.panel.webContents, 'panel-tailor');
      for (const page of ['options', 'tracker']) {
        const t = tabs.get(tabs.create('jb://ext/' + page + '.html').id);
        await loaded(t.view.webContents);
        await shoot(t.view.webContents, page);
      }
    }
    if (process.env.JOBBROWSER_SMOKE_SHOT) {   // a picture of the toolbar, for a person to look at
      browser.toggleBookmark(tabs.get(tabs.create(base + 'mp-step1.html').id));
      await sleep(1500);
      const img = await tabs.shell.webContents.capturePage({ x: 0, y: 0, width: tabs.win.getContentSize()[0], height: 112 });
      fs.writeFileSync(process.env.JOBBROWSER_SMOKE_SHOT, img.toPNG());
    }
    out.ok = true;
  } catch (e) {
    out.error = e.message;
  } finally {
    server.close();
  }
  process.stdout.write('SMOKE_RESULT ' + JSON.stringify(out) + '\n');
}

module.exports = { run };
