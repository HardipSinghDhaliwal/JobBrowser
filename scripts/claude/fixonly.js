const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
for (const k of Object.keys(require.cache)) if (k.startsWith(R)) delete require.cache[k];
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js');
(async () => {
  const tab = Number(process.argv[2]);
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap);
  const r = await makeFixups(call).fixForm(tab, v, { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) });
  console.log('CHANGES:', r.changes.join(' | ')); console.log('TODO:', r.todo.join(' | '));
})().catch(e => console.log('ERR', e.message));
