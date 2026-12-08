// node in_redo.js <tab> <jobUrl> → restart an Indeed application in its own tab; report exactly where it ends.
const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js'); const { makeIndeed } = require(R + 'indeed.js');
(async () => {
  const [tab, url] = [Number(process.argv[2]), process.argv[3]];
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap); const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const ind = makeIndeed(call, makeFixups(call));
  await call('switch_tab', { tab });
  const r = await ind.prepare({ url, title: '', location: '' }, tab, v, rules);
  console.log(JSON.stringify({ status: r.status, note: r.note, todo: r.todo, title: r.title, company: r.company }));
  if (r.status === 'ready') console.log('SUBMIT →', JSON.stringify(await ind.submit(tab)));
})().catch(e => console.log('ERR', e.message));
