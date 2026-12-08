// node site.js <indeed|linkedin> search | prepare <url> → live test of a source module (never submits).
const call = require('./call');
const R = require('path').join(__dirname, '..', '..', 'src', 'main') + '/';
const answers = require(R + 'answers.js'); const { makeFixups } = require(R + 'fixups.js');
const mod = process.argv[2] === 'indeed' ? require(R + 'indeed.js').makeIndeed : require(R + 'linkedin.js').makeLinkedIn;
(async () => {
  const fix = makeFixups(call); const site = mod(call, fix);
  const profile = JSON.parse((await call('read_profile')).replace(/^[^{]*/, ''));
  const ap = JSON.parse(await call('autopilot', { action: 'settings' }));
  const v = answers.values(profile, ap);
  const rules = { text: answers.textRules(v), wrong: answers.wrongRules(v), choice: answers.choiceRules(v) };
  const tab = Number(/Tab (\d+)/.exec(await call('open_tab', { url: 'about:blank' }))[1]);
  if (process.argv[3] === 'search') {
    const cfg = { minHourly: 30, remoteOk: false, areas: ['San Francisco', 'Bay Area', 'San Jose', 'Oakland', 'Fremont', 'Palo Alto', 'Santa Clara', 'Sunnyvale'] };
    if (process.argv[2] === 'linkedin') require(R + 'linkedin.js');
    const r = await site.search(cfg, tab, (p) => process.stderr.write(p + '\n'));
    console.log(JSON.stringify(r.jobs.slice(0, 15).map(j => [j.title.slice(0, 60), j.url, j.pay]), null, 0), 'blocked', r.blocked);
  } else {
    const r = await site.prepare({ url: process.argv[4], title: '', company: '' }, tab, v, rules);
    console.log('TAB', tab, JSON.stringify(r));
  }
})().catch(e => console.log('ERR', e.message));
