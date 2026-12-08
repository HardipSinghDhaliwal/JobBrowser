// node batch.js <url>… → for each: open, JobBrowser filler, fix-ups, show essays, submit when nothing is left; one line per job.
const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js'); const finder = require(R + 'finder.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap);
  const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const fx = makeFixups(call);
  for (const url of process.argv.slice(2)) {
    let tab;
    try {
      tab = Number(/Tab (\d+)/.exec(await call('open_tab', { url }))[1]);
      await sleep(3000);
      const page = await call('page_text', { tab, limit: 30000 });
      const title = (await call('list_tabs')).split('\n').find(l => l.includes(`[${tab}]`)) || '';
      if (!/submit|apply/i.test(page) || finder.INTERNAL.test(page)) { console.log('SKIP (closed/internal) ·', title.slice(0, 100)); await call('close_tab', { tab }); continue; }
      let st = await call('autofill', { action: 'start', tab });
      for (let i = 0; i < 120 && /^Autofill: (running|paused)/.test(st); i++) { await sleep(2000); st = await call('autofill', { action: 'status' }); }
      const r = await fx.fixForm(tab, v, rules);
      const snap = await call('snapshot', { tab, text_limit: 0 });
      const essays = snap.split('\n').filter(l => /textbox/.test(l) && /value="[^"]{120,}/.test(l)).map(l => '    ✎ ' + l.replace(/^\[\w+\] textbox "/, '').slice(0, 230));
      if (r.todo.length) { console.log(`NEEDS ME · tab ${tab} · ${title.slice(0, 90)} · ${r.todo.join('; ')}`); continue; }
      console.log(`FILLED · tab ${tab} · ${title.slice(0, 90)}`); if (essays.length) console.log(essays.join('\n'));
      if (process.env.NOSUBMIT) continue;
      let s = await fx.submit(tab);
      if (s.result === 'missing') { await fx.fixMissing(tab, rules, s.detail); s = await fx.submit(tab); }
      console.log(`  → ${s.result.toUpperCase()}${s.detail ? ' · ' + [].concat(s.detail).join('; ') : ''}`);
      if (s.result === 'submitted') await call('close_tab', { tab }).catch(() => {});
    } catch (e) { console.log('ERR', url, e.message.slice(0, 150)); }
    await sleep(3000);
  }
})();
