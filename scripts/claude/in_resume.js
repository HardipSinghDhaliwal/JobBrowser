// node in_resume.js <tab> → continue an Indeed Apply in progress to the review page, then submit if Submit is enabled.
const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js'); const { makeIndeed } = require(R + 'indeed.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms)); const refOf = (l) => /^\[(\w+)\]/.exec(l)[1];
(async () => {
  const tab = Number(process.argv[2]);
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap); const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const fx = makeFixups(call); const ind = makeIndeed(call, fx);
  await call('switch_tab', { tab });
  let last = '', same = 0;
  for (let i = 0; i < 20; i++) {
    const s = (await call('snapshot', { tab, text_limit: 0 })).split('\n');
    if (/review-module/.test(s[0])) {
      if (s.some(x => /button "Submit your application"(?! disabled)/.test(x))) { console.log(JSON.stringify(await ind.submit(tab))); return; }
      if (s.some(x => /I'm not a robot/.test(x))) { console.log('CAPTCHA'); return; }
      if (++same > 8) { console.log('PREPARING REVIEW (needs you)'); return; } await sleep(3000); continue;
    }
    if (/post-apply/.test(s[0])) { console.log('SUBMITTED'); return; }
    same = s[0] === last ? same + 1 : 0; last = s[0];
    const r = await fx.fixForm(tab, v, rules);
    if (same >= 3) { console.log('STUCK:', r.todo.join('; ')); return; }
    const n = (await call('snapshot', { tab, text_limit: 0 })).split('\n').find(x => /button "(Continue[^"]*|Review your application|Next)"$/.test(x));
    if (n) await call('click', { tab, ref: refOf(n) });
    await sleep(3500);
  }
})().catch(e => console.log('ERR', e.message));
