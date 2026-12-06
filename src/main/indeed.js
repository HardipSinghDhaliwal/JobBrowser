// indeed.js — Indeed as an Autopilot source (off unless the person switches it on).
//
//   search    Indeed's job search in a work tab, a few searches with pauses
//             (fast searching trips Cloudflare), real listings only (jk ids)
//   prepare   opens the job; skips it when Indeed's daily apply limit shows or
//             it only applies on the company's site; presses Apply and answers
//             each Indeed Apply page (fixups.js), pressing Continue, until the
//             review page with an enabled Submit button
//   submit    presses "Submit your application"
// It stops for a visible CAPTCHA and for the "Preparing review" hold, which
// only clears when the person looks at the tab.

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const refOf = (l) => /^\[(\w+)\]/.exec(l)[1];
const SEARCHES = ['help desk', 'IT support specialist', 'desktop support', 'technical support', 'systems administrator', 'IT technician'];
const BLOCKED = /Additional Verification Required|Just a moment\.\.\./;

function makeIndeed(call, fix) {
  const snap = async (tab) => (await call('snapshot', { tab, text_limit: 0 })).split('\n');
  const act = (name, args) => call(name, args).catch(() => null);

  async function search(cfg, tab, onProgress = () => {}) {
    const out = [], seen = new Set();
    const places = [(cfg.areas && cfg.areas[0]) ? `${cfg.areas[0]}, CA` : 'San Francisco Bay Area, CA'];
    if (cfg.remoteOk !== false) places.push('Remote');
    let n = 0;
    for (const l of places) for (const q of SEARCHES) {
      onProgress(`Indeed: ${q} · ${l}`);
      await act('navigate', { tab, url: `https://www.indeed.com/jobs?q=${encodeURIComponent(q)}&l=${encodeURIComponent(l)}&radius=35&fromage=7` });
      await sleep(4000);
      const lines = await snap(tab);
      if (BLOCKED.test(lines.join('\n'))) return { jobs: out, blocked: true };
      for (const line of lines) {
        const m = /"full details of (.*)" → .*[?&]jk=([0-9a-f]{16})/.exec(line);
        if (!m || seen.has(m[2])) continue;
        seen.add(m[2]);
        out.push({ id: 'indeed:' + m[2], ats: 'indeed', board: 'indeed', company: '', title: m[1].trim(), location: l, pay: null, hourly: null,
          url: `https://www.indeed.com/viewjob?jk=${m[2]}`, applyUrl: `https://www.indeed.com/viewjob?jk=${m[2]}`, description: '' });
      }
      if (++n < places.length * SEARCHES.length) await sleep(9000);
    }
    return { jobs: out, blocked: false };
  }

  // → { status: 'ready' | 'needs-you' | 'skipped' | 'submitted', note, todo, changes, company, title, location, limit? }
  async function prepare(job, tab, v, rules) {
    await act('navigate', { tab, url: job.url });
    await sleep(3500);
    const t = await call('page_text', { tab, limit: 20000 });
    const head = (t.split('Start of main content')[1] || '').split('\n').map(x => x.trim()).filter(x => x && !/^(Search|Save|·|-)$/.test(x));
    const info = { title: head[0] || job.title, company: head[1] || '', location: head[2] || job.location };
    if (/daily apply limit/i.test(t)) return { ...info, status: 'skipped', note: 'Indeed\'s daily apply limit is reached; try tomorrow.', limit: true };
    const lines = await snap(tab);
    const apply = lines.find(l => /(link|button) "(Apply with Indeed|Apply now|Easily apply)/.test(l));
    if (!apply) return { ...info, status: 'skipped', note: /company site/i.test(t) ? 'Applies on the company\'s own site.' : 'No Indeed Apply button.' };
    await act('click', { tab, ref: refOf(apply) });
    const changes = [];
    let todo = [], lastUrl = '', same = 0, stall = 0;
    for (let i = 0; i < 40; i++) {
      await sleep(3500);
      const s = await snap(tab), url = s[0];
      const find = (re) => { const l = s.find(x => re.test(x)); return l && refOf(l); };
      if (/post-apply/.test(url) || s.some(x => /has been submitted/.test(x))) return { ...info, status: 'submitted', changes };
      if (/review-module/.test(url)) {
        if (s.some(x => /button "Submit your application" disabled/.test(x)) && s.some(x => /I'm not a robot/.test(x))) return { ...info, status: 'needs-you', note: 'Indeed shows a CAPTCHA: tick it in the tab, then press Submit.', changes };
        if (find(/button "Submit your application"(?! disabled)/)) return { ...info, status: 'ready', changes, todo: [] };
        if (++stall > 10) return { ...info, status: 'needs-you', note: 'Indeed is holding it at "Preparing review": open the tab, then press Submit.', changes };
        continue;
      }
      if (/viewjob|indeed\.com\/(jobs|m\/)/.test(url)) { const r = find(/(link|button) "(Apply with Indeed|Apply now|Easily apply)/); if (r) await act('click', { tab, ref: r }); continue; }
      const anyway = find(/button "Apply anyway"/);
      if (anyway) { await act('click', { tab, ref: anyway }); continue; }
      same = url === lastUrl ? same + 1 : 0; lastUrl = url;
      const r = await fix.fixForm(tab, v, rules);
      changes.push(...r.changes); todo = r.todo;
      if (same >= 3) return { ...info, status: 'needs-you', note: '', todo: todo.length ? todo : ['A page did not move on: check it in the tab.'], changes };
      const next = (await snap(tab)).find(x => /button "(Continue[^"]*|Review your application|Next)"$/.test(x));
      if (next) await act('click', { tab, ref: refOf(next) });
    }
    return { ...info, status: 'needs-you', note: 'Too many pages.', todo, changes };
  }

  async function submit(tab) {
    const s = await snap(tab);
    const b = s.find(x => /button "Submit your application"$/.test(x));
    if (!b) return { result: 'none' };
    await act('click', { tab, ref: refOf(b) });
    for (let i = 0; i < 8; i++) {
      await sleep(2500);
      const s2 = await snap(tab);
      if (/post-apply/.test(s2[0]) || s2.some(x => /has been submitted/.test(x))) return { result: 'submitted' };
      if (s2.some(x => /I'm not a robot/.test(x))) return { result: 'captcha' };
    }
    return { result: 'unclear' };
  }

  return { search, prepare, submit };
}

module.exports = { makeIndeed };
