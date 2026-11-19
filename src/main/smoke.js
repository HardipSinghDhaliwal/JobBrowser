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

async function run({ tabs, store, runner, browser }) {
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
