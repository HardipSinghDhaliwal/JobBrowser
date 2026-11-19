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
  aiProvider: 'claude', qualityProvider: 'claude', apiKey: 'not-a-real-key', resume: 'Software engineer, 4 years.', resumeSource: 'text'
};

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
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

async function run({ tabs, store }) {
  const out = { ok: false, checks: {} };
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  try {
    store.local.set(PROFILE);
    await loaded(tabs.panel.webContents);
    await sleep(800);
    out.checks.panelBridge = await tabs.panel.webContents.executeJavaScript('typeof chrome.storage.local.get === "function" && !!document.getElementById("fillBtn")');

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
    out.ok = true;
  } catch (e) {
    out.error = e.message;
  } finally {
    server.close();
  }
  process.stdout.write('SMOKE_RESULT ' + JSON.stringify(out) + '\n');
}

module.exports = { run };
