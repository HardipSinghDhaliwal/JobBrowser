const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js');
const { makeFixups } = require(R + 'fixups.js');
(async () => {
  const tab = Number(process.argv[2]);
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap);
  const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const fx = makeFixups(call);
  await call('switch_tab', { tab });
  let r = await fx.submit(tab);
  console.log('1:', JSON.stringify(r));
  if (r.result === 'missing') { console.log('fixed', await fx.fixMissing(tab, rules, r.detail)); r = await fx.submit(tab); console.log('2:', JSON.stringify(r)); }
})().catch(e => console.log('ERR', e.message));
