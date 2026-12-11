// The Apply runner's "read the page's errors, fix, retry" loop: the glue in
// pageerrors.js plus the engine's JafFill.advance (the vendored copy), over an
// in-memory Workday-like step that refuses Next until its questions are
// answered. The engine's own page tests (headless Chrome) live in jaf-core.

const test = require('node:test');
const assert = require('assert');
const path = require('path');
const { readErrors, stepMark, stuckMessage } = require('../src/main/pageerrors');
const { JafFill } = require(path.join(__dirname, '..', 'vendor', 'jaf-core', 'fill.js'));

const Q1 = 'Are you legally authorized to work in the United States?';
const Q2 = 'Will you now or in the future require sponsorship?';
const PROFILE = { fullName: 'Taylor Rivera', workAuth: 'U.S. citizen; no sponsorship needed.', email: 'taylor@example.com' };

// A step with fields; Next is refused while a required one is empty or `reject` says so.
function fakePage(fields, { reject = () => false } = {}) {
  const page = { fields, step: 3, presses: 0, errors: [], applied: [] };
  const lines = () => page.errors;
  const host = {
    async collect() { return [{ frame: 0, url: 'https://x.example/apply', fields: page.fields.map(f => ({ ...f, id: '0::' + f.id, hint: f.hint || {} })) }]; },
    async apply(field, value) { const f = page.fields.find(x => x.id === field.id.replace('0::', '')); f.value = value; page.applied.push([f.label, value]); return { ok: true, before: '', value }; },
    async read(field) { return page.fields.find(x => x.id === field.id.replace('0::', '')).value; },
    async peek() { return []; },
    async scan() { return { buttons: [], signals: { errors: [] }, url: 'https://x.example/apply' }; },
    log() {},
    ai: null
  };
  const fm = { async evaluate() { return { banners: [], text: ['Errors Found', ...lines()].join('\n') }; } };
  const press = async () => {
    page.presses++;
    page.errors = [];
    for (const f of page.fields) {
      if (f.invalid) delete f.invalid;
      if ((f.required && !f.value) || reject(f)) {
        page.errors.push('Error-' + f.label, `Error: The field ${f.label} is required and must have a value.`);
        f.invalid = true;
      }
    }
    if (!page.errors.length) page.step = 4;
    return page.step === 4;
  };
  return { page, host, fm, press };
}
const combo = (id, label) => ({ id, kind: 'combobox', label, required: true, value: '', options: ['Yes', 'No'] });
const prep = (t, extra = {}) => ({ step: (text, level) => t.steps.push(text), clickNext: t.press, ...extra });

test('readErrors: banners, scan errors, and every Error- line (no cap), once each', async () => {
  const lines = Array.from({ length: 8 }, (_, i) => 'Error-Question number ' + i);
  const host = { scan: async () => ({ signals: { errors: ['Question number 0 is invalid'] } }) };
  const fm = { evaluate: async () => ({ banners: ['Question number 0 is invalid', 'Errors Found'], text: ['Errors Found', ...lines, 'Some other text'].join('\n') }) };
  const r = await readErrors(host, fm);
  assert.strictEqual(r.lines.filter(l => /^Error-/.test(l)).length, 8);
  assert.strictEqual(r.lines.filter(l => l === 'Question number 0 is invalid').length, 1);
  assert.ok(!r.lines.includes('Some other text'));
  assert.deepStrictEqual(await readErrors({ scan: async () => { throw new Error('gone'); } }, { evaluate: async () => { throw new Error('gone'); } }), { lines: [] });
});

test('stepMark: the page\'s own step counter', async () => {
  let text = 'My Experience\ncurrent step 3 of 6';
  const fm = { evaluate: async (f, expr) => { const m = (text.match(/(?:current step|step)\s+(\d+)\s*(?:of|\/)\s*(\d+)/i) || [])[0] || ''; assert.ok(expr.includes('step')); return m; } };
  assert.strictEqual(await stepMark(fm), 'current step 3 of 6');
  text = 'nothing';
  assert.strictEqual(await stepMark(fm), '');
});

test('workday-like step: required questions refused after Next are answered, and Next is pressed again', async () => {
  const t = fakePage([combo('q1', Q1), combo('q2', Q2)]);
  t.steps = [];
  t.host.errors = () => readErrors(t.host, t.fm);
  assert.strictEqual(await t.press(), false, 'Next is refused');
  const r = await JafFill.advance(t.host, PROFILE, prep(t, { maxRounds: 2 }));
  assert.strictEqual(r.advanced, true);
  assert.deepStrictEqual(t.page.applied.sort(), [[Q1, 'Yes'], [Q2, 'No']]);
  assert.strictEqual(t.page.presses, 2);
  assert.match(t.steps[0], /^Page reported 2 errors: /);
  assert.ok(t.steps.includes(`Fixed: ${Q1} → Yes`) && t.steps.includes(`Fixed: ${Q2} → No`), t.steps.join('\n'));
});

test('an unknown required answer is handed over with the error verbatim; nothing is invented', async () => {
  const sup = { id: 'sup', kind: 'text', label: 'Name of your previous supervisor at Contoso', required: true, value: '' };
  const pw = { id: 'pw', kind: 'password', label: 'Password', required: true, value: '' };
  const t = fakePage([sup, pw]);
  t.steps = [];
  t.host.errors = () => readErrors(t.host, t.fm);
  t.host.ai = async () => '{"answers":{"f1":{"value":null,"confidence":0}}}';
  await t.press();
  const r = await JafFill.advance(t.host, PROFILE, prep(t, { maxRounds: 2 }));
  assert.strictEqual(r.advanced, false);
  assert.deepStrictEqual(t.page.applied, [], 'nothing typed');
  assert.strictEqual(t.page.presses, 1, 'no second press when nothing could be fixed');
  const msg = stuckMessage(r);
  assert.match(msg, /^Next did not move to a new page\./);
  assert.match(msg, /The page says: Name of your previous supervisor at Contoso/);
  assert.match(msg, /Needs you: .*Password/);
  assert.ok(msg.length < 700, msg);
});

test('the retry cap: two repair rounds, three presses, then a message listing the errors', async () => {
  const t = fakePage([combo('q1', Q1)], { reject: () => true });
  t.steps = [];
  t.host.errors = () => readErrors(t.host, t.fm);
  await t.press();
  const r = await JafFill.advance(t.host, PROFILE, prep(t, { maxRounds: 2 }));
  assert.strictEqual(r.advanced, false);
  assert.strictEqual(r.rounds, 2);
  assert.strictEqual(t.page.presses, 3);
  assert.match(stuckMessage(r), /after 2 fix attempts\. The page says: Are you legally authorized/);
  assert.ok(t.steps.some(s => s.startsWith('Still failing: ')), t.steps.join('\n'));
});

test('a page with no readable errors is left to the runner\'s other checks', async () => {
  const t = fakePage([]);
  t.host.errors = () => readErrors(t.host, t.fm);
  const r = await JafFill.advance(t.host, PROFILE, prep({ steps: [], press: async () => false }));
  assert.deepStrictEqual([r.advanced, r.noErrors], [false, true]);
});
