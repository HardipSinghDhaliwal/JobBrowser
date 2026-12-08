const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js'); const { makeIndeed } = require(R + 'indeed.js'); const finder = require(R + 'finder.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap); const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const ind = makeIndeed(call, makeFixups(call));
  for (const url of process.argv.slice(2)) {
    const tab = Number(/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' }))[1]);
    const t0 = await (async () => { await call('navigate', { tab, url }); await sleep(4000); return call('page_text', { tab, limit: 3000 }); })();
    if (/Additional Verification Required|Just a moment/.test(t0)) { console.log('BLOCKED by Cloudflare · tab', tab); break; }
    const r = await ind.prepare({ url, title: '', location: '' }, tab, v, rules);
    const name = `${r.title} · ${r.company}`.slice(0, 80);
    if (r.limit) { console.log('LIMIT'); break; }
    if (r.status === 'skipped') { console.log('SKIP ·', name, '·', r.note); await call('close_tab', { tab }); continue; }
    if (finder.SPAM.test(r.company || '')) { console.log('SKIP spam ·', name); continue; }
    if (r.status !== 'ready') { console.log(`NEEDS ME · tab ${tab} · ${name} · ${(r.todo || []).join('; ')} ${r.note || ''}`); continue; }
    const s = await ind.submit(tab);
    console.log(`${s.result.toUpperCase()} · ${name}${s.result === 'submitted' ? '' : ' · tab ' + tab}`);
    if (s.result === 'submitted') await call('close_tab', { tab });
    await sleep(45000);
  }
})().catch(e => console.log('ERR', e.message));
