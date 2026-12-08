// Indeed like before: search, then Indeed Apply one by one; submit only when nothing is left; stop at the daily limit.
const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js'); const { makeIndeed } = require(R + 'indeed.js'); const finder = require(R + 'finder.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap); const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const ind = makeIndeed(call, makeFixups(call));
  let work = Number(/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' }))[1]);
  const cfg = { minHourly: 30, remoteOk: true, areas: ['San Francisco Bay Area'] };
  const r0 = await ind.search(cfg, work, (p) => console.log('…', p));
  const jobs = r0.jobs.filter(j => finder.titleFits(j.title) && !finder.SPAM.test(j.title));
  console.log('FOUND', r0.jobs.length, 'fitting titles', jobs.length, r0.blocked ? 'BLOCKED by Cloudflare' : '');
  let n = 0;
  for (const job of jobs) {
    if (n >= Number(process.env.MAX || 15)) break;
    let r;
    try { r = await ind.prepare(job, work, v, rules); } catch (e) { console.log('ERR', job.url, e.message.slice(0, 120)); continue; }
    const name = `${r.title} · ${r.company}`.slice(0, 90);
    if (r.limit) { console.log('LIMIT · Indeed daily apply limit reached; stopping.'); break; }
    if (r.status === 'skipped') { console.log('SKIP ·', name, '·', r.note); continue; }
    if (finder.SPAM.test(r.company || '') || !finder.titleFits(r.title || '')) { console.log('SKIP (not a fit) ·', name); continue; }
    if (r.status === 'submitted') { console.log('SUBMITTED ·', name); n++; continue; }
    if (r.status !== 'ready') { console.log(`NEEDS ME · ${name} · ${(r.todo || []).join('; ')} ${r.note || ''}`); const t = Number(/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' }))[1]); process.stdout.write(`   (left in tab ${work})\n`); work = t; continue; }
    const s = await ind.submit(work);
    console.log(`${s.result.toUpperCase()} · ${name}`);
    if (s.result === 'submitted') n++;
    else { console.log(`   (left in tab ${work})`); }
    await sleep(60000 + Math.random() * 30000);
  }
  console.log('DONE, submitted', n);
})().catch(e => console.log('ERR', e.message));
