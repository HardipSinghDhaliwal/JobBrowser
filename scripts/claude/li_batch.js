// LinkedIn like before: search (Easy Apply, past week, chosen areas + remote), then apply one by one; submit only when nothing is left.
const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js'); const { makeLinkedIn } = require(R + 'linkedin.js'); const finder = require(R + 'finder.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap); const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const li = makeLinkedIn(call, makeFixups(call));
  const work = Number(/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' }))[1]);
  const cfg = { minHourly: 30, remoteOk: true, areas: ap.areas.split(',').map(s => s.trim()), searches: (process.env.Q || '').split('|').filter(Boolean).length ? process.env.Q.split('|') : undefined, starts: (process.env.STARTS || '0').split(',').map(Number) };
  const { jobs } = await li.search(cfg, work, (p) => console.log('…', p));
  console.log('FOUND', jobs.length);
  let n = 0;
  for (const job of jobs) {
    if (n >= Number(process.env.MAX || 25)) break;
    const tab = Number(/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' }))[1]);
    let r;
    try { r = await li.prepare(job, tab, v, rules); } catch (e) { console.log('ERR', job.url, e.message.slice(0, 120)); continue; }
    const name = `${r.title || job.title} · ${r.company || ''}`.slice(0, 90);
    if (r.status === 'skipped') { console.log('SKIP ·', name, '·', r.note); await call('close_tab', { tab }).catch(() => {}); continue; }
    if (process.env.SKIPCO && new RegExp(process.env.SKIPCO, 'i').test(r.company || '')) { console.log('SKIP (handled before) ·', name); await call('close_tab', { tab }).catch(() => {}); continue; }
    if (finder.SPAM.test(r.company || '')) { console.log('SKIP (aggregator) ·', name); await call('close_tab', { tab }).catch(() => {}); continue; }
    if (r.title && !finder.titleFits(r.title)) { console.log('SKIP (not a fit once opened) ·', name); await call('close_tab', { tab }).catch(() => {}); continue; }
    if (r.status !== 'ready') { console.log(`NEEDS ME · tab ${tab} · ${name} · ${(r.todo || []).join('; ')} ${r.note || ''}`); if (process.env.STOP) break; continue; }
    const essays = (await call('snapshot', { tab, text_limit: 0 })).split('\n').filter(l => /textbox/.test(l) && /value="[^"]{120,}/.test(l));
    if (essays.length) { console.log(`ESSAY · tab ${tab} · ${name}\n` + essays.map(l => '    ✎ ' + l.slice(0, 230)).join('\n')); if (process.env.STOP) break; continue; }
    const s = await li.submit(tab);
    console.log(`${s.result.toUpperCase()} · ${name}${s.detail ? ' · ' + s.detail : ''}${s.result === 'submitted' ? '' : ' · tab ' + tab}`);
    if (s.result === 'submitted') { n++; await call('close_tab', { tab }).catch(() => {}); }
    await sleep(40000 + Math.random() * 30000);
  }
  console.log('DONE, submitted', n);
})().catch(e => console.log('ERR', e.message));
